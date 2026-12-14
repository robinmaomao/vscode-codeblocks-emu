// canonical 序列化器对齐 Code::Blocks `ProjectLoader::ExportTargetAsProject`
// （元素顺序 / 默认值省略 / CommandsOnly / Unit 排序 / UnitsGlob / Extensions / 未知节点）
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ProjectParser } = require('../dist/model/parser.js');
const { serializeProject } = require('../dist/model/projectWriter.js');

let pass = 0, fail = 0;
function check(name, cond, got, want) {
  if (cond) { pass++; console.log('OK   ' + name); }
  else { fail++; console.log('FAIL ' + name + '  got=' + JSON.stringify(got) + (want !== undefined ? ' want=' + JSON.stringify(want) : '')); }
}
const pos = (xml, needle) => xml.indexOf(needle);
const before = (xml, a, b) => pos(xml, a) !== -1 && pos(xml, b) !== -1 && pos(xml, a) < pos(xml, b);

const cbp = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>
<CodeBlocks_project_file>
\t<FileVersion major="1" minor="6" />
\t<Project>
\t\t<Option title="order" />
\t\t<!-- options comment -->
\t\t<Option compiler="gcc" />
\t\t<PluginProject value="p" />
\t\t<Build>
\t\t\t<Script file="pre_build.sh" />
\t\t\t<Target title="Commands">
\t\t\t\t<Option type="4" />
\t\t\t\t<Option compiler="gcc" />
\t\t\t</Target>
\t\t\t<Target title="Debug">
\t\t\t\t<Option type="1" />
\t\t\t\t<Option compiler="gcc" />
\t\t\t\t<Option output="bin/Debug/app" />
\t\t\t\t<Option object_output="obj/Debug/" />
\t\t\t\t<Option parameters="--x &quot;a&quot;" />
\t\t\t\t<Compiler>
\t\t\t\t\t<Add option="-g" />
\t\t\t\t</Compiler>
\t\t\t\t<PluginTargetData value="t" />
\t\t\t</Target>
\t\t\t<Environment>
\t\t\t\t<Variable name="P" value="1" />
\t\t\t</Environment>
\t\t</Build>
\t\t<!-- keep me -->
\t\t<UnitsGlob directory="src" wildcard="*.c" recursive="1" id="1" addToProject="1" />
\t\t<Unit filename="z.c" />
\t\t<Unit filename="a.c">
\t\t\t<Option compilerVar="CC" />
\t\t</Unit>
\t\t<Extensions>
\t\t\t<zeta><x /></zeta>
\t\t\t<alpha a="1" />
\t\t\t<empty />
\t\t</Extensions>
\t\t<PluginData><Child /></PluginData>
\t</Project>
</CodeBlocks_project_file>`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-writer-order-'));
const file = path.join(dir, 'order.cbp');
fs.writeFileSync(file, cbp, 'utf-8');
const project = new ProjectParser().parse(file);

// 触发所有需要检查的写出条件
project.notes = '备注';
project.showNotesOnLoad = true;
project.checkForExternallyModifiedFiles = false;
project.platforms = 0x06;
project.executionDir = project.basePath; // 等于工程根 → CB 省略
project.virtualFolders = ['src', 'include'];
project.buildScripts = ['pre_build.sh'];
project.envVars = [{ name: 'P', value: '1' }];

const xml = serializeProject(project);

// —— 项目级 Option 顺序 ——
check('项目 Option：show_notes 在 check_files 之前',
  before(xml, '<Option show_notes=', '<Option check_files='), [pos(xml, '<Option show_notes='), pos(xml, '<Option check_files=')], 'show_notes < check_files');
check('项目 Option：platforms 在 compiler 之前',
  before(xml, '<Option platforms=', '<Option compiler='), [pos(xml, '<Option platforms='), pos(xml, '<Option compiler=')], 'platforms < compiler');
check('execution_dir 等于工程根时省略', !xml.includes('<Option execution_dir='), xml.match(/<Option execution_dir=[^\n]*/g), 'omitted');
check('virtualFolders 使用 Unix 路径', xml.includes('<Option virtualFolders="src;include" />'), xml.match(/<Option virtualFolders=[^\n]*/g), 'src;include');

// —— Build 子节点：Script → Target → Environment ——
check('Build：项目脚本在 Target 之前', before(xml, '<Script file="pre_build.sh" />', '<Target title="Commands">'), 'script < target');
check('Build：项目 Environment 在 Target 之后', before(xml, '</Target>', '<Environment>'), 'target < env');
check('项目 Environment 缩进 3 级', xml.includes('\n\t\t\t<Environment>\n\t\t\t\t<Variable'), xml.split('\n').filter((l) => l.includes('<Environment>')), '3 tabs');

// —— Target Option 顺序 ——
const debugStart = pos(xml, '<Target title="Debug">');
const debug = xml.slice(debugStart, xml.indexOf('</Target>', debugStart) + '</Target>'.length);
check('Debug Option：output → object_output → type → compiler → parameters',
  before(debug, '<Option output=', '<Option object_output=')
  && before(debug, '<Option object_output=', '<Option type=')
  && before(debug, '<Option type=', '<Option compiler=')
  && before(debug, '<Option compiler=', '<Option parameters='),
  debug.split('\n').filter((l) => l.includes('<Option ')).slice(0, 6), 'output → object_output → type → compiler → parameters');
check('参数含双引号时用单引号包裹（TinyXML）',
  debug.includes("parameters='--x &quot;a&quot;'"), debug.split('\n').filter((l) => l.includes('parameters')), "parameters='--x &quot;a&quot;'");
check('未知 Target 子节点固定追加在已知项之后', before(debug, '<Option parameters=', '<PluginTargetData'), 'known < unknown');

// —— CommandsOnly：不写 output / object_output ——
const commandsStart = pos(xml, '<Target title="Commands">');
const commands = xml.slice(commandsStart, xml.indexOf('</Target>', commandsStart) + '</Target>'.length);
check('CommandsOnly 不写 output', !commands.includes('<Option output='), commands.split('\n').filter((l) => l.includes('<Option ')), 'no output');
check('CommandsOnly 不写 object_output', !commands.includes('<Option object_output='), commands.split('\n').filter((l) => l.includes('object_output')), 'no object_output');

// —— Unit 排序 + UnitsGlob 位置 ——
check('Unit 按 relativeFilename 排序（a.c 在 z.c 前）',
  before(xml, '<Unit filename="a.c"', '<Unit filename="z.c"'), [pos(xml, '<Unit filename="a.c"'), pos(xml, '<Unit filename="z.c"')], 'a.c < z.c');
check('UnitsGlob 在 Unit 之前', before(xml, '<UnitsGlob ', '<Unit filename='), [pos(xml, '<UnitsGlob '), pos(xml, '<Unit filename=')], 'glob < unit');
check('UnitsGlob 属性保留', xml.includes('<UnitsGlob directory="src" wildcard="*.c" recursive="1" id="1" addToProject="1" />'), xml.match(/<UnitsGlob[^\n]*/g), 'attrs');

// —— Extensions：排序 + 跳过空元素 ——
check('Extensions 按标签名排序（alpha 在 zeta 前）',
  before(xml, '<alpha a="1" />', '<zeta>'), [pos(xml, '<alpha a="1" />'), pos(xml, '<zeta>')], 'alpha < zeta');
check('Extensions 跳过无属性空元素', !xml.includes('<empty'), xml.match(/<empty[^\n]*/g), 'omitted');
check('Extensions 未知子节点缩进正确', xml.includes('\t\t\t<zeta>\n\t\t\t\t<x />\n\t\t\t</zeta>'), xml.split('\n').filter((l) => l.includes('<zeta>')), 'indent');

// —— 未知节点 / 注释 / 自闭合 ——
check('项目未知节点保留', xml.includes('<PluginProject value="p" />') && xml.includes('<PluginData>') && xml.includes('<Child />'), xml.split('\n').filter((l) => l.includes('Plugin')), 'preserved');
check('未知节点缩进不再叠加（无 8 tab）', !xml.includes('\t\t\t\t\t\t\t\t<'), xml.split('\n').filter((l) => l.startsWith('\t\t\t\t\t\t\t\t')), 'no 8 tabs');
check('注释保留', xml.includes('<!-- keep me -->') && xml.includes('<!-- options comment -->'), xml.split('\n').filter((l) => l.includes('<!--')), 'comment');
check('Option 数组里的注释不会变成伪属性', !/<Option [0-9]=/.test(xml), xml.match(/<Option [0-9]=[^\n]*/g), 'no bogus option');
check('自闭合元素统一 ` />`', !xml.includes('"/>'), xml.match(/[^\s]\/>/g), 'space before />');
check('文件以换行结尾', xml.endsWith('\n'), JSON.stringify(xml.slice(-3)), '\\n');

// —— 往返：再解析不丢关键字段 ——
const tmp = path.join(dir, 'out.cbp');
fs.writeFileSync(tmp, xml, 'utf-8');
const re = new ProjectParser().parse(tmp);
check('往返：Unit 顺序与内容', re.files.map((f) => f.relativeFilename).join(',') === 'a.c,z.c', re.files.map((f) => f.relativeFilename), ['a.c', 'z.c']);
check('往返：notes / check_files / virtualFolders',
  re.notes === '备注' && re.showNotesOnLoad === true && re.checkForExternallyModifiedFiles === false
  && re.virtualFolders.join(';') === 'src;include',
  { notes: re.notes, show: re.showNotesOnLoad, check: re.checkForExternallyModifiedFiles, vf: re.virtualFolders }, 'ok');

fs.rmSync(dir, { recursive: true, force: true });
console.log(`writer-cb-order: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
