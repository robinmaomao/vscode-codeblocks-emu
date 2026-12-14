// XML 共享层回归（TinyXML 转义 + 结构扫描器）
// 目标：文本手术不再依赖正则；引号/实体/注释/CDATA/CRLF 均按结构定位。
const {
  escapeXmlAttr, unescapeXmlAttr, formatXmlAttr,
} = require('../dist/model/xml.js');
const {
  scanXmlTags, findXmlCloseTag, getXmlAttribute, setXmlAttributeValue,
  removeXmlElement, insertXmlChildBefore, insertXmlChildrenAtEnd,
  expandSelfClosingXmlElement, scanXmlChildTags, detectNewline, detectIndentUnit,
} = require('../dist/model/xmlText.js');

let pass = 0, fail = 0;
function check(name, cond, got, want) {
  if (cond) { pass++; console.log('OK   ' + name); }
  else { fail++; console.log('FAIL ' + name + '  got=' + JSON.stringify(got) + (want !== undefined ? ' want=' + JSON.stringify(want) : '')); }
}

// ---- 1. TinyXML EncodeString ----
check('转义五实体 + 控制字符',
  escapeXmlAttr('A&B<C>D"E\'F\n') === 'A&amp;B&lt;C&gt;D&quot;E&apos;F&#x0A;',
  escapeXmlAttr('A&B<C>D"E\'F\n'), 'A&amp;B&lt;C&gt;D&quot;E&apos;F&#x0A;');
check('十六进制字符引用原样透传（TinyXML 行为）',
  escapeXmlAttr('&#x41;') === '&#x41;', escapeXmlAttr('&#x41;'), '&#x41;');
check('反转义命名 + 十进制 + 十六进制实体',
  unescapeXmlAttr('&amp;&#38;&#x26;&apos;') === "&&&'",
  unescapeXmlAttr('&amp;&#38;&#x26;&apos;'), "&&&'");
check('未知实体原样保留', unescapeXmlAttr('A&nbsp;B') === 'A&nbsp;B', unescapeXmlAttr('A&nbsp;B'), 'A&nbsp;B');
check('属性引号：原始值含双引号 → 单引号包裹',
  formatXmlAttr('parameters', 'a"b') === "parameters='a&quot;b'",
  formatXmlAttr('parameters', 'a"b'), "parameters='a&quot;b'");

// ---- 2. 标签扫描：精确标签名 + 属性 ----
const raw = [
  '<?xml version="1.0" ?>',
  '<!-- <Unit filename="comment.c" /> -->',
  '<Project>',
  '  <![CDATA[<Unit filename="cdata.c" />]]>',
  '  <UnitsGlob filename="glob.c" />',
  '  <Unit virtualFolder="src" filename=\'a&amp;b.c\'>',
  '    <Option compilerVar="CC" />',
  '    <PluginData><Option compile="0" /></PluginData>',
  '  </Unit>',
  '  <Unit filename="b&#38;c.c" />',
  '</Project>',
].join('\r\n');

const units = scanXmlTags(raw, 'Unit');
check('只匹配精确 <Unit>（不命中注释/CDATA/UnitsGlob）',
  units.length === 2 && getXmlAttribute(units[0], 'filename') === 'a&b.c' && getXmlAttribute(units[1], 'filename') === 'b&c.c',
  units.map((u) => getXmlAttribute(u, 'filename')), ['a&b.c', 'b&c.c']);
check('属性顺序任意 + 单引号可读', getXmlAttribute(units[0], 'virtualFolder') === 'src', getXmlAttribute(units[0], 'virtualFolder'), 'src');
check('成对节点定位到 </Unit>', units[0].closeStart !== undefined && raw.slice(units[0].closeStart, units[0].closeEnd) === '</Unit>', raw.slice(units[0].closeStart, units[0].closeEnd), '</Unit>');
check('直接子节点排除 PluginData 内嵌 Option',
  scanXmlChildTags(raw, units[0]).map((t) => t.tagName).join(','), 'Option,PluginData', 'Option,PluginData');
const projectTag = scanXmlTags(raw, 'Project')[0];
check('findXmlCloseTag 精确定位', findXmlCloseTag(raw, 'Project', projectTag.openEnd)?.start === raw.indexOf('</Project>'), findXmlCloseTag(raw, 'Project', projectTag.openEnd)?.start, raw.indexOf('</Project>'));

// ---- 3. 改属性值：只动值区间 ----
const renamed = setXmlAttributeValue(raw, units[0], 'filename', 'c&d.c');
check('改 filename 保留其它属性/子节点/缩进',
  renamed.includes('<Unit virtualFolder="src" filename=\'c&amp;d.c\'>') && renamed.includes('<PluginData><Option compile="0" /></PluginData>'),
  renamed.split('\r\n').slice(5, 9), 'new filename');

// ---- 4. 删除元素：整行 + CRLF ----
const removed = removeXmlElement(raw, units[1]);
check('删除自闭合 Unit 连同整行', !removed.text.includes('b&#38;c.c') && !removed.text.includes('\r\n  <Unit filename="b'), removed.text.split('\r\n').slice(-3), 'removed');
check('删除保留 CRLF 风格', detectNewline(removed.text) === '\r\n', detectNewline(removed.text), '\r\n');

// ---- 5. 插入：缩进/换行 ----
const project = scanXmlTags(raw, 'Project')[0];
const inserted = insertXmlChildrenAtEnd(raw, project, ['<Unit filename="new.c" />']);
check('父节点末尾插入按父缩进 + 单位缩进',
  inserted.includes('\r\n  <Unit filename="new.c" />\r\n</Project>'),
  inserted.split('\r\n').slice(-3), 'inserted');
const before = insertXmlChildBefore(raw, units[0], '<Unit filename="first.c" />');
check('指定子节点前插入沿用其缩进', before.includes('  <Unit filename="first.c" />\r\n  <Unit virtualFolder'), before.split('\r\n').slice(4, 8), 'inserted');
check('自闭合父节点展开',
  expandSelfClosingXmlElement('\t<Project />', { tagName: 'Project', start: 1, openEnd: 12, selfClosing: true, attrs: [] }, ['<Unit filename="x.c" />'])
    .includes('<Project>'),
  expandSelfClosingXmlElement('\t<Project />', { tagName: 'Project', start: 1, openEnd: 12, selfClosing: true, attrs: [] }, ['<Unit filename="x.c" />']), 'expanded');

// ---- 6. 缩进单位 ----
check('tab 缩进优先', detectIndentUnit('\t<Project>\n\t\t<Unit />\n\t</Project>') === '\t', detectIndentUnit('\t<Project>\n\t\t<Unit />\n\t</Project>'), '\\t');
check('空格缩进取最小正缩进', detectIndentUnit('<Project>\n  <Build>\n    <Target />\n  </Build>\n</Project>') === '  ', detectIndentUnit('<Project>\n  <Build>\n    <Target />\n  </Build>\n</Project>'), '  ');

console.log(`xml-text: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
