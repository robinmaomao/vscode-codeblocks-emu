// .cbp / .workspace 写入编码收口：GBK / UTF-8 BOM / XML 声明与字节一致
const fs = require('fs');
const os = require('os');
const path = require('path');
const iconv = require('iconv-lite');

const { ProjectParser } = require('../dist/model/parser.js');
const { serializeProject } = require('../dist/model/projectWriter.js');
const { serializeWorkspace } = require('../dist/model/workspaceSerializer.js');
const { saveProject, readProjectText, updateWorkspaceDependencies, writeTextAtomic } = require('../dist/api/projectStore.js');
const { editProject } = require('../dist/api/projectService.js');
const {
  readProjectTextFile, tryReadProjectTextFile, writeCanonicalProjectFile, writeProjectTextFile,
} = require('../dist/model/projectTextFile.js');
const { decodeTextWithEncoding, encodeText } = require('../dist/tools/encoding.js');
const { ensureXmlDeclarationEncoding, xmlDeclaration } = require('../dist/model/xml.js');

let pass = 0, fail = 0;
function check(name, cond, got, want) {
  if (cond) { pass++; console.log('OK   ' + name); }
  else { fail++; console.log('FAIL ' + name + '  got=' + JSON.stringify(got) + (want !== undefined ? ' want=' + JSON.stringify(want) : '')); }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-encoding-'));
const gbk = (s) => iconv.encode(s, 'gbk');
const utf8 = (s) => Buffer.from(s, 'utf-8');
const cbpXml = (title, encoding = 'GBK') => `<?xml version="1.0" encoding="${encoding}" standalone="yes" ?>
<CodeBlocks_project_file>
\t<FileVersion major="1" minor="6" />
\t<Project>
\t\t<Option title="${title}" />
\t\t<Option compiler="gcc" />
\t\t<Unit filename="src/中文.c" />
\t</Project>
</CodeBlocks_project_file>
`;

try {
  // ---- 1. 编解码元数据 ----
  {
    const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8('<A title="中文"/>')]);
    const a = decodeTextWithEncoding(withBom);
    check('UTF-8 BOM：识别并记录 bom=true', a.encoding === 'utf-8' && a.bom === true && a.text === '<A title="中文"/>', a, { encoding: 'utf-8', bom: true });
    const b = decodeTextWithEncoding(utf8('<A title="中文"/>'));
    check('UTF-8 无 BOM：bom=false', b.encoding === 'utf-8' && b.bom === false, b, { encoding: 'utf-8', bom: false });
    const c = decodeTextWithEncoding(gbk('<A title="中文"/>'));
    check('GBK：bom=false', c.encoding === 'gbk' && c.bom === false && c.text.includes('中文'), c, { encoding: 'gbk', bom: false });

    const round = encodeText('中文A', 'utf-8', { bom: true });
    const back = decodeTextWithEncoding(round);
    check('encodeText UTF-8 + BOM：往返一致', round[0] === 0xef && round[1] === 0xbb && round[2] === 0xbf && back.text === '中文A' && back.bom === true, back);
    check('encodeText UTF-8 无 BOM：默认不添加', encodeText('A', 'utf-8').length === 1, encodeText('A', 'utf-8').toString('hex'));
  }

  // ---- 2. XML 声明 ----
  {
    const gbkDecl = ensureXmlDeclarationEncoding('<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n<A />', 'gbk');
    check('ensureXmlDeclarationEncoding：UTF-8 → GBK', gbkDecl.startsWith('<?xml version="1.0" encoding="GBK" standalone="yes" ?>'), gbkDecl.split('\n')[0]);
    const noDeclEncoding = ensureXmlDeclarationEncoding("<?xml version='1.0'?><A />", 'gbk');
    check('ensureXmlDeclarationEncoding：补 encoding 属性', noDeclEncoding.includes('encoding="GBK"'), noDeclEncoding);
    const standaloneOnly = ensureXmlDeclarationEncoding('<?xml version="1.0" standalone="yes" ?>\n<A />', 'gbk');
    check('ensureXmlDeclarationEncoding：encoding 在 standalone 之前',
      standaloneOnly.startsWith('<?xml version="1.0" encoding="GBK" standalone="yes" ?>'), standaloneOnly.split('\n')[0]);
    check('xmlDeclaration 默认 UTF-8', xmlDeclaration() === '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>', xmlDeclaration());
  }

  // ---- 3. canonical 序列化声明跟随编码 ----
  {
    const dir = path.join(tmpRoot, 'serialize');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'gbk.cbp');
    fs.writeFileSync(file, gbk(cbpXml('中文工程')));
    const project = new ProjectParser().parse(file);

    const utf8Xml = serializeProject(project);
    check('serializeProject 默认声明 UTF-8', utf8Xml.startsWith('<?xml version="1.0" encoding="UTF-8"'), utf8Xml.split('\n')[0]);
    const gbkXml = serializeProject(project, { encoding: 'gbk' });
    check('serializeProject(gbk) 声明 GBK', gbkXml.startsWith('<?xml version="1.0" encoding="GBK"'), gbkXml.split('\n')[0]);
  }

  // ---- 4. saveProject 保留 GBK ----
  {
    const dir = path.join(tmpRoot, 'save-gbk');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'gbk.cbp');
    fs.writeFileSync(file, gbk(cbpXml('中文工程')));
    const project = new ProjectParser().parse(file);
    project.title = '中文工程改名';
    saveProject(project, { force: true });

    const bytes = fs.readFileSync(file);
    const info = decodeTextWithEncoding(bytes);
    check('saveProject：字节仍是 GBK', info.encoding === 'gbk' && !bytes.equals(utf8(info.text)), info.encoding);
    check('saveProject：中文标题正确', info.text.includes('<Option title="中文工程改名" />'), info.text.split('\n').slice(3, 6));
    check('saveProject：声明与实际编码一致', info.text.startsWith('<?xml version="1.0" encoding="GBK"'), info.text.split('\n')[0]);
    check('saveProject：bom=false', info.bom === false, info.bom);
  }

  // ---- 5. saveProject 保留 UTF-8 BOM ----
  {
    const dir = path.join(tmpRoot, 'save-bom');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'bom.cbp');
    const source = utf8(cbpXml('BOM 工程', 'UTF-8'));
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), source]));
    const project = new ProjectParser().parse(file);
    project.title = 'BOM 工程改名';
    saveProject(project, { force: true });

    const bytes = fs.readFileSync(file);
    const info = decodeTextWithEncoding(bytes);
    check('saveProject：保留 UTF-8 BOM', bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf && info.bom === true, bytes.subarray(0, 4));
    check('saveProject：BOM 工程标题正确', info.text.includes('BOM 工程改名'), info.text.split('\n').slice(3, 6));
    check('saveProject：BOM 工程声明 UTF-8', info.text.startsWith('<?xml version="1.0" encoding="UTF-8"'), info.text.split('\n')[0]);
  }

  // ---- 5b. preserve API 保留 BOM 与声明 ----
  {
    const dir = path.join(tmpRoot, 'preserve');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'preserve.cbp');
    const xml = cbpXml('BOM 工程', 'UTF-8').replace(
      '\t\t<Unit filename="src/中文.c" />',
      '\t\t<Unit filename="src/中文.c">\n\t\t\t<Option compile="0" />\n\t\t</Unit>',
    );
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8(xml)]));

    const result = editProject(file, [
      { op: 'set', scope: 'file', file: 'src/中文.c', field: 'compile', value: true },
    ], { format: 'preserve', force: true });
    const info = decodeTextWithEncoding(fs.readFileSync(file));
    check('preserve：改写目标 Option 并保留 BOM', result.written && info.bom === true && info.text.includes('<Unit filename="src/中文.c" />'), info);
    check('preserve：不重写 XML 声明', info.text.startsWith('<?xml version="1.0" encoding="UTF-8"'), info.text.split('\n')[0]);
  }

  // ---- 6. 文本文件 I/O API ----
  {
    const dir = path.join(tmpRoot, 'io');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'x.cbp');
    check('tryReadProjectTextFile：新文件返回 undefined', tryReadProjectTextFile(file) === undefined, tryReadProjectTextFile(file));

    writeProjectTextFile(file, '中文', { encoding: 'gbk', bom: false });
    const gbkInfo = readProjectTextFile(file);
    check('writeProjectTextFile：GBK 落盘', gbkInfo.encoding === 'gbk' && gbkInfo.text === '中文', gbkInfo);

    writeProjectTextFile(file, '中文', { encoding: 'utf-8', bom: true });
    const bomInfo = readProjectTextFile(file);
    check('writeProjectTextFile：UTF-8 BOM 落盘', bomInfo.encoding === 'utf-8' && bomInfo.bom === true && bomInfo.text === '中文', bomInfo);

    writeTextAtomic(file, '覆盖', 'utf-8', true);
    const atomicInfo = readProjectText(file);
    check('writeTextAtomic：保留 bom 参数', atomicInfo.bom === true && atomicInfo.text === '覆盖', atomicInfo);

    const existingGbk = path.join(dir, 'existing-gbk.cbp');
    fs.writeFileSync(existingGbk, gbk('<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n<A title="中文" />'));
    writeCanonicalProjectFile(existingGbk, '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n<B title="中文" />');
    const canonicalGbk = readProjectTextFile(existingGbk);
    check('writeCanonicalProjectFile：沿用 GBK 且改写声明', canonicalGbk.encoding === 'gbk' && canonicalGbk.text.startsWith('<?xml version="1.0" encoding="GBK"'), canonicalGbk);

    const existingBom = path.join(dir, 'existing-bom.cbp');
    fs.writeFileSync(existingBom, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8('<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n<A />')]));
    writeCanonicalProjectFile(existingBom, '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n<B />');
    const canonicalBom = readProjectTextFile(existingBom);
    check('writeCanonicalProjectFile：沿用 UTF-8 BOM', canonicalBom.encoding === 'utf-8' && canonicalBom.bom === true, canonicalBom);

    const newFile = path.join(dir, 'new.cbp');
    writeCanonicalProjectFile(newFile, '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n<C />');
    const canonicalNew = readProjectTextFile(newFile);
    check('writeCanonicalProjectFile：新文件 UTF-8 无 BOM', canonicalNew.encoding === 'utf-8' && canonicalNew.bom === false, canonicalNew);

    const asciiGbk = path.join(dir, 'ascii-gbk.cbp');
    fs.writeFileSync(asciiGbk, utf8('<?xml version="1.0" encoding="GBK" standalone="yes" ?>\n<A />'));
    const asciiInfo = readProjectTextFile(asciiGbk);
    check('纯 ASCII + GBK 声明：按声明识别为 GBK', asciiInfo.encoding === 'gbk' && asciiInfo.bom === false, asciiInfo);
    writeCanonicalProjectFile(asciiGbk, '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n<B />');
    const asciiCanonical = readProjectTextFile(asciiGbk);
    check('纯 ASCII + GBK 声明：canonical 保留 GBK 声明', asciiCanonical.encoding === 'gbk' && asciiCanonical.text.startsWith('<?xml version="1.0" encoding="GBK"'), asciiCanonical);
  }

  // ---- 7. workspace 序列化声明与写盘 ----
  {
    const dir = path.join(tmpRoot, 'workspace');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'gbk.workspace');
    const xml = serializeWorkspace('中文工作区', [], { encoding: 'gbk' });
    check('serializeWorkspace(gbk) 声明 GBK', xml.startsWith('<?xml version="1.0" encoding="GBK"'), xml.split('\n')[0]);
    writeProjectTextFile(file, xml, { encoding: 'gbk', bom: false });
    const info = readProjectTextFile(file);
    check('workspace 写盘保持 GBK', info.encoding === 'gbk' && info.text.includes('中文工作区'), info.encoding);
    check('workspace 声明与实际编码一致', info.text.startsWith('<?xml version="1.0" encoding="GBK"'), info.text.split('\n')[0]);
  }

  // ---- 8. workspace 依赖定点写回保留编码/BOM ----
  {
    const dir = path.join(tmpRoot, 'workspace-deps');
    fs.mkdirSync(dir, { recursive: true });
    const wsXml = `<?xml version="1.0" encoding="GBK" standalone="yes" ?>
<CodeBlocks_workspace_file>
\t<Workspace title="中文工作区">
\t\t<Project filename="a.cbp">
\t\t\t<Depends filename="b.cbp" />
\t\t</Project>
\t</Workspace>
</CodeBlocks_workspace_file>
`;
    const gbkWs = path.join(dir, 'gbk.workspace');
    fs.writeFileSync(gbkWs, gbk(wsXml));
    check('workspace 依赖写回：GBK 命中', updateWorkspaceDependencies(gbkWs, 'a.cbp', ['c.cbp']) === true, true);
    const gbkInfo = decodeTextWithEncoding(fs.readFileSync(gbkWs));
    check('workspace 依赖写回：保留 GBK', gbkInfo.encoding === 'gbk' && gbkInfo.text.includes('filename="c.cbp"'), gbkInfo.encoding);

    const bomWs = path.join(dir, 'bom.workspace');
    fs.writeFileSync(bomWs, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8(wsXml.replace('encoding="GBK"', 'encoding="UTF-8"'))]));
    check('workspace 依赖写回：BOM 命中', updateWorkspaceDependencies(bomWs, 'a.cbp', ['d.cbp']) === true, true);
    const bomInfo = decodeTextWithEncoding(fs.readFileSync(bomWs));
    check('workspace 依赖写回：保留 UTF-8 BOM', bomInfo.encoding === 'utf-8' && bomInfo.bom === true && bomInfo.text.includes('filename="d.cbp"'), bomInfo.bom);
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log(`project-encoding: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
