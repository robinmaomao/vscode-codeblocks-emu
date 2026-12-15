// 宏定义导航索引：-D 宏在 clangd 中没有定义位置，扩展按工程把宏指回原始头文件。
const path = require('path');
const { MacroNavigationIndex, isPreprocessorConditionLine } = require('../dist/tools/clangdMacroNavigation.js');

let pass = 0, fail = 0;
function check(name, cond, got) {
  if (cond) { pass++; console.log('OK   ' + name); }
  else { fail++; console.log(`FAIL ${name}  got=${JSON.stringify(got)}`); }
}

const base = path.join(process.cwd(), 'tests', '.tmp-macro-nav');
const rootA = path.join(base, 'a');
const rootB = path.join(base, 'b');
const rootANested = path.join(rootA, 'nested');

function project(filename, root, files) {
  return {
    filename: path.join(root, filename),
    basePath: root,
    commonTopLevelPath: root,
    files: files.map((f) => ({ absolutePath: f, relativeFilename: path.basename(f) })),
  };
}

const def = (name, file, line) => ({ name, file, line, column: 0 });
const shared = path.join(rootA, 'shared.h');
const a = project('a.cbp', rootA, [path.join(rootA, 'config.h'), shared]);
const b = project('b.cbp', rootB, [path.join(rootB, 'config.h'), shared]);
const nested = project('nested.cbp', rootANested, []);

const index = new MacroNavigationIndex();
index.replaceProject(a, [def('FEATURE', path.join(rootA, 'config.h'), 3)]);
index.replaceProject(b, [def('FEATURE', path.join(rootB, 'config.h'), 8)]);
index.replaceProject(nested, [def('FEATURE', path.join(rootANested, 'nested_config.h'), 2)]);

check('工程根匹配：A', index.lookup(path.join(rootA, 'module.h'), 'FEATURE').line === 3, index.lookup(path.join(rootA, 'module.h'), 'FEATURE'));
check('工程根匹配：B', index.lookup(path.join(rootB, 'module.h'), 'FEATURE').line === 8, index.lookup(path.join(rootB, 'module.h'), 'FEATURE'));
check('最长根匹配：嵌套工程优先', index.lookup(path.join(rootANested, 'module.h'), 'FEATURE').line === 2, index.lookup(path.join(rootANested, 'module.h'), 'FEATURE'));
index.setActiveProject(a);
check('精确 files 匹配：共享文件按活动工程 A', index.lookup(shared, 'FEATURE').line === 3, index.lookup(shared, 'FEATURE'));
index.setActiveProject(b);
check('精确 files 匹配：共享文件按活动工程 B', index.lookup(shared, 'FEATURE').line === 8, index.lookup(shared, 'FEATURE'));
index.setActiveProject(a);
check('未收录宏返回 undefined', index.lookup(path.join(rootA, 'module.h'), 'OTHER') === undefined, index.lookup(path.join(rootA, 'module.h'), 'OTHER'));
check('工程外路径返回 undefined', index.lookup(path.join(base, 'outside.h'), 'FEATURE') === undefined, index.lookup(path.join(base, 'outside.h'), 'FEATURE'));

const files = index.definitionFiles();
check('definitionFiles 覆盖所有工程定义文件', files.size === 3 && [...files].some((f) => f.endsWith('nested_config.h')), [...files]);
check('isDefinitionFile 命中定义文件', index.isDefinitionFile(path.join(rootB, 'config.h')), [...files]);
check('isDefinitionFile 拒绝普通源文件', !index.isDefinitionFile(path.join(rootA, 'module.c')), path.join(rootA, 'module.c'));

// 只在预处理条件行接管，避免把同名变量/形参劫持到 config.h
check('条件行：#if', isPreprocessorConditionLine('#if FEATURE'));
check('条件行：#  ifdef 带空格', isPreprocessorConditionLine('  #  ifdef FEATURE'));
check('条件行：#elif', isPreprocessorConditionLine('#elif defined(FEATURE)'));
check('条件行：#ifndef', isPreprocessorConditionLine('#ifndef GUARD_H'));
check('非条件行：普通语句', !isPreprocessorConditionLine('if (FEATURE) { count++; }'));
check('非条件行：#define', !isPreprocessorConditionLine('#define FEATURE 1'));
check('非条件行：#include', !isPreprocessorConditionLine('#include "config.h"'));
check('非条件行：变量赋值', !isPreprocessorConditionLine('    FEATURE = 3;'));

index.replaceProject(a, [def('FEATURE', path.join(rootA, 'config.h'), 42)]);
check('replaceProject 更新行号', index.lookup(path.join(rootA, 'module.h'), 'FEATURE').line === 42, index.lookup(path.join(rootA, 'module.h'), 'FEATURE'));

index.clearProject(a);
check('clearProject 后不再命中 A', index.lookup(path.join(rootA, 'module.h'), 'FEATURE') === undefined, index.lookup(path.join(rootA, 'module.h'), 'FEATURE'));
check('clearProject 不影响 B', index.lookup(path.join(rootB, 'module.h'), 'FEATURE').line === 8, index.lookup(path.join(rootB, 'module.h'), 'FEATURE'));

index.clear();
check('clear 清空全部索引', index.lookup(path.join(rootB, 'module.h'), 'FEATURE') === undefined && index.definitionFiles().size === 0, index.definitionFiles());

console.log(`\nmacro-navigation: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
