// P0-4：单元路径 XML 转义回归（路径含 & / < / > / " 时的添加、改名、计数、切换 compile/link）
const { escapeXmlAttr, unescapeXmlAttr } = require('../dist/model/xml.js');
const {
  renameUnitInCbpText, countUnitReferences, removeUnitFromCbpText, setUnitOptionInCbpText,
} = require('../dist/project/unitText.js');
const { applyUnitOptionToText } = require('../dist/api/projectEdit.js');
const { buildUnitXmlForTargets } = require('../dist/project/recursiveAdd.js');

let pass = 0, fail = 0;
function check(name, cond, got, want) {
  if (cond) { pass++; console.log('OK   ' + name); }
  else { fail++; console.log('FAIL ' + name + '  got=' + JSON.stringify(got) + ' want=' + JSON.stringify(want)); }
}

check('escapeXmlAttr 覆盖四个实体', escapeXmlAttr('A&B<C>D"E') === 'A&amp;B&lt;C&gt;D&quot;E', escapeXmlAttr('A&B<C>D"E'), 'A&amp;B&lt;C&gt;D&quot;E');
check('unescapeXmlAttr 往返', unescapeXmlAttr(escapeXmlAttr('A&B<C>D"E')) === 'A&B<C>D"E', unescapeXmlAttr(escapeXmlAttr('A&B<C>D"E')), 'A&B<C>D"E');
check('未知实体原样保留', unescapeXmlAttr('A&nbsp;B') === 'A&nbsp;B', unescapeXmlAttr('A&nbsp;B'), 'A&nbsp;B');

// buildUnitXmlForTargets 输出合法属性值
const unit = buildUnitXmlForTargets('src/A&B.c', '.c', null, true);
check('Unit 路径 & 被转义', unit.includes('filename="src/A&amp;B.c"'), unit, '&amp;');
check('Unit 路径 < > " 被转义', buildUnitXmlForTargets('a<b>c"d.c', '.c', null, true).includes('filename="a&lt;b&gt;c&quot;d.c"'), buildUnitXmlForTargets('a<b>c"d.c', '.c', null, true), 'escaped');

// 原始 .cbp 文本是转义形式；模型传入解码路径（a&b.c）应命中并写回转义形式
const raw = '\t\t<Unit filename="src/a&amp;b.c" />';
const renamed = renameUnitInCbpText(raw, 'src/a&b.c', 'src/c&d.c');
check('改名：解码路径命中转义文本', renamed.replaced, renamed.replaced, true);
check('改名：新路径写回转义形式', renamed.text.includes('filename="src/c&amp;d.c"'), renamed.text, '&amp;');
check('改名：不产生双重转义', !renamed.text.includes('&amp;amp;'), renamed.text, 'no double escape');
check('计数：解码路径命中转义文本', countUnitReferences(raw, 'src/a&b.c') === 1, countUnitReferences(raw, 'src/a&b.c'), 1);
check('计数：不误命中其它路径', countUnitReferences(raw, 'src/a&c.c') === 0, countUnitReferences(raw, 'src/a&c.c'), 0);

// 成对节点 + 子选项保留
const paired = '\t\t<Unit filename="a&amp;b.c">\n\t\t\t<Option compilerVar="CC" />\n\t\t</Unit>';
const r2 = renameUnitInCbpText(paired, 'a&b.c', 'x&y.c');
check('成对节点：仅改开标签且保留子选项', r2.replaced && r2.text.includes('<Unit filename="x&amp;y.c">') && r2.text.includes('<Option compilerVar="CC" />'), r2.text, 'ok');

// 单引号属性（TiXml 在值含 " 时写出）+ 数字实体
const single = "\t\t<Unit virtualFolder='src' filename='a&amp;b.c' />";
check('单引号属性：解码后命中', countUnitReferences(single, 'a&b.c') === 1, countUnitReferences(single, 'a&b.c'), 1);
check('单引号属性：改名保留单引号', renameUnitInCbpText(single, 'a&b.c', 'c&d.c').text.includes("filename='c&amp;d.c'"), renameUnitInCbpText(single, 'a&b.c', 'c&d.c').text, "filename='c&amp;d.c'");
const numeric = '\t\t<Unit filename="a&#38;b.c" />';
check('数字实体：解码后命中', countUnitReferences(numeric, 'a&b.c') === 1, countUnitReferences(numeric, 'a&b.c'), 1);

// 只认 Project 的直接子 Unit（插件数据里嵌套的 <Unit> 不能误改）
const nestedUnits = '\t\t<Project>\n\t\t\t<Unit filename="a.c">\n\t\t\t\t<PluginUnit><Unit filename="a.c"><Option compile="0" /></Unit></PluginUnit>\n\t\t\t</Unit>\n\t\t</Project>\n';
check('只统计 Project 直接子 Unit', countUnitReferences(nestedUnits, 'a.c') === 1, countUnitReferences(nestedUnits, 'a.c'), 1);
const nestedSet = setUnitOptionInCbpText(nestedUnits, 'a.c', 'compile', false);
check('只改 Project 直接子 Unit（插件内嵌套保持原样）',
  nestedSet.text.includes('<PluginUnit><Unit filename="a.c"><Option compile="0" /></Unit></PluginUnit>')
  && nestedSet.text.includes('</PluginUnit>\n\t\t\t\t<Option compile="0" />\n\t\t\t</Unit>'),
  nestedSet.text, 'outer inserted, inner unchanged');

// 删除：整行删除且保留其它 Unit
const twoUnits = '\t\t<Unit filename="a.c" />\n\t\t<Unit filename="b.c" />\n';
const removed = removeUnitFromCbpText(twoUnits, 'a.c');
check('删除 Unit：命中且只删目标行', removed.removed && !removed.text.includes('a.c') && removed.text.includes('b.c'), removed.text, 'b.c');

// 切换选项：按 SaveUnit 顺序插到 virtualFolder 之前
const optionUnit = '\t\t<Unit filename="a.c">\n\t\t\t<Option virtualFolder="src" />\n\t\t</Unit>\n';
const disabled = setUnitOptionInCbpText(optionUnit, 'a.c', 'compile', false);
check('禁用 compile：插到 virtualFolder 之前', disabled.changed
  && disabled.text.indexOf('<Option compile="0" />') < disabled.text.indexOf('<Option virtualFolder="src" />'),
  disabled.text, 'compile before virtualFolder');
const enabled = setUnitOptionInCbpText(disabled.text, 'a.c', 'compile', true);
check('启用 compile：删除选项并保留 virtualFolder', enabled.changed && !enabled.text.includes('compile=') && enabled.text.includes('virtualFolder="src"'), enabled.text, 'removed');

// preserve 最小 diff：除目标片段外逐字节相同
const diffSource = '\t\t<Unit filename="a.c">\n\t\t\t<Option weight="80" />\n\t\t\t<PluginUnitData flag="1" />\n\t\t</Unit>\n\t\t<Unit filename="b.c" />\n';
const diff = applyUnitOptionToText(diffSource, 'a.c', 'compile', false);
const expectedDiff = diffSource.replace(
  '\t\t\t<Option weight="80" />',
  '\t\t\t<Option compile="0" />\n\t\t\t<Option weight="80" />',
);
check('preserve：只新增一行 Option（其余字节逐字节相同）', diff.text === expectedDiff, diff.text, expectedDiff);
check('preserve：未知 Unit 子节点与其它 Unit 原样保留', diff.text.includes('<PluginUnitData flag="1" />') && diff.text.includes('<Unit filename="b.c" />'), diff.text, 'preserved');

console.log('unit-path-xml-escape: ' + pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);
