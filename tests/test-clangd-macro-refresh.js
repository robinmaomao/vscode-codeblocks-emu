// 宏修改后的实时刷新接线回归：
//  - 保存/外部 watcher 都触发宏上下文重算
//  - -D flags 指纹变化才重启 clangd；仅定义位置变化只更新导航索引
//  - 关闭宏上下文/工程关闭时清空索引
//  - 旧 header-context 文件被清理
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const ext = fs.readFileSync(path.join(root, 'dist', 'extension.js'), 'utf-8');
const headerCtx = fs.readFileSync(path.join(root, 'dist', 'tools', 'clangdHeaderContext.js'), 'utf-8');
const headerCtxSrc = fs.readFileSync(path.join(root, 'src', 'tools', 'clangdHeaderContext.ts'), 'utf-8');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('OK   ' + name); }
  else { fail++; console.log('FAIL ' + name); }
}

check('保存路径触发宏上下文刷新', ext.includes('scheduleHeaderMacroContextRefresh(d.uri.fsPath)'));
check('外部 watcher 先触发宏上下文刷新', /function handleWorkspaceCppFileEvent[\s\S]{0,500}scheduleHeaderMacroContextRefresh\(uri\.fsPath\)/.test(ext));
check('宏上下文开关参与 watcher 创建', /clangdExternalRefreshEnabled\(\) \|\| headerMacroContextEnabled\(\)/.test(ext));
check('设置切换 headerMacroContext 会重建 watcher', ext.includes("e.affectsConfiguration('codeblocks.clangd.headerMacroContext')"));
check('工程外定义文件变化也会刷新', ext.includes('macroNavigationIndex.definitionFiles()'));
check('生成使用 -D 而非 -include context', ext.includes('flags: [...preFlags.flags, ...context.defines]') && !ext.includes("'-include', context.path"));
check('不再使用 context.path 判断', !ext.includes('context.path'));
check('旧 header-context 文件被清空', /pruneHeaderContextCache\)?\(cacheDir, new Set\(\)\)/.test(ext));
check('导航索引原子替换', ext.includes('macroNavigationIndex = nextMacroNavigationIndex'));
check('关闭 clangd 时清空索引', /if \(!clangdEnabled\) \{\s*\n\s*fallbackEnabled = true;[\s\S]{0,300}macroNavigationIndex = new clangdMacroNavigation_1\.MacroNavigationIndex\(\)/.test(ext));
check('无工程时清空索引', /if \(!openProjects\.length\) \{\s*\n\s*macroNavigationIndex = new clangdMacroNavigation_1\.MacroNavigationIndex\(\)/.test(ext));
check('关闭工程时清理该工程索引', /macroNavigationIndex\.clearProject\(removed\)/.test(ext));
check('关闭工程不再无条件重置宏指纹', !/clearProject\(removed\);[\s\S]{0,120}lastHeaderMacroContextFingerprint = ''/.test(ext));
check('flags 变化才标记 headerMacroContextChanged', ext.includes('contextFingerprint !== lastHeaderMacroContextFingerprint'));
check('flags 变化在 restartOnConfigChange=false 时强制重启', ext.includes('Header macro -D flags changed; restarting clangd'));
check('仅位置变化不写入 headerMacroContextChanged', ext.includes('lastHeaderMacroContextFingerprint = contextFingerprint'));
check('宏定义位置参与索引更新', ext.includes('nextMacroNavigationIndex.replaceProject(d.project, context.definitions)'));
check('DefinitionProvider 覆盖 clangd 全部 C 系语言', /'c', 'cpp', 'cuda-cpp', 'objective-c', 'objective-cpp'/.test(ext) && ext.includes("{ language, scheme: 'file' }"));
check('DefinitionProvider 只在预处理条件行接管', ext.includes('isPreprocessorConditionLine)(document.lineAt(position.line).text)'));
check('DefinitionProvider 只在命中宏时返回位置', ext.includes('if (!loc)') && ext.includes('return undefined;') && ext.includes('new vscode.Location('));
check('生成器不再写上下文头文件', !headerCtx.includes('buildContextHeader(') && !headerCtx.includes('writeIfChanged('));
check('生成器返回 defines 与 definitions', headerCtxSrc.includes('defines: string[]') && headerCtxSrc.includes('definitions: MacroDefinitionLocation[]'));

// —— 宏修改后的即时刷新（快照复用 + 短去抖 + 立即重启） ——
check('快应用与“是否定义文件”解耦', /const trackedDefinition = macroNavigationIndex\.isDefinitionFile\(file\);\s*\n\s*const fast = canFastRefreshMacroContext\(\)/.test(ext));
check('去抖分级 120 / 250 / 500ms', /\}, fast \? \(trackedDefinition \? 120 : 250\) : 500\);/.test(ext));
check('宏相关文件判定不再按扩展名过滤', /function isMacroRelevantFile\(file\) \{\s*\n\s*if \(!file\)\s*\n\s*return false;\s*\n\s*if \(macroNavigationIndex\.isDefinitionFile\(file\)\)\s*\n\s*return true;/.test(ext));
check('宏相关根包含工程 include 目录与系统头目录', ext.includes('...lastClangdSnapshot.projects.flatMap((d) => d.includeDirs)') && ext.includes('...lastClangdSnapshot.systemIncludesAll'));
check('快照已收录的源文件也触发刷新', /for \(const entry of lastClangdSnapshot\.entries\) \{\s*\n\s*if \(normPath\(entry\.file\) === key\)\s*\n\s*return true;/.test(ext));
check('非 C 扩展名定义文件有 per-file watcher', ext.includes('function reconcileDefinitionFileWatchers') && ext.includes('MAX_DEFINITION_FILE_WATCHERS'));
check('索引更新后同步定义文件 watcher', /if \(navigationCurrent\)\s*\n\s*reconcileDefinitionFileWatchers\(\);/.test(ext));
check('watcher 关闭时释放定义文件 watcher', /function disposeClangdFileWatchers\(\)[\s\S]{0,200}disposeDefinitionFileWatchers\(\)/.test(ext));
check('快路径复用生成快照', ext.includes('function refreshMacroContextFast()') && ext.includes('lastClangdSnapshot.signature === clangdSnapshotSignature()'));
check('快路径失败回退全量生成', /if \(useFast && refreshMacroContextFast\(\)\)\s*\n?\s*return;\s*\n?\s*void generateClangdForWorkspace\(\);/.test(ext));
check('立即重启窗口 200ms 且不设最小间隔', /clangdRestart\.request\(\{ debounceMs: 200, minIntervalMs: 0 \}\)/.test(ext));
check('宏变化在重启必经路径上走立即重启', /if \(headerMacroContextChanged\)\s*\n?\s*scheduleImmediateClangdRestart\(\);/.test(ext));
check('强制重启分支使用立即重启', /Header macro -D flags changed[\s\S]{0,200}scheduleImmediateClangdRestart\(\)/.test(ext));
check('快照应用单飞 + 尾随合并', ext.includes('clangdApplyRunning') && ext.includes('pendingClangdApply'));
check('快照签名覆盖工程与编译器设置', /function clangdSnapshotSignature\(\)[\s\S]{0,900}CLANGD_GENERATED_KEYS/.test(ext));
check('全量生成清空宏缓存', ext.includes('resetHeaderMacroContextCaches'));
check('生产代码保留缓存统计接口', headerCtxSrc.includes('export function macroContextCacheStats') && headerCtxSrc.includes('export function resetHeaderMacroContextCaches'));
check('-dM 缓存键包含工程头文件指纹', headerCtxSrc.includes('headersSignature') && headerCtxSrc.includes('`M:${commandSignature}:${headersSignature}`'));
check('-dD 只在定义缺失时执行', /definitionMap\.size < selectedNames\.size/.test(headerCtxSrc));

console.log(`\nmacro-refresh: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
