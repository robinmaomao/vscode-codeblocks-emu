/**
 * 扩展入口 —— 注册命令、管理项目/构建生命周期
 *
 * 对应 Code::Blocks 的 pluginmanager / compilergcc 插件入口角色。
 */
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { spawn } from 'child_process';
import { execFile } from 'child_process';
import { isExecutableTargetType, resolveExecutablePath, requiresExecutableExtensionForLaunch } from './build/outputPath';
import { ProjectParser, WorkspaceParser } from './model/parser';
import { Project, BuildTarget, ProjectFile, TargetType, CommandType, Workspace, OptionsRelation, OptionsRelationType, LinkerExecutableOption, supportsCurrentPlatform, PLATFORM_ALL, MakeCommandsMap } from './model/types';
import { serializeProject } from './model/projectWriter';
import { createProjectFromTemplate, PROJECT_TEMPLATES } from './project/newProject';
import { getUserTemplate, instantiateUserTemplate, isValidProjectName, listUserTemplates, saveAsUserTemplate } from './project/userTemplates';
import { Compiler } from './compiler/compiler';
import { buildCompilerInstance as buildCompilerInstanceCore } from './compiler/compilerFactory';
import { CompilerRegistryDeps, findRegisteredCompilerId, resolveEffectiveCompilerId } from './compiler/compilerRegistry';
import { BoundedMap, buildCompilerCacheKey } from './compiler/compilerCache';
import { resolveProgramsForCompiler, setProgramsForCompiler } from './compiler/compilerPrograms';
import { CompilerOptionsLoader } from './compiler/optionsLoader';
import {
  buildCompilerCatalog,
  languageFlagsSignature,
  readCompilerFlagStores,
  readLanguageFlags,
} from './compiler/compilerFlagSettings';
import { CodeBlocksConfig } from './compiler/codeblocksConfig';
import { detectAllCompilersAsync, DetectedCompiler } from './compiler/detector';
import { BuildOptionsPanel } from './ui/buildOptionsPanel';
import { RunTargetsPanel, RunTargetsData } from './ui/runTargetsPanel';
import { BuildOptionsData, BuildOptionsScopeData } from './ui/buildOptionsView';
import { ProjectPropertiesPanel, TargetEditData, FileEditData, BuildOptionsEditData, SearchDirsEditData, ProjectSettingsEditData, BuildScriptsEditData, NotesEditData, VirtualTargetEditData, DebuggerSettingsEditData, BuildOptionsRuntime } from './ui/projectPropertiesPanel';
import { applyProjectCodeCompletionSearchPaths, parseProjectCodeCompletionSearchPaths } from './model/projectCodeCompletionExtensions';
import { ProjectTreeProvider } from './ui/projectTreeProvider';
import { registerStatusBarMenu, MenuDynamicData } from './ui/statusBarMenu';
import { BuildLogTreeProvider } from './ui/buildLogTreeProvider';
import { buildProjectTarget, cleanProjectTarget, getMakeCommand, runMakeBuildCommand } from './build/buildProject';
import type { BuildProjectResult } from './build/buildProject';
import type { BuildDiagnosticsBudget, BuildLogDiagnostic, BuildLogProject, BuildLogSummary } from './build/buildSummary';
import type { ToolContext as AgentToolContext } from './api/toolRegistry';
import type { CompilerProvider } from './api/compilerService';
import type { BuildOutcome, BuildRequest } from './api/buildService';
import { selectBuildTarget, assertTargetRunnable } from './api/buildService';
import { resolveRunWorkingDir } from './api/runService';
import { ControlError } from './api/types';
import { registerLanguageModelTools } from './lm/tools';
import { registerCodeblocksMcpProvider } from './mcp/provider';
import { isAgentEnabled, isAgentReadOnly, isAgentScriptsAllowed } from './api/agentPolicy';
import { normalizeBuildLogAutoFocusMode, maybeAutoFocusBuildLog } from './ui/buildLogFocus';
import { openFileAtLocation } from './ui/openLocation';
import { buildDiagnosticPathIndex, createDiagnosticResolver, isNavigableDiagnosticFile } from './build/diagnosticPath';
import { AnalysisTreeProvider, AnalysisData, AnalysisProjectInfo, LastBuildMeta } from './ui/analysisTreeProvider';
import { SymbolTreeProvider } from './ui/symbolTreeProvider';
import { BuildSpinRenderState, nextBuildSpinRender } from './ui/buildStatusRender';
import { createRunTerminal, setRunTerminalRegistry, createWorkspaceRunTerminalRegistry } from './ui/runTerminal';
import { BuildEngine } from './build/buildEngine';
import { analyzeWorkspacePath, arePromptScanLocationsDisabled, countFilesCapped, mergePromptScanLocations, PROMPT_SCAN_LOCATIONS } from './build/workspacePathGuard';
import {
  COMPILER_CACHE_INSTALL,
  buildInstallGuideItems,
  clearCompilerCacheResolveCache,
  decideCompilerCachePrompt,
  CompilerCacheDetection,
  CompilerCacheKind,
  CompilerCachePromptFlags,
  CompilerCacheTool,
  normalizeCompilerCacheKind,
  queryToolVersion,
  resolveCompilerCachePath,
} from './build/compilerCache';
import { createCbOutput, CbOutput } from './build/cbChannel';
import { warmWindowsSystemPath } from './tools/windowsPath';
import { BuildCancelSource, BuildCancelHandle } from './build/cancelToken';
import { expandMacros } from './build/scriptRunner';
import { applyGeneratedFiles } from './build/generatedFiles';
import { buildLogBaseName, renderHtmlBuildLog } from './build/htmlBuildLog';
import { cbBuiltinVars, replaceCbMacros, globalVariables, envVarMap } from './compiler/cbMacros';
import { buildLogPrefs, logT, msg, quietSuccess, resetBuildLogPrefsCache } from './build/logLang';
import { decodeText, OutputLineDecoder } from './tools/encoding';
import { ASM_HASH_COMMENT_SETTING, ASM_LANGUAGE_ID, asmCommentsRule } from './tools/asmCommentConfig';
import * as i18n from './i18n';
import { clearBackticksCache, CommandGenerator } from './compiler/commandGenerator';
import { OutputParser } from './build/outputParser';
import { isCompilerUsable, renderInvalidCompilerMessage, renderTriedCompilerPaths, triedCompilerPaths } from './build/invalidCompiler';
import { collectClangdEntriesDetailed, writeClangdDatabase, CompileCommandEntry } from './build/compileCommands';
import { buildHeaderContextVariants, createProjectHeaderMacroContext, extractHeaderPreprocessorFlags, pruneHeaderContextCache, resetHeaderMacroContextCaches, HeaderMacroContextResult } from './tools/clangdHeaderContext';
import { MacroNavigationIndex, isPreprocessorConditionLine } from './tools/clangdMacroNavigation';
import { isHeaderExtension } from './tools/clangdHeaderExtensions';
import { DiagnosticPublisher } from './build/diagnosticPublisher';
import { asExcludePatterns, collectOutputDirs, excludeGlobsFor, isLegacyAutoGlob, mergeExcludePatterns, pairedLegacySearchGlobs, removeExcludePatterns } from './build/watcherExclude';
import { detectClangd, queryCompilerSystemIncludes, queryCompilerTarget, resolveCompilerProgram, updateClangdUserConfig, clangdUserConfigPath, clearClangdDetectionCache, extraConfigWarnings, findStaleClangdFragments, listManagedFragments, cleanStaleClangdFragments, readClangdUserConfigText, preferClangdSource } from './tools/clangd';
import { ClangdInactiveRegionsWatcher } from './tools/clangdInactiveRegions';
import {
  CLANGD_CLIENT_STATE_RUNNING,
  CLANGD_CLIENT_STATE_STOPPED,
  CLANGD_RESTART_MAX_RETRIES,
  CLANGD_RESTART_MIN_INTERVAL_MS,
  ClangdRestartReason,
  createClangdRestartCoalescer,
  decideClangdRestart,
  nextClangdRestartRetry,
  shouldRestartClangdForConfigChange,
  waitForClangdRestartable,
} from './tools/clangdRestart';
import {
  CLANGD_FOCUS_REFRESH_MIN_INTERVAL_MS,
  CPP_FILE_WATCH_GLOB,
  RecentSaveTracker,
  createExternalRefreshScheduler,
  isCppSourceFile,
  isRecentSelfClangdConfigWrite,
  shouldRefreshClangdForExternalChange,
  shouldRefreshClangdOnFocus,
} from './tools/clangdExternalRefresh';
import { SymbolIndex, registerFallbackIntelliSense } from './tools/codeCompletion';
import { GdbDebugAdapter } from './debug/gdbDebugAdapter';
import { debugStateChanged, getActiveAdapter, setDebugTraceEnabled, setDebugTraceSink } from './debug/debugRegistry';
import { parsePsList, parseTasklist, ProcessInfo } from './debug/miParse';
import { resolveGdbPath } from './debug/gdbLocate';
import { createDebugConfigurationProviders, DebugConfigProviderHost, DerivedLaunchConfig } from './debug/debugConfigProvider';
import { RegistersTreeProvider } from './ui/registersTreeProvider';
import { scanTodos } from './tools/todoScanner';
import { Bookmark, toggleBookmark, nextBookmark, prevBookmark, locateBookmarkLineInDocument } from './tools/bookmarks';
import { findProjectIncludeFile, parseIncludeDirective, resolveIncludePath } from './tools/includeResolver';
import { countFiles, isSourceFile } from './tools/codeStats';
import { formatActiveDocument } from './tools/astyle';
import {
  PARALLEL_JOBS_MIGRATION_KEY,
  PARALLEL_JOBS_MIGRATION_VALUE,
  PARALLEL_JOBS_MIGRATION_VERSION,
  hasExplicitSetting,
  parallelJobsMigrationScopes,
} from './settings/migration';
import { applyHeaderGuard } from './tools/headerGuard';
import { tidyCommentBlock } from './tools/tidyComments';
import { registerToolCommands } from './features/toolCommands';
import { registerAgentSkillCommand } from './features/agentSkill';
import { registerCodeblocksChatParticipant } from './chat/participant';
import { registerAgentHistoryCommands } from './agent/historyCommands';
import { AgentHistoryStore } from './agent/historyStore';
import { registerDebugInstructionCommands } from './features/debugCommands';
import { useTaskTerminalForNoProjectCompile } from './features/noProjectCompileSettings';
import { runCapture } from './tools/profiler';
import { filterSymbols, parseNmOutput, SymbolRow } from './tools/symtab';
import { parseToolsSetting, buildToolInvocation, ToolContext } from './tools/toolRunner';
import { applyCustomVariables } from './model/customVariables';
import { parseProjectDebuggerConfig, mergeRemoteOptions, applyProjectDebuggerConfig, RemoteDebuggingOptions } from './model/projectDebuggerExtensions';
import { setProjectDependencies, wouldCreateCycle } from './model/workspaceWriter';
import { registerWorkspaceCommands } from './features/workspaceCommands';
import { registerNewProjectCommands } from './features/newProjectCommands';
import {
  completeAutoVersioningBuild,
  prepareAutoVersioningBuild,
  registerAutoVersioningCommands,
} from './features/autoVersioningCommands';
import { registerProfilerCommands } from './features/profilerCommands';
import { showProjectManager } from './features/projectManager';
import { PathOwnerIndex, buildPathOwnerIndex, findSoleOwner, normFilePath } from './model/pathOwnerIndex';
import { generateMakefile } from './build/makefileExporter';
import { buildProjectFromImport, importDevProject, importDspProject, importVcxproj } from './project/projectImporter';
import { projectChangeTracker, ProjectChangeTracker } from './project/projectChangeTracker';
import { buildTargetExportProject } from './project/exportTarget';
import { enumerateRecursiveSourceFiles, buildUnitXmlForTargets } from './project/recursiveAdd';
import {
  findUnitTags,
  insertUnitsIntoProjectText,
  removeUnitFromCbpText,
  renameUnitInCbpText,
  setUnitOptionInCbpText,
} from './project/unitText';
import { writeFileAtomicSync } from './model/atomicWrite';
import { ProjectTextFile, ProjectTextMeta, readProjectTextFile, tryReadProjectTextFile, writeCanonicalProjectFile, writeProjectTextFile } from './model/projectTextFile';
import { buildNoProjectCompilePlan, runNoProjectCompile } from './build/noProjectCompile';
import {
  addVirtualFolder,
  renameVirtualFolder,
  deleteVirtualFolder,
  countFilesUnderVirtualFolder,
  assignFileToVirtualFolder,
  validateVirtualFolderPath,
} from './model/virtualFolders';
import { collectConflicts, normalizeKey, parseJsonc, KeybindingDef, ConflictItem } from './tools/keybindingConflicts';
import {
  MANAGED_COMMANDS, MANAGED_KEYBINDINGS, buildExportPayload, buildKeybindingRows, computeDesiredEntries,
  diffManaged, parseImportPayload, parseOverrides, readManagedEntries, updateKeybindingsText, validateChord,
} from './tools/keybindingConfig';
import { KeybindingPanel, KeybindingPanelState } from './ui/keybindingPanel';
import { registerProjectSearch, ProjectSearchRegistration } from './ui/projectSearchView';

/** 已打开的项目列表（顺序即编译顺序） */
let openProjects: Project[] = [];
/** 工作区项目依赖（工程绝对路径 → 依赖的绝对路径列表，来自 .workspace 的 <Depends>） */
let workspaceDeps: Record<string, string[]> = {};
/** 当前打开的 .workspace 文件（C1 依赖编辑用；仅打开 .cbp 时为 undefined） */
let openedWorkspaceFile: string | undefined;
/** `.workspace` 外部修改跟踪（独立于 .cbp，语义同 ProjectChangeTracker） */
const workspaceChangeTracker = new ProjectChangeTracker();
/** 当前活动项目（状态栏 Target/Compiler 针对的对象） */
let activeProject: Project | undefined;
let outputChannel: CbOutput;
let diagnosticCollection: vscode.DiagnosticCollection;
let memoryChannel: vscode.OutputChannel | undefined;
let profilerChannel: vscode.OutputChannel | undefined;
let annotatedSourceChannel: vscode.OutputChannel | undefined;

/** 惰性创建 Profiler 输出通道（gprof 结果；与构建日志分开） */
function profilerOutputChannel(): vscode.OutputChannel {
  if (!profilerChannel) {
    profilerChannel = vscode.window.createOutputChannel('Code::Blocks Profiler');
    extContext?.subscriptions.push(profilerChannel);
  }
  return profilerChannel;
}

/** gprof -A 源码注解输出通道（内容可能较大，与摘要分开） */
function annotatedSourceOutputChannel(): vscode.OutputChannel {
  if (!annotatedSourceChannel) {
    annotatedSourceChannel = vscode.window.createOutputChannel('Code::Blocks Profiler (Annotated Source)');
    extContext?.subscriptions.push(annotatedSourceChannel);
  }
  return annotatedSourceChannel;
}

/** 惰性创建 Memory 输出通道（Examine memory 结果；与构建日志分开） */
function memoryOutputChannel(): vscode.OutputChannel {
  if (!memoryChannel) {
    memoryChannel = vscode.window.createOutputChannel('Code::Blocks Memory');
    extContext?.subscriptions.push(memoryChannel);
  }
  return memoryChannel;
}

let compilerLoader: CompilerOptionsLoader | undefined;
let compilerResourcesDir = '';
let codeBlocksConfig: CodeBlocksConfig | undefined;
let projectTreeProvider: ProjectTreeProvider | undefined;
let projectTreeView: vscode.TreeView<any> | undefined;
/** 工程搜索视图（上下文变化时通知；deactivate 时释放 worker/定时器） */
let projectSearch: ProjectSearchRegistration | undefined;
let buildLogTreeProvider: BuildLogTreeProvider | undefined;
let symbolTreeProvider: SymbolTreeProvider | undefined;
let analysisTreeProvider: AnalysisTreeProvider | undefined;
/** 最近一次构建摘要（供工程分析视图） */
let lastBuildMeta: LastBuildMeta | undefined;
let extContext: vscode.ExtensionContext | undefined;
/** 当前一次构建累积的项目摘要（供 Build Log 视图） */
const currentBuildProjects: BuildLogProject[] = [];
/**
 * 本次构建中「不写入 Build Log 视图」的项目摘要（makefile 模式）。
 * Build Log 保持既有 UI 行为不渲染它们，但 `codeblocks_build_status` 需要能看到本次结果。
 */
const currentBuildExtraProjects: BuildLogProject[] = [];
/** 最近一次构建中未写进 Build Log 的摘要（makefile 模式；供 build_status 合并展示） */
let lastBuildExtraProjects: BuildLogProject[] = [];
/** 本次构建的诊断预算（跨项目累计；maxReportedErrors 截断判断） */
const buildDiagnosticsBudget: BuildDiagnosticsBudget = { errorCount: 0, truncated: false };
/** 当前构建的取消源（「停止构建」命令与通知取消按钮共用） */
let currentBuildCancel: BuildCancelSource | undefined;
/** 构建进行中互斥标志（防止双开构建进程打架） */
let buildInProgress = false;
/** 构建前交互（停调试器 / Rebuild 确认）进行中：与真正的构建分开计数，避免状态栏误显示“构建中” */
let buildPreflightInProgress = false;
/**
 * 构建期间被推迟的 clangd 重启（见 scheduleClangdRestart）。
 * 构建中切换活动工程/改编译器会重建 compile_commands.json 并要求 clangd 重启；
 * 若立刻重启，clangd 的整库重索引会与编译进程抢 CPU（用户反馈「构建时 CPU 100%」的叠加因素之一）。
 * 延迟到构建结束再重启：索引峰值与编译峰值错开，DB 内容不变时（skipped）本就不会重启。
 */
let pendingClangdRestart = false;
/**
 * 构建期间被推迟的编译数据库（compile_commands.json）生成。
 * 生成链路要同步 spawn 交叉编译器取系统头（`-E -v` / `-dumpmachine`，单次可达数百 ms），
 * 构建期间跑会与编译进程抢 CPU、并阻塞扩展宿主 —— 统一推迟到构建结束。
 */
let pendingClangdGeneration = false;
let pendingClangdGenerationInteractive = false;

/** 底部状态栏构建目标项 */
let targetStatusBar: vscode.StatusBarItem | undefined;
/** 各工程的构建目标标题（filename -> targetTitle，对齐 CodeBlocks cbProject::m_ActiveTarget 按工程存储） */
let selectedTargets = new Map<string, string>();
/** 各工程构建目标记忆的 workspaceState key */
const SELECTED_TARGETS_KEY = 'codeblocks.selectedTargets';
/** 底部状态栏：构建（Build/Rebuild/Build Workspace/Rebuild Workspace 整合为单项） */
let buildStatusBar: vscode.StatusBarItem | undefined;
/** 底部状态栏：编译器选择 */
let compilerStatusBar: vscode.StatusBarItem | undefined;
/** 底部状态栏：检测到未打开的 Code::Blocks 项目入口 */
let cbpStatusBar: vscode.StatusBarItem | undefined;
/** 检测到但未打开的 .cbp 文件（供状态栏入口重新打开） */
let pendingCbpFiles: string[] = [];
/** 已登记的工程文件（.cbp/.workspace 归一化路径）——.cbp 监视器事件走增量登记，避免每次事件全量扫描工作区 */
let knownProjectFiles = new Set<string>();
/** 全工作区工程扫描的结果缓存（TTL 内复用；见 findProjectFiles） */
let projectScanCache: string[] = [];
let projectScanCacheAt = 0;
/** 全工作区工程扫描的单飞句柄（同一时刻只允许一个 ripgrep 扫描在跑） */
let projectScanInFlight: Promise<string[]> | undefined;
/** 工作区工程扫描的重目录排除（.cbp/.workspace 不会出现在这些目录；显式传 exclude 会覆盖 files.exclude，故把默认项写回） */
const PROJECT_SCAN_EXCLUDE =
  '**/{node_modules,.git,.svn,.hg,CVS,Output,obj,bin,build,out,dist,Debug,Release,.objs,.deps,.vs,__pycache__}/**';
/** 工程扫描结果缓存有效期（毫秒） */
const PROJECT_SCAN_TTL_MS = 30_000;
/** 工程扫描结果上限（历史：两次 findFiles 各 500，合并为一次后放宽到 1000） */
const PROJECT_SCAN_MAX_RESULTS = 1000;
/** codeblocks.todo.keywords 默认值（与 package.json 声明一致；headless/无宿主读取时使用） */
const TODO_KEYWORDS_DEFAULT = ['TODO', 'FIXME', 'NOTE', 'HACK', 'XXX'];

/** 兜底 IntelliSense 符号索引（clangd 不可用时启用） */
const fallbackIndex = new SymbolIndex();
/** 兜底是否生效（检测到 clangd 后置为 false） */
let fallbackEnabled = true;
/** clangd 是否接管诊断（检测到 clangd 后置为 true：构建引擎不再写 Problems 面板） */
let clangdDiagnosticsEnabled = false;
/** clangd 配置生成的去抖定时器 */
let clangdGenTimer: NodeJS.Timeout | undefined;
/** clangd 配置生成进行中标志（防止并发写同一文件） */
let clangdGenRunning = false;
/** 生成期间到达的重新生成请求（合并为一次；避免「改设置恰逢生成中」被静默丢弃） */
let clangdGenPending = false;
/** 被合并的请求中是否含交互式（手动命令）：有则重跑时保留交互提示 */
let clangdGenPendingInteractive = false;
/**
 * 本次生成后是否需要重启 clangd（仅当编译数据库/配置实际变化时执行）与触发原因：
 *  - 'open'：打开工程（含从状态栏打开检测到的工程）——新工程首次生成数据库/配置，
 *    或重新打开时配置有变化；打开动作本身就是"让它开始按本工程分析"，
 *    故**不受** codeblocks.clangd.restartOnActiveProjectSwitch 限制
 *  - 'project'：切换活动工程（受 codeblocks.clangd.restartOnActiveProjectSwitch 控制）
 *  - 'compiler'：编译器设置变化（compilerId / masterPath / compilerPrograms）——已打开文件的诊断/补全
 *    全部基于旧编译命令推导，必须重启才会按新编译器重新分析
 */
let restartClangdReason: ClangdRestartReason | undefined;
/** clangd.enabled 的上次取值（只在「开 → 关」时提醒既有片段仍在生效，避免其它设置变更重复弹窗） */
let clangdEnabledLast = true;
/** 修复 clangd 扩展 inactiveRegions 装饰在客户端重启后不再显示的问题 */
let inactiveRegionsWatcher: ClangdInactiveRegionsWatcher | undefined;
/** 外部 C/C++ 文件改动 → clangd 重解析合并器（见 tools/clangdExternalRefresh.ts） */
let clangdExternalRefresh: ReturnType<typeof createExternalRefreshScheduler> | undefined;
/** 工作区 C/C++ 文件 watcher（按「clangd 扩展已安装 + clangd.enabled + 自动刷新开关」动态创建/销毁） */
let cppFileWatcher: vscode.FileSystemWatcher | undefined;
/** clangd 配置文件 watcher（工程 `.clangd` + 用户级 `config.yaml`；配置变化需要重启 clangd） */
let clangdConfigWatchers: vscode.FileSystemWatcher[] = [];
/** 本地保存时间窗：watcher 事件来自 VS Code 自身保存时跳过（clangd 已收到 didSave） */
const recentLocalSaves = new RecentSaveTracker();
/** 构建期间到达的外部改动刷新请求（构建结束由 flushPendingClangdRestart 补执行） */
let pendingClangdExternalRefresh = false;
/** 最近一次触发刷新的外部改动文件（仅用于留痕） */
let lastExternalChangePath = '';
/** 本次外部刷新由文件 watcher 还是窗口焦点兜底触发（决定留痕文案） */
let externalRefreshReason: 'file' | 'focus' = 'file';
/** 窗口焦点兜底刷新上次执行时间（10s 节流，避免每次 Alt-Tab 都重解析） */
let lastFocusClangdRefreshAt = 0;
/** 扩展自身写 config.yaml 的时间：配置 watcher 据此跳过自己写入产生的事件 */
let lastSelfClangdConfigWriteAt = 0;
/** 本次生成的宏 flags 指纹是否变化（变化才需要重写 clangd 配置/重解析） */
let headerMacroContextChanged = false;
/** 上次生成的宏 flags 指纹；仅位置变化不应触发 clangd 重启 */
let lastHeaderMacroContextFingerprint = '';
/** 宏定义导航索引：-D 宏在 clangd 里没有定义位置，由扩展补回原始头文件 */
let macroNavigationIndex = new MacroNavigationIndex();
/** 防止旧的宏生成结果覆盖新结果（工程关闭/设置切换时递增） */
let macroNavigationGeneration = 0;
/** 宏上下文刷新去抖定时器（宏相关文件保存/外部变化后触发） */
let headerMacroContextRefreshTimer: NodeJS.Timeout | undefined;
/** 去抖回调使用的计划：快应用（复用生成快照）/ 全量生成 */
let headerMacroContextRefreshFast = false;
/** 额外 watcher：非 C/C++ 扩展名的宏定义文件（按文件创建，索引变化时重建） */
let definitionFileWatchers: Array<{ key: string; watcher: vscode.FileSystemWatcher }> = [];
/** 定义文件 per-file watcher 上限（超过则降级为扩展名级 watcher，避免 watcher 泛滥） */
const MAX_DEFINITION_FILE_WATCHERS = 64;

/** clangd 扩展 ID（检测“是否接管 Problems 诊断”与扩展安装状态变化） */
const CLANGD_EXTENSION_ID = 'llvm-vs-code-extensions.vscode-clangd';
/** 上次看到的 clangd 扩展安装状态（用于只在状态真的变化时重新探测/重建） */
let clangdExtensionPresent = false;

/**
 * 参与 clangd 用户配置 / 编译数据库生成的设置键（任一变化都需要重建）。
 * 其余 `codeblocks.clangd.*` 键不改变产物，不应触发整库重建：
 *  - buildLogDiagnostics：只决定 Build Log 展示来源
 *  - restartOnActiveProjectSwitch：只决定切换工程时是否重启 clangd
 */
const CLANGD_GENERATED_KEYS = [
  'codeblocks.clangd.enabled',
  'codeblocks.clangd.forcedIncludes',
  'codeblocks.clangd.headerMacroContext',
  'codeblocks.clangd.suppressedWarnings',
  'codeblocks.clangd.suppressHeaderDiagnostics',
  'codeblocks.clangd.unusedIncludes',
  'codeblocks.clangd.headerInsertion',
  'codeblocks.clangd.indexBackground',
  'codeblocks.clangd.indexStandardLibrary',
  'codeblocks.clangd.clangTidy',
  'codeblocks.clangd.completionAllScopes',
  'codeblocks.clangd.inlayHints',
  'codeblocks.clangd.documentationCommentFormat',
  'codeblocks.clangd.excludeDirs',
  'codeblocks.clangd.builtinHeaders',
  'codeblocks.clangd.extraConfig',
] as const;

/** 生成快照里的单工程数据（宏修改快路径复用，不再重建编译命令） */
interface ClangdProjectData {
  project: Project;
  rawEntries: CompileCommandEntry[];
  includeDirs: string[];
  compilerC?: string;
  compilerCpp?: string;
}

/** 一次完整生成的输入快照：签名一致时可直接重算宏上下文（宏保存快路径） */
interface ClangdSnapshot {
  signature: string;
  projects: ClangdProjectData[];
  orderedProjects: Project[];
  entries: CompileCommandEntry[];
  cacheDir: string;
  scope: string;
  targetTriple?: string;
  systemIncludesAll: string[];
  firstCompilerPath?: string;
  entryCount: number;
  databaseUnchanged: boolean;
}

/** 最近一次成功收集的生成快照（保存宏定义文件时走快路径） */
let lastClangdSnapshot: ClangdSnapshot | undefined;
/** 应用快照的入参（快路径复用同一份，只是不交互） */
interface ClangdApplyOptions {
  interactive: boolean;
  restartReason: ClangdRestartReason | undefined;
  fromSessionRestore: boolean;
}
/** 快照应用单飞：快路径与全量生成共用同一套“重算宏上下文 + 写配置 + 重启”逻辑 */
let clangdApplyRunning = false;
/** 应用期间到达的请求（只保留最新一条，避免丢失一次 DB/宏更新） */
let pendingClangdApply: { snapshot: ClangdSnapshot; opts: ClangdApplyOptions } | undefined;
/** clangd 客户端最近一次“可认为稳定”的时间点（重启完成 / 扩展激活） */
let clangdClientSettledAt = 0;
/** 客户端稳定多久后跳过 2s 稳定期（刚重启/启动中的客户端仍需等待） */
const CLANGD_STABLE_SETTLE_SKIP_MS = 3000;

/** 汇编注释动态覆盖的 Disposable（设置开启 `#` 时注册；释放后回退静态 `//`） */
let asmCommentOverride: vscode.Disposable | undefined;

/**
 * 汇编注释模式：静态 `language-configurations/asm.json` 默认 `//`；
 * 设置 codeblocks.editor.asmHashComment 开启时动态注册 GAS 原生 `#`（即时生效，无需重载）。
 */
function applyAsmCommentMode(): void {
  const useHash = vscode.workspace.getConfiguration('codeblocks').get<boolean>(ASM_HASH_COMMENT_SETTING, false);
  asmCommentOverride?.dispose();
  asmCommentOverride = undefined;
  if (useHash) {
    // 动态注册优先级高于静态文件配置（VS Code：扩展注册 100 > 文件配置 50）；
    // 仅覆盖 comments，brackets / autoClosingPairs 等仍沿用静态配置。
    asmCommentOverride = vscode.languages.setLanguageConfiguration(ASM_LANGUAGE_ID, {
      comments: asmCommentsRule(true),
    });
  }
}

/**
 * 一次性设置迁移（升级到本版本后执行一次）：
 * - `codeblocks.parallelJobs` 显式 0（旧版「自动 = 逻辑核数 × 2」）→ 8；
 * - 清理已移除的 `codeblocks.clangd.queryDriver` 残留配置项。
 *
 * 失败只写输出通道并返回，不写迁移标记（下次激活重试）；迁移绝不阻塞扩展激活。
 */
async function migrateSettingsOnce(context: vscode.ExtensionContext): Promise<void> {
  if (context.globalState.get<number>(PARALLEL_JOBS_MIGRATION_KEY) === PARALLEL_JOBS_MIGRATION_VERSION) return;
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  let parallelJobsMigrated = false;
  let queryDriverRemoved = false;
  const targetOf = (scope: 'global' | 'workspace' | 'workspaceFolder'): vscode.ConfigurationTarget =>
    scope === 'global'
      ? vscode.ConfigurationTarget.Global
      : scope === 'workspace'
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.WorkspaceFolder;
  const clearQueryDriver = async (c: vscode.WorkspaceConfiguration, target: vscode.ConfigurationTarget): Promise<void> => {
    if (!hasExplicitSetting(c.inspect('clangd.queryDriver'))) return;
    await c.update('clangd.queryDriver', undefined, target);
    queryDriverRemoved = true;
  };
  try {
    const folderCount = vscode.workspace.workspaceFolders?.length ?? 0;
    for (const scope of parallelJobsMigrationScopes(cfg.inspect<number>('parallelJobs'))) {
      // 多根工作区没有单一 resource，不能直接写 WorkspaceFolder 目标（交由下方逐文件夹处理）
      if (scope === 'workspaceFolder' && folderCount !== 1) continue;
      await cfg.update('parallelJobs', PARALLEL_JOBS_MIGRATION_VALUE, targetOf(scope));
      parallelJobsMigrated = true;
    }
    await clearQueryDriver(cfg, vscode.ConfigurationTarget.Global);
    await clearQueryDriver(cfg, vscode.ConfigurationTarget.Workspace);
    // 多根工作区：逐文件夹处理文件夹级覆盖（单根已由上面的 inspect 处理，避免重复写）
    for (const folder of folderCount === 1 ? [] : (vscode.workspace.workspaceFolders ?? [])) {
      const folderCfg = vscode.workspace.getConfiguration('codeblocks', folder.uri);
      if (folderCfg.inspect<number>('parallelJobs')?.workspaceFolderValue === 0) {
        await folderCfg.update('parallelJobs', PARALLEL_JOBS_MIGRATION_VALUE, vscode.ConfigurationTarget.WorkspaceFolder);
        parallelJobsMigrated = true;
      }
      await clearQueryDriver(folderCfg, vscode.ConfigurationTarget.WorkspaceFolder);
    }
  } catch (e) {
    outputChannel.warn(logT('[Code::Blocks] Settings migration failed (will retry on next activation): {0}', e instanceof Error ? e.message : String(e)));
    return;
  }
  await context.globalState.update(PARALLEL_JOBS_MIGRATION_KEY, PARALLEL_JOBS_MIGRATION_VERSION);
  if (parallelJobsMigrated) {
    outputChannel.info(logT("[Code::Blocks] Migrated codeblocks.parallelJobs from 0 (old auto) to 8 for this upgrade; set it back to 0 to use the host's logical core count."));
  }
  if (queryDriverRemoved) {
    outputChannel.info(logT('[Code::Blocks] Removed the obsolete codeblocks.clangd.queryDriver setting (use codeblocks.clangd.builtinHeaders = queryDriver instead).'));
  }
}

// ———— Agent 控制层（Language Model Tools / MCP 的扩展侧接线） ————

/** 扩展侧工具上下文（延迟到激活完成、provider 就绪后创建） */
let agentToolContext: AgentToolContext | undefined;
/** Agent 变更历史（工作区扩展存储；独立于 Agent 总闸，关闭 Agent 后仍可查看/撤销） */
let agentHistoryStore: AgentHistoryStore | undefined;

/** 已注册的 LM Tools 句柄（设置切换时整体注销后重建，无需重载窗口） */
let agentToolsDisposables: vscode.Disposable[] = [];
/** 当前注册时生效的只读标记（与设置不一致时需重建上下文） */
let agentAppliedReadOnly: boolean | undefined;
/** 当前注册时生效的脚本总闸（与设置不一致时需重建上下文） */
let agentAppliedAllowScripts: boolean | undefined;
/** MCP provider 的「定义已变化」事件（设置切换后通知宿主重新拉取） */
const agentMcpChange = new vscode.EventEmitter<void>();

/**
 * Agent 控制面是否允许暴露：设置总闸开启 **且** 工作区受信任。
 * 不受信任的工作区不自动获得写盘 / 执行 / 调试能力（对齐 VS Code 工作区信任模型）。
 */
function agentSurfaceAllowed(): boolean {
  if (!vscode.workspace.isTrusted) return false;
  return isAgentEnabled(vscode.workspace.getConfiguration('codeblocks'));
}

function disposeAgentTools(): void {
  for (const d of agentToolsDisposables) {
    try {
      d.dispose();
    } catch {
      // 单个注销失败不阻断其余
    }
  }
  agentToolsDisposables = [];
  agentToolContext = undefined;
  agentAppliedReadOnly = undefined;
  agentAppliedAllowScripts = undefined;
}

/** 按当前设置注册 / 注销 Agent 控制面（可重入；切换即时生效） */
function applyAgentSurface(reason: string): void {
  if (!agentSurfaceAllowed()) {
    const had = agentToolsDisposables.length > 0;
    disposeAgentTools();
    if (had) outputChannel.info(logT('[Code::Blocks] Agent control disabled ({0})', reason));
    agentMcpChange.fire();
    return;
  }
  const readOnly = isAgentReadOnly(vscode.workspace.getConfiguration('codeblocks'));
  const allowScripts = isAgentScriptsAllowed(vscode.workspace.getConfiguration('codeblocks'));
  // 只读/脚本策略切换也要重建上下文（注册时快照，不能只改设置）
  if (!agentToolsDisposables.length || agentAppliedReadOnly !== readOnly || agentAppliedAllowScripts !== allowScripts) {
    disposeAgentTools();
    const ctx = createAgentToolContext();
    if (readOnly) ctx.readOnly = true;
    ctx.allowScripts = allowScripts;
    ctx.history = agentHistoryStore;
    agentToolContext = ctx;
    // 审计日志：每次工具调用一行（工具名 / 结果 / 耗时）
    agentToolsDisposables = registerLanguageModelTools(ctx, { log: (line) => outputChannel.info(line) });
    agentAppliedReadOnly = readOnly;
    agentAppliedAllowScripts = allowScripts;
    outputChannel.info(logT('[Code::Blocks] Agent control enabled: {0} tools (read-only={1}, scripts={2})', agentToolsDisposables.length, readOnly, allowScripts));
  }
  agentMcpChange.fire();
}

/** 初始化 Agent 控制面：注册 MCP provider + 监听设置/信任变化（LM Tools 由 applyAgentSurface 负责） */
function initAgentSurface(context: vscode.ExtensionContext): void {
  const mcpProvider = registerCodeblocksMcpProvider(context, {
    isEnabled: agentSurfaceAllowed,
    onDidChange: agentMcpChange.event,
  });
  if (mcpProvider) context.subscriptions.push(mcpProvider);
  context.subscriptions.push(agentMcpChange);
  // 扩展停用时注销已注册的工具（正常情况下宿主也会回收，这里保证 dispose 语义完整）
  context.subscriptions.push(new vscode.Disposable(() => disposeAgentTools()));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!e.affectsConfiguration('codeblocks.agent')) return;
    applyAgentSurface('settings changed');
  }));
  if (typeof vscode.workspace.onDidGrantWorkspaceTrust === 'function') {
    context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => applyAgentSurface('workspace trusted')));
  }
  applyAgentSurface('activation');
}

/** Agent 状态摘要（命令与 @codeblocks /status 共用） */
function agentStatusText(context: vscode.ExtensionContext): string {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  const trusted = vscode.workspace.isTrusted;
  const enabled = agentSurfaceAllowed();
  const readOnly = isAgentReadOnly(cfg);
  const allowScripts = isAgentScriptsAllowed(cfg);
  const cli = path.join(context.extensionPath, 'bundle', 'cb-cli.js');
  const mcp = path.join(context.extensionPath, 'bundle', 'cb-mcp.js');
  const skill = path.join(context.extensionPath, 'skills', 'codeblocks-project', 'SKILL.md');
  const exists = (p: string): string => (fs.existsSync(p) ? 'yes' : 'no');
  const history = agentHistoryStore?.stats();
  return [
    `### Code::Blocks Agent Status`,
    '',
    `- Workspace trusted: **${trusted ? 'yes' : 'no'}**`,
    `- \`codeblocks.agent.enabled\`: **${cfg.get<boolean>('agent.enabled', true) ? 'true' : 'false'}**`,
    `- \`codeblocks.agent.readOnly\`: **${readOnly ? 'true' : 'false'}**`,
    `- \`codeblocks.agent.allowScripts\`: **${allowScripts ? 'true' : 'false'}**`,
    `- \`codeblocks.agent.history.enabled\`: **${cfg.get<boolean>('agent.history.enabled', true) ? 'true' : 'false'}**`,
    `- Agent surface allowed: **${enabled ? 'yes' : 'no'}**`,
    `- Registered LM tools: **${agentToolsDisposables.length}**`,
    `- Agent history: **${history ? `${history.entries} change(s), ${history.auditBytes} audit bytes` : 'unavailable'}**`,
    `- History storage: \`${history?.rootDir ?? 'unavailable'}\``,
    `- CLI bundle: \`${cli}\` (exists: ${exists(cli)})`,
    `- MCP bundle: \`${mcp}\` (exists: ${exists(mcp)})`,
    `- Bundled skill: \`${skill}\` (exists: ${exists(skill)})`,
  ].join('\n');
}

/** Agent 历史是否应采集新记录：工作区受信任且设置开启 */
function agentHistoryEnabled(): boolean {
  if (!vscode.workspace.isTrusted) return false;
  return vscode.workspace.getConfiguration('codeblocks').get<boolean>('agent.history.enabled', true);
}

/** 初始化工作区级 Agent 变更历史；无 storageUri（未打开文件夹）时保持不可用。 */
function initAgentHistory(context: vscode.ExtensionContext): void {
  const storage = context.storageUri;
  if (!storage) {
    outputChannel.info(logT('[Code::Blocks] Agent history unavailable: no workspace storage (open a folder first)'));
    return;
  }
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  try {
    const store = new AgentHistoryStore({
      rootDir: path.join(storage.fsPath, 'agent-history'),
      workspaceRoots: (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
      maxEntries: cfg.get<number>('agent.history.maxEntries', 50),
      onError: (message, err) => {
        outputChannel.warn(`[Code::Blocks] ${message}: ${(err as Error)?.message ?? String(err)}`);
      },
    });
    store.setEnabled(agentHistoryEnabled());
    agentHistoryStore = store;
    void store.prune().catch((err) => {
      outputChannel.warn(logT('[Code::Blocks] Agent history prune failed: {0}', (err as Error).message));
    });
    context.subscriptions.push(new vscode.Disposable(() => {
      if (agentHistoryStore === store) agentHistoryStore = undefined;
    }));
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('codeblocks.agent.history')) return;
      store.setLimits(cfg.get<number>('agent.history.maxEntries', 50));
      store.setEnabled(agentHistoryEnabled());
    }));
    if (typeof vscode.workspace.onDidGrantWorkspaceTrust === 'function') {
      context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => store.setEnabled(agentHistoryEnabled())));
    }
    outputChannel.info(logT('[Code::Blocks] Agent history initialized: {0}', path.join(storage.fsPath, 'agent-history')));
  } catch (err) {
    outputChannel.warn(logT('[Code::Blocks] Agent history unavailable: {0}', (err as Error).message));
  }
}

/** 合成构建摘要（makefile 模式 / 清理路径没有 BuildEngine 统计时使用） */
function summarizeAgentBuild(
  project: Project,
  targetTitle: string,
  ok: boolean,
  startMs: number,
  diagnostics: BuildLogDiagnostic[],
): BuildLogSummary {
  const entry: BuildLogProject = {
    projectName: path.basename(path.dirname(project.filename)),
    targetName: targetTitle,
    compilerPath: getCompiler(project.compilerId).programs.C || getCompiler(project.compilerId).name,
    success: ok,
    compiledCount: 0,
    skippedCount: 0,
    failedCount: ok ? 0 : 1,
    linkSuccess: ok,
    linkSkipped: true,
    diagnostics,
    commands: [],
    files: project.files.map((f) => f.absolutePath),
    durationMs: Date.now() - startMs,
    startTime: startMs,
    projectTitle: project.title,
  };
  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  return { success: ok, durationMs: entry.durationMs, startTime: startMs, projects: [entry], errorCount, warningCount };
}

/**
 * agent 构建：复用 UI 构建路径（Build Log / Problems / 状态栏可见），
 * 但跳过所有模态确认（Rebuild / 停止调试），并支持超时取消。
 *
 * 关键约束：
 *  - 取消源必须先于任何 `await` 创建，否则「超时」在构建真正开始前触发会变成空操作；
 *  - 目标必须显式解析（未知目标 → `invalid-input`），不能静默构建「当前选中」目标；
 *  - 摘要取自本次构建的产出（不再读全局「上一次构建」摘要）。
 */
async function agentBuild(req: BuildRequest): Promise<BuildOutcome> {
  const cbp = path.resolve(req.cbp);
  let project = openProjects.find((p) => normPath(p.filename) === normPath(cbp));
  if (!project) {
    await openProject(cbp);
    project = openProjects.find((p) => normPath(p.filename) === normPath(cbp));
  }
  if (!project) throw new ControlError('project-not-found', `Project not found: ${cbp}`);
  // 与 CLI/MCP 同一份目标解析：显式 target 不存在时抛 invalid-input（含可选目标列表）
  const targetTitle = selectBuildTarget(project, req.target);
  assertTargetRunnable(project, targetTitle);
  const startMs = Date.now();

  const cancelSource = new BuildCancelSource();
  const timeoutMs = req.timeoutMs && req.timeoutMs > 0 ? req.timeoutMs : 0;
  let timedOut = false;
  const timer = timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        cancelSource.cancel();
      }, timeoutMs)
    : undefined;

  try {
    if (req.mode === 'clean') {
      if (!claimBuildMutex()) throw new ControlError('build-busy', 'A build is already running');
      try {
        await stopDebuggerIfRunning(false);
        await saveAllBeforeBuild();
        await autoExcludeBuildOutputs({ notify: false });
        currentBuildCancel = cancelSource;
        const result = await cleanTargets(project, targetTitle, cancelSource);
        // clean 不产出新诊断：「截断」标记沿用全局会是上一次构建的遗留值，这里显式清零
        return { ok: result.ok && !timedOut, target: targetTitle, summary: summarizeProducedBuild(result.summary, timedOut, false), timedOut };
      } finally {
        buildInProgress = false;
        currentBuildCancel = undefined;
        flushPendingClangdRestart();
      }
    }

    let produced: BuildLogProject | undefined;
    // 竞态兜底：invokeTool 的预检与 claimBuildMutex 之间可能被并发构建插队，
    // 这里再判一次，让工具拿到明确的 build-busy 而不是「无原因的失败」
    if (buildInProgress) throw new ControlError('build-busy', 'A build is already running');
    const ok = await buildSingleProject(project.filename, req.mode === 'rebuild', {
      interactive: false,
      cancelSource,
      targetOverride: targetTitle,
      onSummary: (summary) => {
        produced = summary;
      },
    });
    // 互斥竞态兜底：预检通过后被并发构建插队时，给出明确 build-busy 而不是「无原因的失败」
    if (!ok && !produced && !timedOut && buildInProgress) {
      throw new ControlError('build-busy', 'A build is already running');
    }
    const summary = produced
      ? summarizeProducedBuild(produced, timedOut)
      : summarizeAgentBuild(project, targetTitle, false, startMs, []);
    return { ok: ok && !timedOut, target: targetTitle, summary, timedOut };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 用本次构建产出的项目摘要合成整体摘要（与 api/buildService 的语义一致） */
function summarizeProducedBuild(entry: BuildLogProject, timedOut: boolean, truncated = buildDiagnosticsBudget.truncated): BuildLogSummary {
  const errorCount = entry.diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = entry.diagnostics.filter((d) => d.severity === 'warning').length;
  return {
    success: entry.success && !timedOut,
    durationMs: entry.durationMs,
    startTime: entry.startTime,
    projects: [entry],
    errorCount,
    warningCount,
    truncated,
  };
}

/**
 * 最近一次构建摘要（`codeblocks_build_status` 用）。
 * Build Log 视图只渲染 currentBuildProjects；makefile 模式的摘要在 lastBuildExtraProjects 里，
 * 这里合并成一份对外的「最近构建」视图（同一项目不会重复）。
 */
function lastBuildSummary(): BuildLogSummary | undefined {
  const base = buildLogTreeProvider?.getSummary();
  const extras = lastBuildExtraProjects;
  if (!extras.length) return base;
  const projects = [...(base?.projects ?? []), ...extras];
  const errorCount = projects.reduce((n, p) => n + p.diagnostics.filter((d) => d.severity === 'error').length, 0);
  const warningCount = projects.reduce((n, p) => n + p.diagnostics.filter((d) => d.severity === 'warning').length, 0);
  return {
    success: base?.success ?? extras.every((p) => p.success),
    durationMs: base?.durationMs ?? Math.max(...extras.map((p) => p.durationMs)),
    startTime: base?.startTime ?? extras[0]?.startTime,
    projects,
    errorCount,
    warningCount,
    truncated: base?.truncated ?? false,
  };
}

/** 扩展侧调试桥：通过 vscode.debug + DAP customRequest 控制会话 */
function createAgentDebugBridge(): NonNullable<AgentToolContext['debug']> {
  const sessionOrFail = (): vscode.DebugSession => {
    const s = vscode.debug.activeDebugSession;
    if (!s) throw new ControlError('not-running', 'No active debug session');
    return s;
  };
  const firstThreadId = async (s: vscode.DebugSession): Promise<number> => {
    const res = await s.customRequest('threads') as { threads?: Array<{ id: number }> };
    const id = res?.threads?.[0]?.id;
    if (id === undefined) throw new ControlError('not-running', 'The debug session has no threads');
    return id;
  };
  const topFrame = async (s: vscode.DebugSession): Promise<{ threadId: number; frameId?: number }> => {
    const threadId = await firstThreadId(s);
    const res = await s.customRequest('stackTrace', { threadId, startFrame: 0, levels: 1 }) as { stackFrames?: Array<{ id: number }> };
    return { threadId, frameId: res?.stackFrames?.[0]?.id };
  };
  /** 替换该文件的断点（DAP 的 breakpoints 是编辑器级全局状态，start 之前也可预置） */
  const applySourceBreakpoints = (file: string, lines: number[]): { file: string; lines: number[] } => {
    const uri = vscode.Uri.file(file);
    const existing = vscode.debug.breakpoints.filter((bp) =>
      bp instanceof vscode.SourceBreakpoint && normPath(bp.location.uri.fsPath) === normPath(uri.fsPath));
    if (existing.length) vscode.debug.removeBreakpoints(existing);
    const added = lines
      .filter((l) => Number.isInteger(l) && l > 0)
      .map((l) => new vscode.SourceBreakpoint(new vscode.Location(uri, new vscode.Position(l - 1, 0))));
    if (added.length) vscode.debug.addBreakpoints(added);
    return { file: uri.fsPath, lines };
  };

  return {
    async start({ cbp, target, args, stopOnEntry, file, lines }) {
      const filename = cbp ? path.resolve(cbp) : activeProject?.filename;
      if (!filename) throw new ControlError('invalid-input', 'No project selected for debugging');
      if (!openProjects.some((p) => normPath(p.filename) === normPath(filename))) await openProject(filename);
      const project = openProjects.find((p) => normPath(p.filename) === normPath(filename));
      if (project) setActiveProject(project, { persist: true });
      const derived = await deriveDebugLaunchConfig(target);
      if ('error' in derived) throw new ControlError('invalid-input', derived.error);
      const config = { ...derived.config } as vscode.DebugConfiguration;
      if (args !== undefined) config.args = splitCommandLine(args);
      if (stopOnEntry === true) config.stopOnEntry = true;
      // run 动作把断点随 start 一起传入：DAP 必须在 startDebugging 之前预置
      if (file && lines && lines.length) applySourceBreakpoints(file, lines);
      const ok = await vscode.debug.startDebugging(undefined, config);
      if (!ok) throw new ControlError('unsupported', 'Failed to start the debug session');
      // 等待会话真正就绪（startDebugging 返回后 activeDebugSession 可能尚未赋值）
      for (let i = 0; i < 50 && !vscode.debug.activeDebugSession; i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      const s = vscode.debug.activeDebugSession;
      return { ok: true, session: s ? { id: s.id, name: s.name, type: s.type } : null };
    },
    async stop() {
      const s = sessionOrFail();
      await vscode.debug.stopDebugging(s);
      return { ok: true };
    },
    async setBreakpoints({ file, lines }) {
      if (!file) throw new ControlError('invalid-input', 'An absolute source file path is required');
      return { ok: true, ...applySourceBreakpoints(file, lines) };
    },
    async state() {
      const s = vscode.debug.activeDebugSession;
      return s ? { active: true, id: s.id, name: s.name, type: s.type } : { active: false };
    },
    async stack() {
      const s = sessionOrFail();
      const threadId = await firstThreadId(s);
      const res = await s.customRequest('stackTrace', { threadId, startFrame: 0, levels: 30 }) as {
        stackFrames?: Array<{ id: number; name: string; line: number; column: number; source?: { path?: string; name?: string } }>;
      };
      return {
        threadId,
        frames: (res?.stackFrames ?? []).map((f) => ({
          id: f.id, name: f.name, file: f.source?.path ?? f.source?.name ?? '', line: f.line, column: f.column,
        })),
      };
    },
    async variables(req) {
      const s = sessionOrFail();
      const resolvedFrame = req?.frameId ?? (await topFrame(s)).frameId;
      if (resolvedFrame === undefined) return { scopes: [] };
      const scopesRes = await s.customRequest('scopes', { frameId: resolvedFrame }) as { scopes?: Array<{ name: string; variablesReference: number; expensive: boolean }> };
      const scopes = [];
      for (const scope of scopesRes?.scopes ?? []) {
        if (!scope.variablesReference || scope.expensive) {
          scopes.push({ name: scope.name, variables: [] });
          continue;
        }
        const varsRes = await s.customRequest('variables', { variablesReference: scope.variablesReference }) as {
          variables?: Array<{ name: string; value: string; type?: string; variablesReference?: number }>;
        };
        scopes.push({
          name: scope.name,
          variables: (varsRes?.variables ?? []).map((v) => ({ name: v.name, value: v.value, type: v.type, children: v.variablesReference ?? 0 })),
        });
      }
      return { frameId: resolvedFrame, scopes };
    },
    async evaluate({ expression, frameId }) {
      const s = sessionOrFail();
      const resolvedFrame = frameId ?? (await topFrame(s)).frameId;
      const res = await s.customRequest('evaluate', { expression, frameId: resolvedFrame, context: 'watch' }) as { result?: string; type?: string };
      return { expression, result: res?.result ?? '', type: res?.type };
    },
    async continue() {
      const s = sessionOrFail();
      const threadId = await firstThreadId(s);
      await s.customRequest('continue', { threadId });
      return { ok: true, threadId };
    },
    async step({ kind }) {
      const s = sessionOrFail();
      const threadId = await firstThreadId(s);
      const command = kind === 'stepIn' ? 'stepIn' : kind === 'stepOut' ? 'stepOut' : 'next';
      await s.customRequest(command, { threadId });
      return { ok: true, threadId, command };
    },
  };
}

/** 构造扩展侧的 ToolContext（与 CLI/MCP 共用同一份 handler） */
function createAgentToolContext(): AgentToolContext {
  const settings = {
    get<T>(key: string, defaultValue: T): T {
      return vscode.workspace.getConfiguration('codeblocks').get<T>(key, defaultValue);
    },
  };
  const compiler: CompilerProvider = {
    resourcesDir: compilerResourcesDir,
    getCompiler: (id?: string) => getCompiler(id),
    resolveTargetCompiler: (id: string) => resolveTargetCompiler(id),
    isRegisteredCompiler: (id: string) => !!findRegisteredCompilerId(id, compilerRegistryDeps()),
  };
  return {
    settings,
    compiler,
    output: outputChannel,
    loadProject: async (cbp: string) => {
      const abs = path.resolve(cbp);
      const open = openProjects.find((p) => normPath(p.filename) === normPath(abs));
      return open ?? new ProjectParser().parse(abs);
    },
    saveProject: async (project, saveOpts) => {
      if (!saveOpts.force && projectChangeTracker.hasChanged(project.filename)) {
        throw new ControlError('external-modified', `The project file was modified outside the editor: ${project.filename}`, {
          hint: 'Pass force: true to overwrite, or reload the project in VS Code first.',
        });
      }
      const open = openProjects.find((p) => normPath(p.filename) === normPath(project.filename));
      if (open) {
        // 写回内存模型 → 序列化 → 重新解析并刷新树/状态栏（不触发「外部修改」弹窗）
        Object.assign(open, project);
        await persistProjectAndReload(open);
      } else {
        writeCbpAndRemember(project.filename, serializeProject(project));
      }
    },
    reloadProject: async (cbp: string) => {
      await reloadProjectFromDisk(cbp, { notify: false });
    },
    isExternallyModified: (file: string) => projectChangeTracker.hasChanged(file),
    listOpenProjects: () => openProjects.map((p) => ({
      filename: p.filename,
      title: p.title,
      active: !!activeProject && normPath(activeProject.filename) === normPath(p.filename),
    })),
    setActiveProject: async (cbp: string) => {
      const p = openProjects.find((x) => normPath(x.filename) === normPath(cbp));
      if (p) setActiveProject(p, { persist: true });
    },
    openProject: async (cbp: string) => {
      if (!openProjects.some((x) => normPath(x.filename) === normPath(cbp))) await openProject(cbp);
    },
    closeProject: async (cbp: string) => {
      removeProject(cbp);
    },
    build: agentBuild,
    lastBuild: () => lastBuildSummary(),
    isBuildInProgress: () => buildInProgress,
    get cancelBuild() {
      return currentBuildCancel;
    },
    // compile_commands 导出补齐编译器系统头（与 UI 的「生成 compile_commands」同源）
    systemIncludes: (_project, compiler) => {
      const cPath = resolveCompilerProgram(compiler.programs.C, compiler.masterPath);
      const cppPath = resolveCompilerProgram(compiler.programs.CPP, compiler.masterPath);
      return cPath || cppPath ? queryCompilerSystemIncludes(cPath, cppPath) : [];
    },
    debug: createAgentDebugBridge(),
  };
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const activateStartedAt = Date.now();
  extContext = context;
  // 搜索视图尽早注册：package.json 已声明 type:"webview"，但侧边栏布局恢复可能早于 activate 完成；
  // provider 越早就绪，视图越早进入正常解析，避免长时间停留在空视图/加载态。
  projectSearch = registerProjectSearch(context, {
    getProjects: () => openProjects,
    getActiveProject: () => activeProject,
    filesUnder: (node: any) => (projectTreeProvider ? projectTreeProvider.filesUnder(node) : []),
    revealFile: async (project, file) => {
      if (!projectTreeProvider || !projectTreeView) return;
      const node = projectTreeProvider.findFileNode(project, file);
      try {
        await projectTreeView.reveal(node as any, { select: true, focus: true, expand: true });
      } catch {
        /* 视图被隐藏/树不可用：忽略定位 */
      }
    },
    openLocation: async (file, line, column, length) => {
      try {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        const lastLine = Math.max(0, (doc.lineCount || 1) - 1);
        const lineIdx = Math.max(0, Math.min(Math.floor(Number(line)) || 0, lastLine));
        const lineText = doc.lineAt(lineIdx);
        const lineEnd = Math.max(0, lineText.range.end.character);
        const startCol = Math.max(0, Math.min(Math.floor(Number(column)) || 0, lineEnd));
        const endCol = Math.max(startCol, Math.min(startCol + Math.max(0, Math.floor(Number(length)) || 0), lineEnd));
        const range = new vscode.Range(
          new vscode.Position(lineIdx, startCol),
          new vscode.Position(lineIdx, endCol),
        );
        const editor = await vscode.window.showTextDocument(doc, { preview: false, selection: range });
        editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
        return true;
      } catch {
        return false;
      }
    },
    output: { appendLine: (line) => (outputChannel as CbOutput | undefined)?.appendLine(line) },
  });
  // Run 终端方案 B1：workspaceState 持久化「本扩展用过的终端名」注册表（WeakSet 重载即失效，注册表保证跨重载单一标签）
  setRunTerminalRegistry(createWorkspaceRunTerminalRegistry(context.workspaceState));
  loadSelectedTargets();
  // G1：输出时间戳即时生效——启动读取一次 + 配置监听刷新（供输出通道逐行读取，
  // 避免每行输出都调用 getConfiguration；与 buildLogPrefs 的「缓存 + 失效」同款模式）
  let buildOutputTimestamp = vscode.workspace.getConfiguration('codeblocks').get<boolean>('build.outputTimestamp', false);
  outputChannel = createCbOutput(
    'Code::Blocks',
    // 输出清理核查 B：persistLog 默认 false = 普通输出通道（重载即空、可彻底 clear；每行可带时间戳（格式 2026-09-29 15:11:20.222，设置 build.outputTimestamp 控制，默认关），warn/error 带 ⚠️/❌ 标记）；
    // true = 日志通道（写盘保留历史，便于跨会话取证）。修改后需重载窗口生效。
    vscode.workspace.getConfiguration('codeblocks').get<boolean>('build.persistLog', false),
    {
      plainCb: () => buildLogPrefs().plain,
      timestamp: () => buildOutputTimestamp,
    },
  );
  // clangd 扩展 0.6.0 的 inactiveRegions 装饰在客户端重启后不会自动重建：
  // 本扩展在 clangd 客户端 Running/重启过渡时修复其 Feature 状态，保证宏关闭区域持续变暗。
  inactiveRegionsWatcher = new ClangdInactiveRegionsWatcher({
    getClient: () => getClangdLanguageClient(),
    log: (event) => {
      if (event === 'missing') {
        outputChannel.warn(logT('[Code::Blocks] clangd inactive region support was not found; the installed clangd extension may be incompatible'));
      } else {
        outputChannel.info(logT('[Code::Blocks] clangd inactive regions decorations initialized'));
      }
    },
  });
  context.subscriptions.push(inactiveRegionsWatcher);
  // 升级后一次性迁移设置（parallelJobs 显式 0 → 8；清理已移除的 clangd.queryDriver）
  await migrateSettingsOnce(context);
  // DAP 跟踪（codeblocks.debug.trace）：写入本输出通道
  setDebugTraceSink((line) => outputChannel.appendLine(line));
  const applyDebugTrace = () => setDebugTraceEnabled(
    vscode.workspace.getConfiguration('codeblocks').get<boolean>('debug.trace', false),
  );
  applyDebugTrace();
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('codeblocks.debug.trace')) applyDebugTrace();
  }));
  // P7：clangd.path 变化 → 清除检测缓存（下次生成时重新探测）
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('clangd.path')) clearClangdDetectionCache();
  }));
  // clangd 扩展安装/启用/禁用/卸载：clangd 是否可用、是否接管 Problems 诊断都会变化 ⇒ 重新探测并按需重建。
  // 扩展内「Download language server」不会写 clangd.path，只能靠这里及时生效。
  clangdExtensionPresent = !!vscode.extensions.getExtension(CLANGD_EXTENSION_ID);
  // 未知客户端是否已稳定：由首次重启观测/重启完成时再置时间戳，避免把“刚启动”当成“已稳定”
  clangdClientSettledAt = 0;
  context.subscriptions.push(vscode.extensions.onDidChange(() => {
    const now = !!vscode.extensions.getExtension(CLANGD_EXTENSION_ID);
    if (now === clangdExtensionPresent) return;
    clangdExtensionPresent = now;
    clangdClientSettledAt = 0;
    reconcileClangdFileWatchers();
    clearClangdDetectionCache();
    outputChannel.info(now
      ? logT('[Code::Blocks] clangd extension installed/enabled; re-detecting and regenerating the compile database')
      : logT('[Code::Blocks] clangd extension uninstalled/disabled; re-detecting and regenerating the compile database'));
    if (openProjects.length) void generateClangdForWorkspace();
  }));
  // clangd 用户配置（config.yaml 片段）由 codeblocks.clangd.* 设置驱动：变更后自动重新生成一次
  // （去抖合并；clangd 自己会重载 config.yaml），免去「改完设置还得重开工程/手动跑一次生成」的困惑。
  // 未打开工程时无从确定作用域 ⇒ 跳过，下次打开工程按新设置生成。
  // 只影响展示/提示的键（buildLogDiagnostics / restartOnActiveProjectSwitch）不改变产物
  // ⇒ 不触发整库重建（大工程重新收集编译命令代价高）；clangd 已关闭时也不生成（关闭已有 G4 提示）。
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!e.affectsConfiguration('codeblocks.clangd')) return;
    if (!vscode.workspace.getConfiguration('codeblocks').get<boolean>('clangd.enabled', true)) {
      // 关闭 clangd 集成时不会走生成路径；这里主动清空宏导航，交回兜底 IntelliSense。
      macroNavigationIndex.clear();
      lastClangdSnapshot = undefined;
      return;
    }
    if (!openProjects.length) return;
    if (!CLANGD_GENERATED_KEYS.some((k) => e.affectsConfiguration(k))) return;
    outputChannel.info(logT('[Code::Blocks] codeblocks.clangd settings changed; regenerating the clangd user config from the new settings'));
    void generateClangdForWorkspace();
  }));
  // 外部改动刷新 / 配置变化重启的开关变化：动态创建或销毁对应 watcher（未启用时不留常驻递归 watcher）
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!e.affectsConfiguration('codeblocks.clangd.enabled')
      && !e.affectsConfiguration('codeblocks.clangd.refreshOnExternalChange')
      && !e.affectsConfiguration('codeblocks.clangd.restartOnConfigChange')
      && !e.affectsConfiguration('codeblocks.clangd.headerMacroContext')) {
      return;
    }
    reconcileClangdFileWatchers();
  }));
  // G1：编译器相关设置变化（compilerId / masterPath / compilerPrograms）——编译数据库里的编译命令、
  // --target / -isystem 全部按当前编译器推导，换编译器必须重新生成，否则 clangd 仍按旧编译器分析。
  // 状态栏 Compiler: 同步刷新（原先只在工程事件/探测命令里更新，改设置后不刷新）。
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (
      !e.affectsConfiguration('codeblocks.compilerId')
      && !e.affectsConfiguration('codeblocks.masterPath')
      && !e.affectsConfiguration('codeblocks.compilerPrograms')
    ) {
      return;
    }
    updateCompilerStatusBar();
    // 未打开工程 ⇒ 无从确定作用域，跳过（下次打开工程按新设置生成）
    if (!openProjects.length) return;
    outputChannel.info(logT('[Code::Blocks] Compiler settings changed; regenerating the clangd compile database for the new compiler'));
    // DB 实际变化时重启 clangd（编译器变化不提供关闭项：不重启等于设置没生效）
    restartClangdReason = 'compiler';
    void generateClangdForWorkspace();
  }));
  // G3：build.persistLog 决定输出通道类型（激活期创建）⇒ 变更后提示重载窗口
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('codeblocks.build.persistLog')) void promptReloadForPersistLog();
  }));
  // L1：ui.language 决定运行时文案语言 ⇒ 变更后立即重新解析 + 刷新状态栏与已打开面板
  // （静态贡献项——命令标题 / 设置界面——只能跟随 VS Code 显示语言，需重载窗口，见 docs/dev/i18n.md）
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!e.affectsConfiguration(i18n.LANGUAGE_SETTING_FULL)) return;
    i18n.refreshUiLanguage();
    refreshStatusBars();
    refreshOpenPanelsForLanguage();
  }));
  // G4：clangd.enabled 关闭后既有片段仍在生效 ⇒ 提示（不自动清理：片段是用户级配置，且当前工程的
  // 片段会被「清理失效片段」命令视为有效而保留）
  clangdEnabledLast = vscode.workspace.getConfiguration('codeblocks').get<boolean>('clangd.enabled', true);
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!e.affectsConfiguration('codeblocks.clangd.enabled')) return;
    const now = vscode.workspace.getConfiguration('codeblocks').get<boolean>('clangd.enabled', true);
    const was = clangdEnabledLast;
    clangdEnabledLast = now;
    if (was && !now) void promptClangdDisabledLeftover();
  }));
  // 日志/行为偏好缓存失效：plainCbLog / log.english / strictQuoting / quietSuccess 即时生效（免重载窗口）
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (
      e.affectsConfiguration('codeblocks.build.plainCbLog')
      || e.affectsConfiguration('codeblocks.log.english')
      || e.affectsConfiguration('codeblocks.build.strictQuoting')
      || e.affectsConfiguration('codeblocks.ui.quietSuccess')
    ) {
      resetBuildLogPrefsCache();
    }
    // G1：输出时间戳即时生效（刷新缓存值；普通通道逐行读取该变量，避免逐行 getConfiguration）
    if (e.affectsConfiguration('codeblocks.build.outputTimestamp')) {
      buildOutputTimestamp = vscode.workspace.getConfiguration('codeblocks').get<boolean>('build.outputTimestamp', false);
    }
  }));
  // R4：编译缓存设置变化 → 清除解析缓存/检测缓存、重置提示标记并重新检测（免重载窗口）
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (
      e.affectsConfiguration('codeblocks.build.compilerCache')
      || e.affectsConfiguration('codeblocks.build.compilerCachePath')
    ) {
      clearCompilerCacheResolveCache();
      ccDetectionCache = undefined;
      void resetCompilerCachePromptFlags().then(() => checkCompilerCachePrompt());
    }
  }));
  // 汇编注释模式（默认 `//`；设置开启后动态注册 GAS 原生 `#`；修改即时生效）
  applyAsmCommentMode();
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('codeblocks.editor.asmHashComment')) applyAsmCommentMode();
  }));
  context.subscriptions.push({ dispose: () => asmCommentOverride?.dispose() });
  diagnosticCollection = vscode.languages.createDiagnosticCollection('codeblocks');

  // 安装/激活时自动写入 .ld/.xm 的 token 颜色规则（幂等，仅命中 source.ld/source.xm）
  void applyTokenColorCustomizations();

  // 初始化编译器选项加载器（resources/compilers 目录）
  const resourcesDir = path.join(context.extensionPath, 'resources', 'compilers');
  compilerLoader = new CompilerOptionsLoader(resourcesDir);
  compilerResourcesDir = resourcesDir;

  // 读取 CodeBlocks 用户自定义编译器配置（如交叉编译器）
  codeBlocksConfig = new CodeBlocksConfig();
  codeBlocksConfig.load();

  // 注册 DAP 调试器（内联实现，直接驱动 GDB）
  context.subscriptions.push(
    vscode.debug.registerDebugAdapterDescriptorFactory('codeblocks', {
      // 第五十一轮 E3：把 VS Code 会话 id 传给适配器（多会话时寄存器视图/调试命令跟随聚焦会话）
      createDebugAdapterDescriptor: (session) => new vscode.DebugAdapterInlineImplementation(new GdbDebugAdapter(session.id)),
    }),
  );
  // R5：F5 / launch.json 接入 —— Initial（F5 空配置按活动工程推导 + 创建 launch.json）与 Dynamic（动态配置列表）
  const debugConfigHost: DebugConfigProviderHost = {
    deriveLaunchConfig: () => deriveDebugLaunchConfig(),
    fallbackLaunchConfig: () => ({
      type: 'codeblocks',
      request: 'launch',
      name: 'Debug (Code::Blocks)',
      program: '${workspaceFolder}/bin/Debug/app',
      cwd: '${workspaceFolder}',
      args: [],
      environment: {},
    }),
    showError: (message) => { void vscode.window.showErrorMessage(message); },
    log: (message) => outputChannel.info(`[Code::Blocks] ${message}`),
    exists: (file) => fs.existsSync(file),
  };
  const debugConfigProviders = createDebugConfigurationProviders(debugConfigHost);
  context.subscriptions.push(
    vscode.debug.registerDebugConfigurationProvider('codeblocks', debugConfigProviders.initial, vscode.DebugConfigurationProviderTriggerKind.Initial),
    vscode.debug.registerDebugConfigurationProvider('codeblocks', debugConfigProviders.dynamic, vscode.DebugConfigurationProviderTriggerKind.Dynamic),
  );
  // 第五十一轮 E3：聚焦会话切换 → 刷新注册表状态（寄存器视图即时跟随）
  context.subscriptions.push(vscode.debug.onDidChangeActiveDebugSession(() => debugStateChanged.fire()));

  // 第四十九轮：寄存器视图（调试容器）+ 调试辅助命令
  const registersProvider = new RegistersTreeProvider();
  context.subscriptions.push(vscode.window.registerTreeDataProvider('codeblocks.debug.registers', registersProvider));
  context.subscriptions.push(debugStateChanged.event(() => registersProvider.refresh()));
  context.subscriptions.push(vscode.commands.registerCommand('codeblocks.debug.refreshRegisters', () => registersProvider.refresh()));
  context.subscriptions.push(vscode.commands.registerCommand('codeblocks.debug.sendGdbCommand', async () => {
    const adapter = getActiveAdapter();
    if (!adapter || !adapter.isActive()) { vscode.window.showWarningMessage(i18n.t('No active Code::Blocks debug session')); return; }
    const text = await vscode.window.showInputBox({
      prompt: i18n.t('GDB command: MI when it starts with "-" (e.g. -exec-until main); otherwise it runs as a CLI command (e.g. add-symbol-file app.elf)'),
      placeHolder: 'add-symbol-file build/app.elf',
    });
    if (!text || !text.trim()) return;
    try {
      const out = await adapter.sendUserCommand(text);
      vscode.window.setStatusBarMessage(`GDB: ${out || 'OK'}`, 4000);
    } catch (err) {
      vscode.window.showErrorMessage(i18n.t('GDB command failed: {0}', (err as Error).message));
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand('codeblocks.debug.setNextStatement', async () => {
    const adapter = getActiveAdapter();
    if (!adapter || !adapter.isActive()) { vscode.window.showWarningMessage(i18n.t('No active Code::Blocks debug session')); return; }
    const ed = vscode.window.activeTextEditor;
    if (!ed) { vscode.window.showWarningMessage(i18n.t('Place the cursor in the target source file')); return; }
    const line = ed.selection.active.line + 1;
    try {
      await adapter.setNextStatement(ed.document.uri.fsPath, line);
      vscode.window.setStatusBarMessage(i18n.t('Jumped to line {0}', line), 4000);
    } catch (err) {
      vscode.window.showErrorMessage(i18n.t('Failed to set the next statement: {0}', (err as Error).message));
    }
  }));
  // 第五轮批次二 D1：Detach（对齐 CB Debug → Detach，debuggergdb.cpp:2486-2491；
  // 附加为 CB 语义，launch 为保护性扩展；分离后被调试进程继续运行、会话结束）
  context.subscriptions.push(vscode.commands.registerCommand('codeblocks.debug.detach', async () => {
    const adapter = getActiveAdapter();
    if (!adapter || !adapter.isActive()) { vscode.window.showWarningMessage(i18n.t('No active Code::Blocks debug session')); return; }
    if (adapter.isDetached()) return;
    if (!adapter.isStopped()) {
      vscode.window.showWarningMessage(i18n.t('Pause the program first (as in Code::Blocks, Detach is only available while paused)'));
      return;
    }
    try {
      await adapter.detach();
      vscode.window.setStatusBarMessage(i18n.t('Detached from the process; the debugged process keeps running'), 5000);
      outputChannel.info(logT('[Code::Blocks] Detached from the debugged process (the process keeps running)'));
    } catch (err) {
      vscode.window.showErrorMessage(i18n.t('Detach failed: {0}', (err as Error).message));
    }
  }));

  // 第五轮批次二 D2：Add symbol file（对齐 CB Debug → Add symbol file（其实现被注释）；
  // 可用版：已加载库列表自动带地址 + 地址必填校验，实测 GDB 8.1 无地址必失败）
  context.subscriptions.push(vscode.commands.registerCommand('codeblocks.debug.addSymbolFile', async () => {
    const adapter = getActiveAdapter();
    if (!adapter || !adapter.isActive()) { vscode.window.showWarningMessage(i18n.t('No active Code::Blocks debug session')); return; }
    if (!adapter.isStopped()) {
      vscode.window.showWarningMessage(i18n.t('Pause the program first (as in Code::Blocks, Add symbol file is only available while paused)'));
      return;
    }
    const libs = adapter.loadedLibraries();
    const CHOOSE_FILE = i18n.t('Select a file…');
    const pick = await vscode.window.showQuickPick(
      [
        { label: CHOOSE_FILE, description: i18n.t('Select a .exe / .dll / .o / .elf from disk') },
        ...libs.map((l) => ({
          label: l.name,
          description: l.from ? i18n.t('Loaded library · .text @ {0}', l.from) : i18n.t('Loaded library (address unknown — fill it in manually)'),
          lib: l,
        })),
      ],
      { placeHolder: i18n.t('Symbol source: a loaded library (address filled in automatically) or a file on disk'), matchOnDescription: true },
    );
    if (!pick) return;

    let file: string;
    let defaultAddr = '';
    const lib = (pick as any).lib as { name: string; from?: string } | undefined;
    if (lib) {
      file = lib.name;
      defaultAddr = lib.from ?? '';
    } else {
      const uris = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectMany: false,
        canSelectFolders: false,
        openLabel: i18n.t('Load Symbols'),
        filters: { [i18n.t('Executables and libraries')]: ['exe', 'dll', 'so', 'elf', 'o'], [i18n.t('All files')]: ['*'] },
      });
      if (!uris || uris.length === 0) return;
      file = uris[0].fsPath;
    }

    const input = await vscode.window.showInputBox({
      prompt: i18n.t('.text load address of the symbol file (required by GDB; {0})', path.basename(file)),
      value: defaultAddr,
      placeHolder: '0x10000000',
      validateInput: (v) => {
        const t = v.trim();
        if (!t) return i18n.t('The address cannot be empty (GDB requires the .text load address for add-symbol-file)');
        if (!/^0x[0-9a-f]+$/i.test(t) && !/^\d+$/.test(t)) return i18n.t('Address format: 0x… or decimal');
        return undefined;
      },
    });
    if (input === undefined) return;
    try {
      await adapter.addSymbolFile(file, input.trim());
      vscode.window.setStatusBarMessage(i18n.t('Symbols loaded: {0}', path.basename(file)), 5000);
      outputChannel.info(logT('[Code::Blocks] Additional symbols loaded: {0} @ {1}', file, input.trim()));
    } catch (err) {
      vscode.window.showErrorMessage(i18n.t('Failed to load symbols: {0}', (err as Error).message));
    }
  }));

  context.subscriptions.push(vscode.commands.registerCommand('codeblocks.debug.attachToProcess', async () => {
    const procs = await listProcesses();
    if (!procs.length) { vscode.window.showWarningMessage(i18n.t('Could not retrieve the process list')); return; }
    const pick = await vscode.window.showQuickPick(
      procs.map((p): vscode.QuickPickItem & { pid: number } => ({ label: p.name, description: `PID ${p.pid}`, pid: p.pid })),
      { placeHolder: i18n.t('Select the process to attach to'), matchOnDescription: true },
    );
    if (!pick) return;
    const attachSearchDirs = activeProject
      ? debugSearchDirs(activeProject, cbBuiltinVars(activeProject.basePath, '', '', '', activeProject.title, activeProject.filename, ''))
      : [];
    await vscode.debug.startDebugging(undefined, {
      type: 'codeblocks',
      request: 'attach',
      name: i18n.t('Attach: {0} ({1})', pick.label, pick.pid),
      pid: pick.pid,
      searchDirs: attachSearchDirs,
    });
  }));

/** 列举本机进程（附加调试用；Windows tasklist / POSIX ps） */
  function listProcesses(): Promise<ProcessInfo[]> {
    return new Promise((resolve) => {
      if (process.platform === 'win32') {
        execFile('tasklist', ['/FO', 'CSV', '/NH'], { maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
          resolve(err ? [] : parseTasklist(stdout).sort((a, b) => a.name.localeCompare(b.name)));
        });
      } else {
        execFile('ps', ['-eo', 'pid,comm'], { maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
          resolve(err ? [] : parsePsList(stdout).sort((a, b) => a.name.localeCompare(b.name)));
        });
      }
    });
  }

  // 注册项目树视图（支持多项目 + 拖拽排序）
  projectTreeProvider = new ProjectTreeProvider();
  projectTreeProvider.setResourcesDir(path.join(context.extensionPath, 'resources'));
  projectTreeProvider.setCategorize(vscode.workspace.getConfiguration('codeblocks').get<boolean>('projectTree.categorize', true));
  projectTreeView = vscode.window.createTreeView('codeblocks.projectTree', {
    treeDataProvider: projectTreeProvider,
    showCollapseAll: true,
    dragAndDropController: projectTreeProvider.dragAndDropController,
  });
  projectTreeProvider.dragAndDropController.onReorder = (src, target) => {
    reorderProjects(src, target);
  };
  // P4：文件拖入虚拟文件夹 / 物理目录 / 工程根（仅改模型 virtualFolder，磁盘文件不动）
  projectTreeProvider.dragAndDropController.onAssignVirtualFolder = async (files, folder) => {
    const project = files[0]?.project;
    if (!project) return;
    let changed = 0;
    for (const { file } of files) {
      if (file.virtualFolder !== folder) {
        assignFileToVirtualFolder(file, folder);
        changed++;
      }
    }
    if (!changed) return;
    outputChannel.info(
      logT('[Code::Blocks] {0} file(s) moved into the virtual folder: {1}', changed, folder || logT('(project root)')),
    );
    await persistProjectAndReload(project);
  };
  context.subscriptions.push(projectTreeView);

  // 配置变更：工程树文件分组开关
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('codeblocks.projectTree.categorize')) {
        projectTreeProvider?.setCategorize(
          vscode.workspace.getConfiguration('codeblocks').get<boolean>('projectTree.categorize', true),
        );
      }
    }),
  );

  // Project 标题栏按钮（设置 codeblocks.ui.projectToolbar；未选中的自动进入 ⋯ 溢出菜单）
  applyProjectToolbarContext();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('codeblocks.ui.projectToolbar')) {
        applyProjectToolbarContext();
      }
    }),
  );

  // 点击工程树任意节点（项目/文件夹/文件）时，切换活动工程为该节点所属工程；
  // 共享文件点哪个工程子树就切哪个（每个节点自带所属 project）
  projectTreeView.onDidChangeSelection((e) => {
    const node = e.selection[0];
    if (node?.project) {
      setActiveProject(node.project, { persist: true });
    }
  });

  // 注册构建日志树视图（结构化构建摘要）
  buildLogTreeProvider = new BuildLogTreeProvider();
  buildLogTreeProvider.setResourcesDir(path.join(context.extensionPath, 'resources'));
  const buildLogTreeView = vscode.window.createTreeView('codeblocks.buildLog', {
    treeDataProvider: buildLogTreeProvider,
  });
  context.subscriptions.push(buildLogTreeView);

  // 注册符号浏览视图（对应 Code::Blocks Symbols 面板）
  symbolTreeProvider = new SymbolTreeProvider();
  symbolTreeProvider.setIndex(fallbackIndex);
  const symbolsTreeView = vscode.window.createTreeView('codeblocks.symbols', {
    treeDataProvider: symbolTreeProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(symbolsTreeView);
  // P2：符号视图可见性跟踪——索引改为懒构建后，视图可见（打开/恢复）时按需触发一次异步构建
  symbolsViewVisible = symbolsTreeView.visible;
  context.subscriptions.push(
    symbolsTreeView.onDidChangeVisibility((e) => {
      symbolsViewVisible = e.visible;
      if (e.visible) void requestFallbackIndexBuild();
    }),
  );

  // 注册工程分析视图（概览 / 文件类型分布 / TODO 统计 / 构建目标 / 最近构建）
  analysisTreeProvider = new AnalysisTreeProvider(context.extensionUri, () => computeAnalysisData());
  const analysisTreeView = vscode.window.createTreeView('codeblocks.analysis', {
    treeDataProvider: analysisTreeProvider,
  });
  context.subscriptions.push(analysisTreeView);
  // 视图重新可见时刷新一次（懒计算，避免常驻开销）
  context.subscriptions.push(
    analysisTreeView.onDidChangeVisibility((e) => {
      if (e.visible) analysisTreeProvider?.refresh();
    }),
  );
  // 手动刷新（视图标题栏 $(refresh)）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.analysis.refresh', () => {
      analysisTreeProvider?.refresh();
    }),
  );
  // 工程分析：点击属性 → 在 .cbp 中定位对应配置
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.analysis.locate', async (arg?: { filename?: string; locate?: string[] }) => {
      if (!arg?.filename || !Array.isArray(arg.locate)) return;
      await locateInCbp(arg.filename, arg.locate);
    }),
  );
  // 工程分析：右键 → 复制对应 .cbp 片段
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.analysis.copyXml', async (node?: any) => {
      const xml: string | undefined = node?.xml;
      if (!xml) return;
      await vscode.env.clipboard.writeText(xml);
      vscode.window.showInformationMessage(i18n.t('.cbp snippet copied'));
    }),
  );

  // 状态栏菜单（Code::Blocks 菜单栏移植到状态栏最左侧；两级 QuickPick）
  context.subscriptions.push(registerStatusBarMenu(context, getMenuDynamicData));

  // 视图布局：升级/首次安装后一次性应用默认排布（Build Log → 底部 Panel；侧栏 Menu→Project→Symbols）。
  // 应用后由 VS Code 原生持久化用户调整（拖动/分割/大小），本扩展不再干预。
  const UI_LAYOUT_VERSION_KEY = 'codeblocks.uiLayoutVersion';
  const UI_LAYOUT_VERSION = '3';
  const applyDefaultViewLayout = async (restoreEditorFocus: boolean): Promise<boolean> => {
    try {
      const cmds = await vscode.commands.getCommands(true);
      if (!cmds.includes('vscode.moveViews')) {
        outputChannel.appendLine(logT('[View layout] vscode.moveViews is unavailable (VS Code ≥ 1.85 required); the default layout was not applied'));
        return false;
      }
      const sidebarId = 'workbench.view.extension.codeblocks';
      const panelId = 'workbench.view.extension.codeblocks-buildPanel';
      // 顺序即最终排列：每次 move 追加到目标容器末尾
      await vscode.commands.executeCommand('vscode.moveViews', { viewIds: ['codeblocks.buildLog'], destinationId: panelId });
      await vscode.commands.executeCommand('vscode.moveViews', { viewIds: ['codeblocks.projectTree'], destinationId: sidebarId });
      try {
        // 搜索视图可能被用户隐藏：失败不得让既有布局重置整体失败
        await vscode.commands.executeCommand('vscode.moveViews', { viewIds: ['codeblocks.search'], destinationId: sidebarId });
      } catch {
        /* 忽略 */
      }
      await vscode.commands.executeCommand('vscode.moveViews', { viewIds: ['codeblocks.symbols'], destinationId: sidebarId });
      if (restoreEditorFocus) {
        // 激活路径：把键盘焦点还给编辑器，避免开机弹出侧栏
        setTimeout(() => {
          void vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        }, 300);
      }
      outputChannel.appendLine(logT('[View layout] Default layout applied (Build Log → bottom panel; sidebar Project→Search→Symbols)'));
      return true;
    } catch (e) {
      outputChannel.appendLine(logT('[View layout] Failed to apply (will retry this session): {0}', e instanceof Error ? e.message : String(e)));
      return false;
    }
  };

  // 升级后一次性应用默认布局；失败不写标记并重试（最多 3 次），成功后不再覆盖用户手动调整
  let layoutApplyAttempts = 0;
  const tryApplyDefaultLayout = (): void => {
    void (async () => {
      if (context.globalState.get<string>(UI_LAYOUT_VERSION_KEY) === UI_LAYOUT_VERSION) {
        return;
      }
      layoutApplyAttempts++;
      if (await applyDefaultViewLayout(true)) {
        await context.globalState.update(UI_LAYOUT_VERSION_KEY, UI_LAYOUT_VERSION);
      } else if (layoutApplyAttempts < 3) {
        setTimeout(tryApplyDefaultLayout, 5000);
      }
    })();
  };
  setTimeout(tryApplyDefaultLayout, 1500);

  // 手动重置视图布局（恢复默认：Build Log 底部 Panel，侧栏 Menu→Project→Symbols）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.resetViewLayout', async () => {
      const ok = await applyDefaultViewLayout(false);
      await context.globalState.update(UI_LAYOUT_VERSION_KEY, UI_LAYOUT_VERSION);
      vscode.window.showInformationMessage(
        ok
          ? i18n.t('View layout reset: Build Log is in the bottom panel and the sidebar order is Menu → Project → Search → Symbols')
          : i18n.t('Failed to reset the view layout — see the Code::Blocks output channel'),
      );
    }),
  );

  // 兜底 IntelliSense（补全 / 悬停 / 跳转定义）：仅在 clangd 不可用时生效；
  // P2：索引懒构建——首次请求时异步分片构建（clangd 用户兜底不生效，永不构建）
  context.subscriptions.push(...registerFallbackIntelliSense(fallbackIndex, () => fallbackEnabled, requestFallbackIndexBuild));

  // 聚焦 Build Log 视图（菜单项 / 构建完成后引导）——位于底部 Panel 容器
  // 返回内部命令的 Promise：构建结束后的「首个错误跳转」需要先等容器激活完成，否则两边抢焦点
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.buildLog.focus', () =>
      vscode.commands.executeCommand('workbench.view.extension.codeblocks-buildPanel')),
  );

  // 聚焦 Project 视图（菜单 View → Project）——先打开侧栏容器再聚焦，避免容器未打开时聚焦无效
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.projectTree.focus', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.codeblocks');
      projectTreeView?.reveal(undefined, { focus: true });
    }),
  );

  // 生成 compile_commands.json（供 clangd IntelliSense）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.generateCompileCommands', async () => {
      await generateClangdForWorkspace(true);
    }),
  );

  // 手动重启 clangd（排查"改了配置/换了工程但 clangd 没重新分析"）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.restartClangd', async () => {
      // 手动重启优先：取消排队中的自动重启与未到期的重试，避免同一个用户动作触发两次 clangd.restart
      clangdRestart.cancel();
      clearClangdRestartRetry();
      if (!(await waitForClangdClientReady(getClangdLanguageClient(), true))) {
        vscode.window.showWarningMessage(i18n.t('clangd is still starting. Try again in a moment.'));
        return;
      }
      const restarted = await restartClangd();
      if (!restarted) {
        vscode.window.showWarningMessage(i18n.t('The clangd extension is not installed or its restart command is unavailable'));
        return;
      }
      outputChannel.info(logT('[Code::Blocks] clangd restart requested manually'));
      vscode.window.setStatusBarMessage(i18n.t('clangd language server restarted'), 3000);
    }),
  );

  // 轻量刷新 clangd 诊断（不重启）：外部改动漏事件（被 files.watcherExclude 排除/网络盘等）时手动触发。
  // 发送一次 didSave 让 clangd 重解析所有打开文件；与「Restart clangd Language Server」相比不重建索引。
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.refreshClangdDiagnostics', () => {
      const result = sendClangdReparse();
      if (result === 'not-running') {
        vscode.window.showWarningMessage(i18n.t('clangd is not running; open a C/C++ file or run "Restart clangd Language Server" first'));
        return;
      }
      if (result === 'no-open-files') {
        vscode.window.showInformationMessage(i18n.t('Open a C/C++ file first; clangd only re-analyzes open files'));
        return;
      }
      if (result === 'failed') {
        vscode.window.showWarningMessage(i18n.t('Could not ask clangd to re-analyze the open files'));
        return;
      }
      const count = openCppDocuments().length;
      outputChannel.info(logT('[Code::Blocks] clangd re-analysis requested manually for {0} open C/C++ file(s)', count));
      vscode.window.setStatusBarMessage(i18n.t('clangd is re-analyzing {0} open C/C++ file(s)', count), 3000);
    }),
  );

  // 打开文件并定位（Build Log 诊断 / Symbols 视图共用）——参数必须是纯标量：
  // `vscode.open` 的 `{ selection: Range }` 经命令参数序列化后变成数组（Range.toJSON），主进程不再认作 IRange
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.openLocation', async (arg?: unknown) => {
      const t = (arg ?? {}) as { file?: unknown; line?: unknown; column?: unknown };
      const file = typeof t.file === 'string' ? t.file : '';
      if (!file) return false;
      const line = Number(t.line) > 0 ? Number(t.line) : 1;
      const column = Number(t.column) > 0 ? Number(t.column) : 1;
      const ok = await openFileAtLocation(file, line, column);
      if (!ok) {
        outputChannel.warn(logT('[Code::Blocks] Cannot open the file (missing or unreadable): {0}', file));
        // 可见反馈：链接期伪路径 / 构建后已删除的文件，否则用户看到的就是「点了没反应」
        vscode.window.showWarningMessage(i18n.t('Cannot open {0} — the file is missing, unreadable, or not a source file', file));
      }
      return ok;
    }),
  );

  // 清理 clangd 遗留配置（失效片段 + 孤儿缓存目录；预览 + 确认）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.cleanClangdConfig', async () => {
      await cleanClangdConfigInteractive();
    }),
  );

  // 配置 clangd 的 --query-driver（交叉编译器保真）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.clangd.applyQueryDriver', async () => {
      await applyClangdQueryDriverInteractive();
    }),
  );

  // 下一个错误（F4）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.nextError', async () => {
      if (!buildLogTreeProvider?.hasErrors()) {
        vscode.window.showInformationMessage(i18n.t('No compile errors to navigate'));
        return;
      }
      await buildLogTreeProvider.gotoNextError();
    }),
  );

  // 上一个错误（Shift+F4）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.prevError', async () => {
      if (!buildLogTreeProvider?.hasErrors()) {
        vscode.window.showInformationMessage(i18n.t('No compile errors to navigate'));
        return;
      }
      await buildLogTreeProvider.gotoPreviousError();
    }),
  );

  // Build Log「只看错误」过滤（C2）；UI 核查 N3：拆两条命令（图标不同）——
  // 未开启时工具栏显示 toggleErrorsOnly（$(filter)），已开启时显示 showAllMessages（$(filter-filled)），
  // 后者从命令面板隐藏（package.json menus.commandPalette when=false），两者共用同一开关处理器
  const toggleErrorsOnly = () => {
    const next = !(buildLogTreeProvider?.getErrorsOnly() ?? false);
    buildLogTreeProvider?.setErrorsOnly(next);
    vscode.commands.executeCommand('setContext', 'codeblocks.buildLog.errorsOnly', next);
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.buildLog.toggleErrorsOnly', toggleErrorsOnly),
    vscode.commands.registerCommand('codeblocks.buildLog.showAllMessages', toggleErrorsOnly),
  );

  // 复制诊断（C3）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.buildLog.copyMessage', (node?: any) => {
      const diag = node?.diag;
      if (diag?.message) vscode.env.clipboard.writeText(diag.message);
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.buildLog.copyDiagnostic', (node?: any) => {
      const diag = node?.diag;
      if (diag) {
        vscode.env.clipboard.writeText(
          `${diag.file ?? ''}${diag.line ? `:${diag.line}` : ''}${diag.column ? `:${diag.column}` : ''}: ${diag.severity}: ${diag.message}`,
        );
      }
    }),
  );

  // 底部状态栏：构建目标切换项
  targetStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  targetStatusBar.command = 'codeblocks.selectTarget';
  targetStatusBar.tooltip = i18n.t('Click to switch the build target');
  context.subscriptions.push(targetStatusBar);
  updateTargetStatusBar();

  // 底部状态栏：构建（Build/Rebuild/Build Workspace/Rebuild Workspace 整合为单项）
  // 空闲：点击弹构建菜单 + 悬停就地链接；构建中：spinner + 秒数，点击（或悬停链接）停止
  buildStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
  buildStatusBar.text = '$(package) Build';
  buildStatusBar.command = 'codeblocks.build.menu';
  buildStatusBar.tooltip = buildStatusHoverTooltip();
  context.subscriptions.push(buildStatusBar);

  // 构建中旋转动画 + 实时秒数（buildInProgress 时 Build 项变 spinner + 点击变停止构建）
  // P5：状态机驱动——仅状态/秒数变化才重建 text/tooltip/command（空闲零操作，不再每 tick 重建 MarkdownString）
  let buildingSince = 0;
  let spinRendered: BuildSpinRenderState | undefined = 'idle'; // 上方创建时已渲染空闲态
  const spinTimer = setInterval(() => {
      if (!buildStatusBar) return;
      if (buildInProgress && !buildingSince) buildingSince = Date.now();
      const elapsedSecs = buildInProgress && buildingSince
        ? (Date.now() - buildingSince) / 1000
        : 0;
      const next = nextBuildSpinRender(spinRendered, buildInProgress, elapsedSecs);
      if (next === undefined) return; // 无变化：跳过（空闲态零操作）
      spinRendered = next;
      if (next === 'idle') {
        buildingSince = 0;
        buildStatusBar.text = '$(package) Build';
        buildStatusBar.tooltip = buildStatusHoverTooltip();
        buildStatusBar.command = 'codeblocks.build.menu';
      } else {
        buildStatusBar.text = `$(sync~spin) Building… (${next}s)`;
        buildStatusBar.tooltip = buildStopHoverTooltip(next);
        buildStatusBar.command = 'codeblocks.build.stop';
      }
    }, 250);
  context.subscriptions.push({ dispose: () => clearInterval(spinTimer) });

  // 底部状态栏：编译器选择
  compilerStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 70);
  compilerStatusBar.command = 'codeblocks.detectCompilers';
  compilerStatusBar.tooltip = i18n.t('Click to select the compiler');
  context.subscriptions.push(compilerStatusBar);
  updateCompilerStatusBar();

  // 后台预热编译器探测缓存（延迟启动，避免影响窗口加载；令「选择编译器」弹窗即时展示）
  setTimeout(() => {
    void (async () => {
      try {
        const masterPath = vscode.workspace.getConfiguration('codeblocks').get<string>('masterPath', '');
        saveDetectCache(masterPath, await detectAllCompilersAsync(masterPath));
      } catch { /* 非关键 */ }
    })();
  }, 4000);

  // R4：后台检测编译缓存工具（延迟启动，与编译器探测并行；未启用时也仅作一次性建议提示）
  setTimeout(() => { void checkCompilerCachePrompt(); }, 4000);

  // 预热 Windows 系统 PATH 缓存（异步、非关键）：首次构建的「环境准备」不再同步付出 2×reg.exe（本机 184–209ms）
  warmWindowsSystemPath();

  // 打开最近工程（E1）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.openRecentProject', async (filename?: string) => {
      if (!filename) return;
      if (openProjects.some((p) => p.filename === filename)) {
        const p = openProjects.find((x) => x.filename === filename);
        if (p) setActiveProject(p, { persist: true });
        return;
      }
      await openProject(filename);
    }),
  );

  // 设置活动项目（点击项目树中的项目节点时触发）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.setActiveProject', (filename?: string) => {
      if (!filename) return;
      const p = openProjects.find((x) => x.filename === filename);
      if (p) {
        setActiveProject(p, { persist: true });
      }
    }),
  );

  // 选择构建目标（项目节点右键 / 状态栏）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.selectProjectTarget', async (node?: any) => {
      const filename = resolveProjectFilename(node);
      const project = filename
        ? openProjects.find((p) => p.filename === filename)
        : requireProject();
      if (!project) return;
      await promptSelectTargetForProject(project);
    }),
  );

  // 活动工程跟随当前编辑器：编辑某工程的文件时自动切换活动工程
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => syncActiveProjectToEditor()),
  );
  syncActiveProjectToEditor();

  // 向上移动项目（Menu/命令面板调用时回退到活动工程）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.moveProjectUp', (node?: any) => {
      const filename = resolveProjectFilename(node) ?? activeProject?.filename;
      if (!filename) return;
      moveProject(filename, -1);
    }),
  );

  // 向下移动项目（Menu/命令面板调用时回退到活动工程）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.moveProjectDown', (node?: any) => {
      const filename = resolveProjectFilename(node) ?? activeProject?.filename;
      if (!filename) return;
      moveProject(filename, 1);
    }),
  );

  // 移除项目
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.removeProject', async (node?: any) => {
      const filename = resolveProjectFilename(node) ?? activeProject?.filename;
      if (!filename) return;
      const project = openProjects.find((p) => p.filename === filename);
      if (!project) return;
      const confirm = await vscode.window.showWarningMessage(
        i18n.t('Remove project "{0}" from the sidebar? (files on disk are not deleted)', path.basename(path.dirname(filename))),
        { modal: true },
        i18n.t('Remove'),
      );
      if (confirm !== i18n.t('Remove')) return;
      removeProject(filename);
    }),
  );

  // 手动从磁盘重新加载工程（对应 CB ProjectManager::ReloadProject；监视器漏报时的兜底入口）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.reloadProject', async (node?: any) => {
      const filename = resolveProjectFilename(node) ?? activeProject?.filename;
      if (!filename) return;
      if (!openProjects.some((p) => normPath(p.filename) === normPath(filename))) return;
      await reloadProjectFromDisk(filename, { notify: true });
    }),
  );

  // 关闭工程（对齐 CB Project → Close project：从侧栏卸载，磁盘文件保留；与带确认的 Remove Project 并存）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.closeProject', async (node?: any) => {
      const filename = resolveProjectFilename(node) ?? activeProject?.filename;
      if (!filename) return;
      const project = openProjects.find((p) => normPath(p.filename) === normPath(filename));
      if (!project) return;
      removeProject(project.filename);
      vscode.window.showInformationMessage(i18n.t('Project closed: {0}', path.basename(project.filename)));
    }),
  );

  // 保存工程（对齐 CB Project → Save project：把内存模型写回 .cbp）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.saveProject', async (node?: any) => {
      const filename = resolveProjectFilename(node) ?? activeProject?.filename;
      if (!filename) return;
      await saveProjectToDisk(filename);
    }),
  );

  // File 菜单：Save project as… / Save·Close·Open default workspace（对齐 CB main.cpp:2988-3089）
  registerWorkspaceCommands(context, {
    getOpenProjects: () => openProjects,
    setOpenProjects: (v) => { openProjects = v; },
    getActiveProject: () => activeProject,
    setActiveProject: (p) => setActiveProject(p, { persist: true }),
    getOpenedWorkspaceFile: () => openedWorkspaceFile,
    setOpenedWorkspaceFile: (v) => {
      openedWorkspaceFile = v;
      void extContext?.workspaceState.update('codeblocks.openedWorkspace', v);
    },
    getWorkspaceDeps: () => workspaceDeps,
    setWorkspaceDeps: (v) => { workspaceDeps = v; },
    getSelectedTarget: (p) => getSelectedTarget(p),
    setSelectedTarget: (p, t) => setSelectedTarget(p, t),
    forgetSelectedTarget: (f) => { selectedTargets.delete(f); persistSelectedTargets(); },
    clearSelectedTargets: () => selectedTargets.clear(),
    persistSelectedTargets: () => persistSelectedTargets(),
    getRecentProjects: () => extContext?.globalState.get<string[]>('codeblocks.recentProjects', []) ?? [],
    setRecentProjects: (list) => { void extContext?.globalState.update('codeblocks.recentProjects', list); },
    recordRecentProject: (f) => recordRecentProject(f),
    requireProject: () => requireProject(),
    saveProjectToDisk: (f) => saveProjectToDisk(f),
    openProject: (f) => openProject(f),
    closePanels: (p) => { ProjectPropertiesPanel.closeFor(p); BuildOptionsPanel.closeFor(p); },
    refreshProjectUi: () => {
      projectTreeProvider?.setProjects(openProjects);
      projectTreeProvider?.setActiveProject(activeProject);
      analysisTreeProvider?.refresh();
      markFallbackIndexDirty();
      refreshStatusBars();
      updateCbpStatusBar();
      projectSearch?.provider.notifyContextChanged();
    },
    persistProjectOrder: () => { void persistProjectOrder(); },
    clearWorkspaceState: () => clearWorkspaceState(),
    projectChangeTracker,
    workspaceChangeTracker,
    output: {
      info: (line) => outputChannel.info(line),
      warn: (line) => outputChannel.warn(line),
      error: (line) => outputChannel.error(line),
    },
  });
  registerNewProjectCommands(context, {
    getOpenProjects: () => openProjects,
    requireProject: () => requireProject(),
    persistProjectAndReload: (p) => persistProjectAndReload(p),
    setActiveProject: (p) => setActiveProject(p, { persist: true }),
    setSelectedTarget: (p, t) => setSelectedTarget(p, t),
    writeUnitsToCbp: (cbpPath, units) => writeUnitsToCbp(cbpPath, units),
    reloadProjectFromDisk: (f) => reloadProjectFromDisk(f),
    output: { info: (line) => outputChannel.info(line) },
  });
  registerAutoVersioningCommands(context, {
    getProject: () => requireProject(),
    saveProject: (p) => {
      writeCbpAndRemember(p.filename, serializeProject(p));
      projectTreeProvider?.setProjects(openProjects);
      projectTreeProvider?.setActiveProject(activeProject);
    },
    output: (line) => outputChannel.info(line),
  });

  // 从工程移除文件（对齐 CB Project → Remove files...，磁盘文件保留）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.removeFiles', async (node?: any) => {
      const filename = resolveProjectFilename(node) ?? activeProject?.filename;
      if (!filename) return;
      const project = openProjects.find((p) => normPath(p.filename) === normPath(filename));
      if (!project) return;
      await removeFilesFromProject(project);
    }),
  );

  // 工程树全部展开 / 折叠（对齐 CB Project → Project tree 子菜单）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.projectTree.expandAll', async () => {
      projectTreeProvider?.setExpandAll(true);
      if (!projectTreeProvider || !projectTreeView) return;
      // 工程节点带稳定 id，视图会沿用其折叠状态：逐个 reveal({expand:true}) 强制展开
      for (const project of openProjects) {
        const node = projectTreeProvider.getProjectNode(project.filename);
        if (!node) continue;
        try {
          await projectTreeView.reveal(node, { expand: true, select: false, focus: false });
        } catch {
          // 节点尚未渲染 / 工程已关闭：忽略
        }
      }
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.projectTree.collapseAll', async () => {
      projectTreeProvider?.setExpandAll(false);
      await vscode.commands.executeCommand('workbench.actions.treeView.codeblocks.projectTree.collapseAll');
    }),
  );

  // 增量编译单个项目（右键）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.buildProject', async (node?: any) => {
      const filename = resolveProjectFilename(node);
      if (!filename) return;
      await buildSingleProject(filename, false);
    }),
  );

  // 全量编译单个项目（右键）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.rebuildProject', async (node?: any) => {
      const filename = resolveProjectFilename(node);
      if (!filename) return;
      await buildSingleProject(filename, true);
    }),
  );

  // 清理单个项目（项目节点行内按钮 / 右键）：语义同 clean()，作用于点击的工程
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.cleanProject', async (node?: any) => {
      const filename = resolveProjectFilename(node);
      if (!filename) return;
      const project = openProjects.find((p) => p.filename === filename);
      if (!project) return;
      // 对齐 OnClean：清理前确认
      if (!(await confirmClean(i18n.t('Clean the selected targets of "{0}"', project.title)))) return;
      // 对齐 DoBuild：清理前须先停止调试会话
      if (!(await stopDebuggerIfRunning())) return;
      await saveAllBeforeBuild();
      outputChannel.show(true);
      const targetTitle = getSelectedTarget(project) ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title;
      if (!targetTitle) {
        vscode.window.showWarningMessage(i18n.t('The project has no build targets'));
        return;
      }
      await cleanTargets(project, targetTitle);
      outputChannel.info(logT('[Code::Blocks] Clean complete'));
    }),
  );

  // 添加文件到项目（右键；Menu/命令面板调用时回退到活动工程）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.addFile', async (node?: any) => {
      const filename = resolveProjectFilename(node) ?? activeProject?.filename;
      if (!filename) {
        requireProject();
        return;
      }
      await addFilesToProject(filename);
    }),
  );

  // 递归添加文件到项目（对齐 ProjectManagerUI::OnAddFilesToProjectRecursively）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.addFilesRecursively', async (node?: any) => {
      const filename = resolveProjectFilename(node) ?? activeProject?.filename;
      if (!filename) {
        requireProject();
        return;
      }
      await addFilesRecursivelyToProject(filename);
    }),
  );

  // 查找文件（对齐 ProjectManagerUI::OnFindFile：选中节点作用域内模糊查找 + 树中定位）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.findFile', async (node?: any) => {
      await findFileCommand(node);
    }),
  );

  // 文件属性（M3：直接打开工程属性面板的「文件」页并定位该文件）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.fileProperties', (arg?: any) => {
      // 面板消息可传 { projectFilename, relativeFilename }；工程树节点仍传 { project, file }
      const filename = String(arg?.projectFilename ?? arg?.project?.filename ?? '');
      const project = arg?.project as Project | undefined
        ?? openProjects.find((p) => normPath(p.filename) === normPath(filename));
      const rel = String(arg?.relativeFilename ?? arg?.file?.relativeFilename ?? '');
      const file = arg?.file as ProjectFile | undefined
        ?? project?.files.find((f) => f.relativeFilename === rel);
      if (!project || !file) return;
      showProjectPropertiesPanel(project, context.extensionUri, 'files', file.relativeFilename);
    }),
  );

  // 重命名文件（P3：磁盘改名 + 更新 .cbp 引用，保留全部选项与归属）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.renameFile', async (node?: any) => {
      const { project, file } = resolveFileNode(node);
      if (!project || !file) return;
      await renameProjectFile(project, file);
    }),
  );

  // 虚拟文件夹管理（P4，对齐 ProjectManagerUI 三个菜单项）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.newVirtualFolder', async (node?: any) => {
      const project = (node?.project as Project | undefined) ?? activeProject;
      if (!project) {
        requireProject();
        return;
      }
      const prefix = node?.kind === 'virtualFolder' && node?.dirKey ? `${node.dirKey}/` : '';
      const input = await vscode.window.showInputBox({
        prompt: i18n.t('Virtual folder path (multi-level allowed, e.g. Headers/Sub; must not contain ";" or "\\")'),
        value: prefix,
        validateInput: (v) => validateVirtualFolderPath(v, true),
      });
      if (input === undefined) return;
      const res = addVirtualFolder(project, input);
      if (!res.ok) {
        vscode.window.showWarningMessage(i18n.t('Failed to create the virtual folder: {0}', res.reason));
        return;
      }
      outputChannel.info(logT('[Code::Blocks] Virtual folder created: {0}', input.trim()));
      await persistProjectAndReload(project);
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.renameVirtualFolder', async (node?: any) => {
      const project: Project | undefined = node?.project;
      const folder: string | undefined = node?.dirKey;
      if (!project || !folder) return;
      const input = await vscode.window.showInputBox({
        prompt: i18n.t('New virtual folder path (subfolders are preserved)'),
        value: folder,
        validateInput: (v) => validateVirtualFolderPath(v, true),
      });
      if (input === undefined) return;
      const res = renameVirtualFolder(project, folder, input);
      if (!res.ok) {
        vscode.window.showWarningMessage(i18n.t('Failed to rename the virtual folder: {0}', res.reason));
        return;
      }
      outputChannel.info(
        logT('[Code::Blocks] Virtual folder renamed: {0} → {1} ({2} file(s) affected)', folder, input.trim(), res.affectedFiles),
      );
      await persistProjectAndReload(project);
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.deleteVirtualFolder', async (node?: any) => {
      const project: Project | undefined = node?.project;
      const folder: string | undefined = node?.dirKey;
      if (!project || !folder) return;
      const count = countFilesUnderVirtualFolder(project, folder);
      const confirm = await vscode.window.showWarningMessage(
        i18n.t('Delete the virtual folder "{0}" (including subfolders)? {1} of its files will be moved back to the project root; files on disk are not deleted.', folder, count),
        { modal: true },
        i18n.t('Delete'),
      );
      if (confirm !== i18n.t('Delete')) return;
      const res = deleteVirtualFolder(project, folder);
      outputChannel.info(
        logT('[Code::Blocks] Virtual folder deleted: {0} ({1} entry(ies), {2} file(s) moved back to the root)', folder, res.changedFolders, res.affectedFiles),
      );
      await persistProjectAndReload(project);
    }),
  );

  // 从项目移除文件（保留磁盘文件，写回 .cbp）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.removeFile', async (node?: any) => {
      const { project, file } = resolveFileNode(node);
      if (!project || !file) return;
      await removeFileFromProject(project, file);
    }),
  );

  // 打开文件所在目录（资源管理器）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.openContainingFolder', (node?: any) => {
      const { project, file } = resolveFileNode(node);
      if (!project || !file) return;
      const abs = file.absolutePath;
      vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(abs));
    }),
  );

  // 切换 compile 开关（写回 .cbp <Option compile="0/1">）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.toggleCompile', async (node?: any) => {
      const { project, file } = resolveFileNode(node);
      if (!project || !file) return;
      await toggleFileOption(project, file, 'compile', file.compile === false ? true : false);
    }),
  );

  // 切换 link 开关（写回 .cbp <Option link="0/1">）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.toggleLink', async (node?: any) => {
      const { project, file } = resolveFileNode(node);
      if (!project || !file) return;
      await toggleFileOption(project, file, 'link', file.link === false ? true : false);
    }),
  );

  // 单文件编译（对齐 Code::Blocks 的 Build file：只编译右键文件，不链接）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.compileFile', async (node?: any) => {
      const { project, file } = resolveFileNode(node);
      if (!project || !file) return;
      await buildSingleFile(project, file);
    }),
  );

  // 单文件清理（对齐 Code::Blocks 的 Clean file：删除对象文件与依赖文件）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.cleanFile', async (node?: any) => {
      const { project, file } = resolveFileNode(node);
      if (!project || !file) return;
      await cleanSingleFile(project, file);
    }),
  );

  // 编辑文件自定义构建命令（右键快捷入口，写回 .cbp <Option buildCommand>）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.editFileBuildCommand', async (node?: any) => {
      const { project, file } = resolveFileNode(node);
      if (!project || !file) return;
      await editFileBuildCommand(project, file);
    }),
  );

  // 打开项目
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.openProject', async (arg?: vscode.Uri | string) => {
      // D-11：带参直接打开（Find File 等流程以 executeCommand('codeblocks.openProject', uri) 调用），无参才弹文件对话框
      if (arg) {
        const target = typeof arg === 'string' ? arg : arg.fsPath;
        if (target) {
          await openProject(target);
          return;
        }
      }
      const uris = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectMany: true,
        filters: {
          [i18n.t('Code::Blocks project')]: ['cbp'],
          [i18n.t('Code::Blocks workspace')]: ['workspace'],
        },
      });
      if (!uris || uris.length === 0) return;
      for (const uri of uris) {
        await openProject(uri.fsPath);
      }
    }),
  );

  // 新建工程（对标 Code::Blocks New Project 向导）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.newProject', async () => {
      await createNewProject();
    }),
  );

  // 从用户模板新建（对齐 CB File → New → From template…）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.newProjectFromTemplate', async () => {
      const items = userTemplateQuickPickItems();
      if (!items.length) {
        const pick = await vscode.window.showInformationMessage(i18n.t('No user templates yet — save an existing project as a template with "Save Project as Template…" first'), i18n.t('Save now'));
        if (pick === i18n.t('Save now')) await vscode.commands.executeCommand('codeblocks.saveProjectAsTemplate');
        return;
      }
      const pick = await vscode.window.showQuickPick(items, { placeHolder: i18n.t('Select a user template'), matchOnDescription: true });
      if (!pick) return;
      await createProjectFromUserTemplate(pick.templateId);
    }),
  );

  // 保存工程为模板（对齐 CB File → Save project as template…）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.saveProjectAsTemplate', async () => {
      await saveProjectAsTemplate();
    }),
  );

  // 调试信息快捷命令（对齐 CB debugger 的 Debug → Information 子菜单，debuggergdb.cpp:1812-1818）
  for (const [cmd, gdb] of [
    ['codeblocks.debug.infoFrame', 'info frame'],
    ['codeblocks.debug.infoSharedLibrary', 'info sharedlibrary'],
    ['codeblocks.debug.infoFiles', 'info files'],
    ['codeblocks.debug.infoFloat', 'info float'],
    ['codeblocks.debug.infoSignals', 'info signals'],
  ] as [string, string][]) {
    context.subscriptions.push(
      vscode.commands.registerCommand(cmd, async () => {
        const adapter = getActiveAdapter();
        if (!adapter || !adapter.isActive()) { vscode.window.showWarningMessage(i18n.t('No active Code::Blocks debug session')); return; }
        try {
          const out = await adapter.sendUserCommand(gdb);
          outputChannel.info(`[Code::Blocks] GDB ${gdb}:`);
          outputChannel.info(out || logT('(no output)'));
          outputChannel.show(true);
        } catch (err) {
          vscode.window.showErrorMessage(i18n.t('GDB command failed: {0}', (err as Error).message));
        }
      }),
    );
  }

  // 构建
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.build', async () => {
      await build(false);
    }),
  );

  // 构建工作区（全部工程）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.buildWorkspace', async () => {
      await buildWorkspace(false);
    }),
  );

  // 重新构建
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.rebuild', async () => {
      await build(true);
    }),
  );

  // 停止构建（编译随时停止）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.build.stop', () => {
      if (buildPreflightInProgress) {
        vscode.window.showInformationMessage(i18n.t('Waiting for the build confirmation dialog to finish'));
        return;
      }
      if (!currentBuildCancel || currentBuildCancel.isCancelled()) {
        vscode.window.showInformationMessage(i18n.t('No build in progress'));
        return;
      }
      currentBuildCancel.cancel();
    }),
  );

  // 构建菜单（状态栏 Build 项点击）：构建中 = 停止构建；空闲 = 四项 QuickPick
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.build.menu', async () => {
      if (buildInProgress) {
        await vscode.commands.executeCommand('codeblocks.build.stop');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        [
          { label: '$(package) Build', detail: i18n.t('Incremental build of the active project (Ctrl+F9)'), target: 'codeblocks.build' },
          { label: '$(sync) Rebuild', detail: i18n.t('Full build of the active project (Ctrl+F11)'), target: 'codeblocks.rebuild' },
          { label: '$(multiple-windows) Build Workspace', detail: i18n.t('Incremental build of all projects'), target: 'codeblocks.buildWorkspace' },
          { label: '$(multiple-windows) Rebuild Workspace', detail: i18n.t('Clean + Build all projects (asks for confirmation)'), target: 'codeblocks.rebuildWorkspace' },
        ],
        { placeHolder: i18n.t('Build menu — select an action') },
      );
      if (picked) await vscode.commands.executeCommand(picked.target);
    }),
  );

  // 构建并运行（F9）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.buildAndRun', async () => {
      const ok = await build(false);
      if (ok) await run();
    }),
  );

  // 无项目单文件编译（对齐 CompileFileWithoutProject 语义，VS Code 任务系统执行）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.compileFileWithoutProject', async () => {
      await compileFileWithoutProject();
    }),
  );

  // 清理
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.clean', async () => {
      await clean();
    }),
    vscode.commands.registerCommand('codeblocks.distClean', async () => {
      await distClean();
    }),
  );

  // 清理工作区（全部工程选中目标）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.cleanWorkspace', async () => {
      await cleanWorkspace();
    }),
  );

  // 重新构建工作区（全部工程：clean 遍 + build 遍，对齐 OnRebuildAll → RebuildWorkspace）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.rebuildWorkspace', async () => {
      await rebuildWorkspace();
    }),
  );

  // 运行
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.run', async () => {
      await run();
    }),
  );

  // 调试（F8 = Start / Continue，对齐 CB debugger_menu 的单项语义：调试中按 F8 = 继续运行）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.debug', async () => {
      if (vscode.debug.activeDebugSession) {
        await vscode.commands.executeCommand('workbench.action.debug.continue');
        return;
      }
      await debug();
    }),
  );

  // 选择目标
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.selectTarget', async () => {
      await promptSelectTarget();
    }),
  );

  // 探测编译器
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.detectCompilers', async () => {
      await detectCompilers();
    }),
  );

  // Build options 面板（工程/目标构建选项，对齐 Code::Blocks Build options...）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.compilerOptions', async (arg?: any) => {
      const filename = resolveProjectFilename(arg)
        ?? (typeof arg?.projectFilename === 'string' ? arg.projectFilename : undefined);
      const project = filename
        ? openProjects.find((p) => normPath(p.filename) === normPath(filename))
        : requireProject();
      if (!project) return;
      const targetTitle = typeof arg?.targetTitle === 'string' ? arg.targetTitle : undefined;
      openBuildOptionsPanel(project, targetTitle, context.extensionUri);
    }),
  );

  // 工程属性面板（构建目标管理；备注 tab 由 codeblocks.projectNotes 直达）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.projectProperties', async (node?: any) => {
      const filename = resolveProjectFilename(node);
      const project = filename
        ? openProjects.find((p) => normPath(p.filename) === normPath(filename))
        : requireProject();
      if (!project) return;
      showProjectPropertiesPanel(project, context.extensionUri);
    }),
  );

  // —— 第四十四轮 Menu 对齐新增命令 ——

  // 编译当前编辑器文件（对齐 Build → Compile current file，Ctrl+Shift+F9）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.compileCurrentFile', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.uri.scheme !== 'file') {
        vscode.window.showWarningMessage(i18n.t('No source file is open'));
        return;
      }
      // 无工程：走单文件编译（对齐 CompileFileWithoutProject）
      if (openProjects.length === 0) {
        await vscode.commands.executeCommand('codeblocks.compileFileWithoutProject');
        return;
      }
      const targetPath = normPath(editor.document.uri.fsPath);
      const ordered = activeProject
        ? [activeProject, ...openProjects.filter((p) => p.filename !== activeProject?.filename)]
        : [...openProjects];
      for (const project of ordered) {
        const file = project.files.find((f) => normPath(f.absolutePath) === targetPath);
        if (file) {
          if (activeProject?.filename !== project.filename) setActiveProject(project, { persist: true });
          await buildSingleFile(project, file);
          return;
        }
      }
      // 对齐 GetBuildTargetForFile：文件未归属任何目标 → 提示中止
      vscode.window.showWarningMessage(i18n.t('The current file does not belong to any opened project (add it to a project first, then build)'));
    }),
  );

  // 清除构建输出（输出清理核查 A）：输出通道 + Build Log 树 + Problems 诊断（对齐 CB ClearLog）。
  // clangd 接管诊断时扩展集合为空，clangd 自身诊断不受影响（由其自行刷新）。
  const clearBuildOutput = () => {
    outputChannel.clear();
    buildLogTreeProvider?.setSummary(undefined);
    // 构建进行中：尚未发布的诊断同样丢弃（否则清除后会被构建收尾「复活」一批旧诊断）
    buildDiagnosticPublisher?.clearPending();
    diagnosticCollection.clear();
  };

  // 清除全部编译错误（对齐 Build → Errors → Clear all errors；增强：同时清空输出面板与 Problems 诊断）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.clearErrors', () => {
      clearBuildOutput();
      vscode.window.setStatusBarMessage(i18n.t('Build output and compile errors cleared'), 3000);
    }),
  );

  // 清除构建输出（Build Log 视图标题栏 $(clear-all) 按钮 / 命令面板）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.buildLog.clearOutput', () => {
      clearBuildOutput();
      vscode.window.setStatusBarMessage(i18n.t('Build output cleared'), 3000);
    }),
  );

  // R4：引导安装编译缓存工具（ccache/sccache）——仅引导（复制命令 / 终端执行 / 打开下载页），不静默安装
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.installCompilerCache', () => installCompilerCacheGuide()),
  );

  // 激活上一个/下一个工程（对齐 Project tree → Activate prior/next project，Alt-F5/Alt-F6）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.activatePriorProject', () => activateRelativeProject(-1)),
    vscode.commands.registerCommand('codeblocks.activateNextProject', () => activateRelativeProject(1)),
  );

  // 工程树按文件类型分组开关（对齐 Project tree → Categorize by file types）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.toggleCategorize', async () => {
      const cfg = vscode.workspace.getConfiguration('codeblocks');
      const next = !cfg.get<boolean>('projectTree.categorize', true);
      await cfg.update('projectTree.categorize', next, vscode.ConfigurationTarget.Workspace);
      vscode.window.setStatusBarMessage(i18n.t('Project tree grouping: {0}', next ? i18n.t('On') : i18n.t('Off')), 3000);
    }),
  );

  // 清空最近工程列表（Recent Projects 二级入口）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.clearRecentProjects', async () => {
      await extContext?.globalState.update('codeblocks.recentProjects', []);
      vscode.window.setStatusBarMessage(i18n.t('Recent projects list cleared'), 3000);
    }),
  );

  // 工程备注（对齐 Project → Notes…：打开属性面板备注 tab）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.projectNotes', async () => {
      const project = requireProject();
      if (!project) return;
      showProjectPropertiesPanel(project, context.extensionUri, 'notes');
    }),
  );

  // 目标运行设置（对齐 CB Project → Set programs' arguments… → SelectTargetDlg）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.setProgramArguments', async () => {
      const project = requireProject();
      if (!project) return;
      if (!project.buildTargets.length) {
        vscode.window.showWarningMessage(i18n.t('The project has no build targets'));
        return;
      }
      openRunTargetsPanel(project);
    }),
  );

  // 全局编译器变量（只读查看，选中复制；对齐 Settings → Global variables…）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.showGlobalVariables', async () => {
      const sets = globalVariables();
      const items: vscode.QuickPickItem[] = [];
      for (const [setName, vars] of Object.entries(sets)) {
        for (const [varName, members] of Object.entries(vars)) {
          items.push({
            label: varName,
            description: setName,
            detail: Object.entries(members).map(([m, v]) => `${m}=${v}`).join(', '),
          });
        }
      }
      if (!items.length) {
        vscode.window.showInformationMessage(i18n.t('No global compiler variables resolved (default.conf /gcv is empty)'));
        return;
      }
      const picked = await vscode.window.showQuickPick(items, { placeHolder: i18n.t('Global compiler variables (read-only) — select to copy to the clipboard') });
      if (picked) {
        await vscode.env.clipboard.writeText(`${picked.label} = ${picked.detail ?? ''}`);
        vscode.window.setStatusBarMessage(i18n.t('Global variables copied'), 3000);
      }
    }),
  );

  // 工具类命令（Copy Strings / Backtick Cache）—— 已拆到 features/toolCommands.ts
  registerToolCommands(context);
  registerAgentSkillCommand(context);
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.agent.status', async () => {
      const text = agentStatusText(context);
      outputChannel.info(text);
      const copy = i18n.t('Copy');
      const answer = await vscode.window.showInformationMessage(
        i18n.t('Code::Blocks Agent status written to the output channel.'),
        copy,
      );
      if (answer === copy) await vscode.env.clipboard.writeText(text);
    }),
  );
  registerAgentHistoryCommands(context, {
    getStore: () => agentHistoryStore,
    isTrusted: () => vscode.workspace.isTrusted,
    isBusy: () => buildInProgress || buildPreflightInProgress || !!vscode.debug.activeDebugSession || !!agentHistoryStore?.busy,
    reloadAfterUndo: async (file) => {
      if (path.extname(file).toLowerCase() === '.cbp') {
        projectChangeTracker.remember(file);
        await reloadProjectFromDisk(file, { notify: false });
      } else if (path.extname(file).toLowerCase() === '.workspace') {
        if (openedWorkspaceFile && normPath(openedWorkspaceFile) === normPath(file)) {
          await reloadWorkspaceFromDisk(file);
        }
      }
    },
    log: (line) => outputChannel.info(line),
  });
  // 诊断/宿主测试：返回历史存储根与条目，不修改任何文件（不贡献到命令面板）。
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.agent.historyInfo', () => ({
      available: !!agentHistoryStore,
      root: agentHistoryStore?.root,
      entries: agentHistoryStore?.list() ?? [],
    })),
  );
  registerCodeblocksChatParticipant(context, {
    getContext: () => agentToolContext,
    getStatus: () => agentStatusText(context),
    log: (line) => outputChannel.info(line),
  });
  registerDebugInstructionCommands(context, {
    getActiveAdapter: () => getActiveAdapter() ?? undefined,
    memoryChannel: () => memoryOutputChannel(),
  });

  // 快捷键冲突检测（VS Code 默认表 / 用户 keybindings.json / 其他已安装扩展）+ 托管覆盖状态（D7）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.keybindings.check', async () => {
      const findings = collectKeybindingConflicts();
      const managed = describeManagedOverrides();
      outputChannel.show(true);
      if (!findings.length && !managed.length) {
        outputChannel.info(logT('[Code::Blocks] Keybinding conflict check: no conflicts found (no managed overrides)'));
        vscode.window.showInformationMessage(i18n.t('No keybinding conflicts detected ✔️'));
        return;
      }
      const report = [formatConflictReport(findings), ...managed.map((m) => m.line)].join('\n');
      outputChannel.info(report);
      interface ConflictPick extends vscode.QuickPickItem { action?: 'openEditor' | 'openJson' | 'copy' }
      const picks: ConflictPick[] = [
        { label: i18n.t('$(keyboard) Open the Keyboard Shortcuts editor…'), action: 'openEditor' },
        { label: i18n.t('$(json) Open the user keybindings.json'), action: 'openJson' },
        { label: i18n.t('$(clippy) Copy the conflict report'), action: 'copy' },
      ];
      if (findings.length) {
        picks.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
        for (const f of findings) picks.push({
          label: `${f.level === 'high' ? '$(warning)' : f.level === 'medium' ? '$(info)' : '$(circle-small-filled)'} ${f.key} → ${f.command}`,
          description: f.gated ? i18n.t('CB fidelity mode') : undefined,
          detail: i18n.t('Conflict: {0}{1}', f.findings.map((x) => `${x.source} → ${x.command}`).join(i18n.t('; ')), f.note ? i18n.t('({0})', f.note) : ''),
        });
      }
      if (managed.length) {
        picks.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
        for (const m of managed) picks.push({
          label: i18n.t('{0} [managed] {1}', m.ok ? '$(check)' : '$(warning)', m.label),
          description: m.ok ? i18n.t('Applied') : i18n.t('Not written / out of sync'),
          detail: `${m.line.trim()}${m.detail ? i18n.t(' ({0})', m.detail) : ''}`,
        });
      }
      const picked = await vscode.window.showQuickPick(picks, {
        placeHolder: i18n.t('Keybindings: {0} conflict(s) · {1} managed override(s) — view details or choose an action', findings.length, managed.length),
        title: 'Code::Blocks: Keybinding Conflicts',
      });
      if (!picked?.action) return;
      if (picked.action === 'openEditor') {
        await vscode.commands.executeCommand('workbench.action.openGlobalKeybindings');
      } else if (picked.action === 'openJson') {
        const p = userKeybindingsPath();
        if (p && fs.existsSync(p)) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(p));
        else vscode.window.showInformationMessage(i18n.t('The user keybindings.json does not exist yet (create it from the keyboard shortcuts editor)'));
      } else if (picked.action === 'copy') {
        await vscode.env.clipboard.writeText(report);
        vscode.window.setStatusBarMessage(i18n.t('Conflict report copied to the clipboard'), 3000);
      }
    }),
  );

  // 快捷键托管：应用 / 向导 / 重置（方案 A：设置 overrides → 用户 keybindings.json）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.keybindings.apply', () => applyKeybindings()),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.keybindings.configure', async () => {
      interface Pick extends vscode.QuickPickItem { id?: string; action?: 'reset' }
      const overrides = keybindingsOverrideMap();
      const items: Pick[] = MANAGED_KEYBINDINGS.map((m) => {
        const custom = overrides.get(m.id);
        const current = custom === undefined
          ? (m.defaults.length ? i18n.t('{0} (default)', m.defaults.join(' / ')) : i18n.t('(not bound)'))
          : (custom === '' ? i18n.t('(unbound)') : custom);
        return {
          label: `$(keyboard) ${m.label}`,
          description: i18n.t('Current: {0}', current),
          detail: `${m.id} · ${m.command}${m.when ? ` · when: ${m.when}` : ''}`,
          id: m.id,
        };
      });
      items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
      items.push({ label: i18n.t('$(trash) Reset everything to the defaults (clear all overrides)'), action: 'reset' });
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: i18n.t('Select the keybinding to change (Esc to cancel)'),
        title: 'Code::Blocks: Configure Keybindings',
      });
      if (!picked) return;
      if (picked.action === 'reset') {
        await vscode.commands.executeCommand('codeblocks.keybindings.reset');
        return;
      }
      const managed = MANAGED_KEYBINDINGS.find((m) => m.id === picked.id);
      if (!managed) return;
      const current = overrides.get(managed.id) ?? (managed.defaults[0] ?? '');
      const input = await vscode.window.showInputBox({
        prompt: i18n.t('{0} — enter the new keybinding (empty = unbind; "default" = restore the default; e.g. ctrl+alt+b, f7, ctrl+k ctrl+c)', managed.label),
        value: current,
        validateInput: (v: string) => {
          const t = v.trim();
          if (t === '' || t.toLowerCase() === 'default') return undefined;
          const res = validateChord(t);
          return res.ok ? undefined : (res.error ?? i18n.t('Invalid keybinding'));
        },
      });
      if (input === undefined) return;
      const t = input.trim().toLowerCase();
      const cfg = vscode.workspace.getConfiguration('codeblocks');
      const map = { ...(cfg.get<Record<string, string>>('keybindings.overrides', {}) ?? {}) };
      if (t === 'default') {
        delete map[managed.id];
      } else {
        map[managed.id] = t; // '' = 解绑
      }
      await cfg.update('keybindings.overrides', map, vscode.ConfigurationTarget.Global);
      applyKeybindings(); // 立即应用（自动监听可能随后再触发一次，二次为 no-change）
      vscode.window.setStatusBarMessage(i18n.t('Updated {0} → {1}', managed.id, t === 'default' ? i18n.t('Default') : (t === '' ? i18n.t('Unbind') : t)), 3000);
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.keybindings.reset', async () => {
      const r = await performKeybindingsReset();
      vscode.window.showInformationMessage(r.message ?? i18n.t('Keybinding restored to the default'));
      KeybindingPanel.refreshIfOpen();
    }),
  );

  // 快捷键可视化设置面板（Menu → Settings → Keybindings…）与方案导入/导出（D5）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.keybindings.panel', () => openKeybindingPanel()),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.keybindings.export', () => void exportKeybindingScheme()),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.keybindings.import', () => void importKeybindingScheme()),
  );

  // 设置变更 → 自动应用（去抖 800ms；D-12：定时器句柄提升到模块级，供「恢复默认」先取消未决应用）
  {
    context.subscriptions.push({ dispose: () => cancelPendingKeybindingApply() });
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (!e.affectsConfiguration('codeblocks.keybindings.overrides')) return;
        scheduleKeybindingApply(800);
      }),
    );
  }

  // CB 保真模式开启提醒（一次性，可直达冲突清单）
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('codeblocks.keybindings.cbStyle')) return;
      const on = vscode.workspace.getConfiguration('codeblocks').get<boolean>('keybindings.cbStyle', false);
      if (!on) return;
      void vscode.window.showInformationMessage(
        i18n.t('Code::Blocks fidelity keybindings are enabled: F5 toggle breakpoint / F2 open Build Log / Ctrl+R replace, etc. will override the VS Code defaults. Turn off the codeblocks.keybindings.cbStyle setting at any time to restore them.'),
        i18n.t('View the Conflict List'),
      ).then((pick) => {
        if (pick) void vscode.commands.executeCommand('codeblocks.keybindings.check');
      });
    }),
  );

  // 启动时静默检测用户级键位冲突（不弹窗：输出通道 + 一次性状态栏提示）
  checkUserKeybindingConflictsQuietly(context);

  // 代码统计
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.codeStats', async () => {
      await showCodeStats();
    }),
  );

  // TODO 列表
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.todoList', async () => {
      await showTodoList();
    }),
    vscode.commands.registerCommand('codeblocks.todo.add', async () => {
      await addTodoItemCmd();
    }),
  );

  // R10：书签（对齐 CB Edit → Bookmarks；存 workspaceState，文本随存用于行漂移回找）
  bmStore = context.workspaceState;
  bookmarks = bmStore.get<Bookmark[]>('codeblocks.bookmarks', []) ?? [];
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.bookmarks.toggle', async () => {
      await bookmarkToggle();
    }),
    vscode.commands.registerCommand('codeblocks.bookmarks.next', async () => {
      await bookmarkGoto(1);
    }),
    vscode.commands.registerCommand('codeblocks.bookmarks.prev', async () => {
      await bookmarkGoto(-1);
    }),
    vscode.commands.registerCommand('codeblocks.bookmarks.clearAll', async () => {
      if (!bookmarks.length) {
        vscode.window.showInformationMessage(i18n.t('No bookmarks'));
        return;
      }
      const ok = await vscode.window.showWarningMessage(i18n.t('Clear all {0} bookmarks?', bookmarks.length), { modal: true }, i18n.t('Clear'));
      if (ok !== i18n.t('Clear')) return;
      bookmarks = [];
      await persistBookmarks();
      // P1 复核修复：统一走 refreshBookmarkDecorations（空书签时清理装饰并同步 bookmarkDecoratedDocs 标记）
      vscode.window.visibleTextEditors.forEach((e) => refreshBookmarkDecorations(e));
      outputChannel.info(logT('[Code::Blocks] All bookmarks cleared'));
    }),
    vscode.window.onDidChangeActiveTextEditor((e) => refreshBookmarkDecorations(e ?? undefined)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      const ed = vscode.window.visibleTextEditors.find((v) => v.document === e.document);
      if (ed) refreshBookmarkDecorations(ed);
    }),
  );

  // R11：Open include file（对齐 CB Search → Open include file）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.openIncludeFile', async () => {
      await openIncludeFileCmd();
    }),
  );

  // AStyle 格式化
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.format', async () => {
      await formatActiveDocument();
    }),
    vscode.commands.registerCommand('codeblocks.findSymbolInLibraries', () => findSymbolInLibraries()),
  );

  // Profiler 命令（gprof 运行/导出）—— 已拆到 features/profilerCommands.ts
  registerProfilerCommands(context, {
    getProject: () => requireProject(),
    getSelectedTarget: (p) => getSelectedTarget(p),
    getCompiler: (id) => getCompiler(id),
    runWorkingDir: (p, t, vars) => runWorkingDir(p, t, vars),
    splitCommandLine: (s) => splitCommandLine(s),
    profilerChannel: () => profilerOutputChannel(),
    annotatedChannel: () => annotatedSourceOutputChannel(),
  });

  // 头文件保护（D1：headerguard 对齐）+ 新建空头文件自动插入（codeblocks.editor.autoHeaderGuard）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.insertHeaderGuard', async () => {
      await insertHeaderGuardInActiveEditor();
    }),
    vscode.workspace.onDidCreateFiles(async (e) => {
      await autoInsertHeaderGuards(e.files);
    }),
  );

  // Tidy 注释（D3：tidycmt 对齐）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.tidyComments', async () => {
      await tidyCommentsInActiveEditor();
    }),
  );

  // 头文件/源文件互换（D4）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.swapHeaderSource', async () => {
      await swapHeaderSource();
    }),
  );

  // 用户自定义工具（E1：Configure tools 对齐；条目录自 codeblocks.tools，Tools 菜单动态注入）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.runTool', async (index?: unknown) => {
      await runConfiguredTool(typeof index === 'number' ? index : 0);
    }),
    vscode.commands.registerCommand('codeblocks.configureTools', async () => {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'codeblocks.tools');
    }),
  );

  // 编译器命令查看（B3）/ Makefile 导出（B4）/ 工作区依赖编辑（C1）
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.showCompilerCommands', async () => {
      await showCompilerCommandsDocument();
    }),
    vscode.commands.registerCommand('codeblocks.exportMakefile', async () => {
      await exportProjectMakefile();
    }),
    vscode.commands.registerCommand('codeblocks.workspace.editDependencies', async (projectFilenameArg?: unknown) => {
      await editWorkspaceDependencies(projectFilenameArg);
    }),
    vscode.commands.registerCommand('codeblocks.importProject', async () => {
      await importExternalProject();
    }),
    vscode.commands.registerCommand('codeblocks.exportTargetAsProject', async (targetTitleArg?: unknown, projectFilenameArg?: unknown) => {
      await exportTargetAsProject(targetTitleArg, projectFilenameArg);
    }),
    vscode.commands.registerCommand('codeblocks.openDefaultConfig', async () => {
      await openDefaultConf();
    }),
    vscode.commands.registerCommand('codeblocks.ui.switchLanguage', async () => {
      await switchUiLanguage();
    }),
  );

  // 状态栏入口：检测到未打开的 .cbp 时显示，点击重新选择打开
  cbpStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 110);
  cbpStatusBar.command = 'codeblocks.openDetectedProject';
  cbpStatusBar.tooltip = i18n.t('Code::Blocks projects detected but not opened — click to choose which to open');
  cbpStatusBar.hide();
  context.subscriptions.push(cbpStatusBar);
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.openDetectedProject', async () => {
      await pickAndOpenCbp(pendingCbpFiles);
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.projectManager', async () => {
      await showProjectManager({
        getOpenProjects: () => openProjects,
        getActiveProject: () => activeProject,
        setActiveProject: (p) => setActiveProject(p, { persist: true }),
        removeProject: (file) => removeProject(file),
        scanWorkspaceProjects: () => scanAndOpenWorkspaceProjects(),
      });
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.workspaceScanReport', async () => {
      await showWorkspaceScanReport();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.checkWorkspacePath', async () => {
      await reportWorkspacePathGuard('manual');
    }),
  );

  // 工作区路径守卫：激活后延迟检查（不阻塞激活），并跟随工作区/配置变化；
  // 设置项 workspace.pathGuard=off 时自动检查直接返回，手动命令仍可用。
  setTimeout(() => { void reportWorkspacePathGuard('activate'); }, 1500);
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => {
    pathGuardReported.clear();
    void reportWorkspacePathGuard('folders');
  }));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('codeblocks.workspace.pathGuard')) void reportWorkspacePathGuard('config');
  }));

  context.subscriptions.push(
    vscode.commands.registerCommand('codeblocks.excludeBuildOutputs', async () => {
      await excludeBuildOutputsFromWatch();
    }),
    // 诊断/修复入口：列出疑似旧版自动写入的 search.exclude 条目并可一键移除
    vscode.commands.registerCommand('codeblocks.checkSearchExclusions', async () => {
      await checkSearchExclusions();
    }),
  );

  // 旧版本把构建产物 glob 成对写进用户级 search.exclude，导致内置搜索搜不到
  // Output/bin/map.txt 这类文件。先跑一轮：旧版总是成对写入，成对识别不依赖工程模型，
  // 因此不必等下面（可能弹出的）工程多选对话框。
  void runSearchExcludeCleanup();

  // 恢复上次会话打开的项目（.workspace 或项目列表）
  await restorePersistedProjects();

  // 自动检测并打开工作区中的 .cbp
  await autoDetectAndOpenProject(true);

  // 工程打开后再补一轮（静默）：按「当前打开工程的精确 glob」清理旧版本写入的条目
  void runSearchExcludeCleanup({ notify: false });

  // 监听工作区文件夹变化，重新检测（工作区根变化才需要全量扫描）
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      autoDetectAndOpenProject(true);
    }),
  );

  // clangd 外部改动刷新：vscode-clangd 0.6.0 不监听工作区源文件，clangd 收到 didChangeWatchedFiles
  // 也不会重跑已打开文件的诊断。这里监听 C/C++ 文件的 create/change/delete，去抖后向 clangd 发送
  // 一次 textDocument/didSave，让它按最新磁盘头文件重解析所有打开文件（不写盘、不重启）。
  clangdExternalRefresh = createExternalRefreshScheduler(runClangdExternalRefresh);
  context.subscriptions.push({
    dispose: () => {
      clangdExternalRefresh?.cancel();
      clangdExternalRefresh = undefined;
      pendingClangdExternalRefresh = false;
      recentLocalSaves.clear();
    },
  });
  context.subscriptions.push(
    // 本地保存由 clangd 自己的 didSave 处理：记录时间窗，watcher 事件据此跳过重复刷新
    vscode.workspace.onWillSaveTextDocument((e) => recentLocalSaves.markSaved(normPath(e.document.uri.fsPath))),
    vscode.workspace.onDidSaveTextDocument((d) => {
      recentLocalSaves.markSaved(normPath(d.uri.fsPath));
      scheduleHeaderMacroContextRefresh(d.uri.fsPath);
    }),
  );
  // `-D` 宏在 clangd 中没有定义位置（实测 definition 返回空），由扩展补回原始头文件。
  // 只在宏索引命中时返回 Location；其它符号返回 undefined，继续交给 clangd。
  context.subscriptions.push(vscode.languages.registerDefinitionProvider(
    ['c', 'cpp', 'cuda-cpp', 'objective-c', 'objective-cpp'].map((language) => ({ language, scheme: 'file' })),
    {
      provideDefinition(document, position) {
        // 只在预处理条件行接管：避免把与宏同名的变量/形参/成员劫持到宏定义头。
        if (!isPreprocessorConditionLine(document.lineAt(position.line).text)) return undefined;
        const range = document.getWordRangeAtPosition(position, /[A-Za-z_][A-Za-z0-9_]*/);
        if (!range) return undefined;
        const loc = macroNavigationIndex.lookup(document.uri.fsPath, document.getText(range));
        if (!loc) return undefined;
        return new vscode.Location(
          vscode.Uri.file(loc.file),
          new vscode.Position(Math.max(0, loc.line - 1), Math.max(0, loc.column)),
        );
      },
    },
  ));
  // watcher 按 clangd 扩展安装状态 / clangd.enabled / 自动刷新开关动态创建或销毁，
  // 未使用 clangd 的工作区不额外常驻递归 watcher。
  reconcileClangdFileWatchers();
  context.subscriptions.push({ dispose: () => disposeClangdFileWatchers() });

  // 监听 .cbp 文件的新增/删除/修改：**增量登记**，不再触发全工作区 ripgrep 扫描
  // （历史上此处每次事件都会 findFiles 全工作区；父目录多工程场景下一次事件即 2 个 rg 进程）
  const cbpWatcher = vscode.workspace.createFileSystemWatcher('**/*.cbp');
  cbpWatcher.onDidCreate((uri) => handleProjectFileCreated(uri));
  cbpWatcher.onDidDelete((uri) => handleProjectFileDeleted(uri));
  // 外部工具改写已打开的 .cbp → 询问是否重新加载（对齐 Code::Blocks 的 "Reload Project?" 弹窗）
  cbpWatcher.onDidChange((uri) => handleProjectFileChanged(uri));
  context.subscriptions.push(cbpWatcher);

  // G1：.workspace 外部修改（工程列表/依赖/active 变化）→ 询问是否重载工作区
  const workspaceWatcher = vscode.workspace.createFileSystemWatcher('**/*.workspace');
  workspaceWatcher.onDidChange((uri) => scheduleWorkspaceChangeCheck(uri.fsPath));
  workspaceWatcher.onDidCreate((uri) => {
    // 原子保存（临时文件 rename）只产生 create：已打开的工作区按“外部修改”处理
    if (openedWorkspaceFile && normPath(uri.fsPath) === normPath(openedWorkspaceFile)) {
      scheduleWorkspaceChangeCheck(uri.fsPath);
    }
  });
  workspaceWatcher.onDidDelete((uri) => {
    if (!openedWorkspaceFile || normPath(uri.fsPath) !== normPath(openedWorkspaceFile)) return;
    if (!fs.existsSync(uri.fsPath)) {
      outputChannel.info(logT('[Code::Blocks] Workspace file deleted: {0} (the opened projects stay in the list)', uri.fsPath));
    }
  });
  context.subscriptions.push(workspaceWatcher);

  // 窗口重新获得焦点时再检查一次：`**/*.cbp` 只覆盖工作区内文件，网络盘/被 watcherExclude 的目录
  // 以及部分编辑器的原子保存都可能漏事件 —— 这正是 Code::Blocks 在应用激活时检查的场景。
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((state) => {
      if (!state.focused) return;
      checkExternallyModifiedProjects();
      checkExternallyModifiedWorkspace();
      // 兜底：工作区外 SDK 头/网络盘/被 watcherExclude 的目录等 watcher 覆盖不到的外部改动
      requestClangdRefreshOnFocus();
    }),
  );

  // 初始状态：无工程时仅显示 Code::Blocks 入口，有工程时显示 Target/Build/Rebuild/Compiler
  refreshStatusBars();
  outputChannel.debug(logT('[Code::Blocks] Activation completed in {0}ms', Date.now() - activateStartedAt));

  // Agent 控制层：LM Tools + MCP provider，受 codeblocks.agent.enabled / readOnly 与工作区信任门控。
  // 旧宿主 / 未安装 Copilot 时注册函数内部静默跳过，不影响扩展激活。
  initAgentHistory(context);
  initAgentSurface(context);

  return;
}

/** 自动检测项目：扫描目录下所有 .cbp/.workspace，由用户多选打开（可被设置抑制，避免大工作区反复全量扫描） */
async function autoDetectAndOpenProject(force = false): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    // 无工作区：若已记录了上次项目则尝试恢复（workspaceState 存储）
    const active = extContext?.workspaceState.get<string>('codeblocks.activeProject', '');
    if (active && fs.existsSync(active) && openProjects.length === 0) {
      await openProject(active);
    }
    return;
  }

  // 大工作区保护：显式关闭自动打开时，激活/工作区变化不再全量扫描；
  // 用户仍可从状态栏/项目管理菜单或命令手动触发 Detect workspace projects。
  if (detectAutoOpenMode() === 'off') {
    pendingCbpFiles = [];
    updateCbpStatusBar();
    outputChannel?.debug(logT('[Code::Blocks] Automatic project detection is off; workspace scan skipped (use "Detect workspace projects…")'));
    return;
  }

  const projectFiles = await findProjectFiles(force);
  syncKnownProjectFiles(projectFiles);

  if (projectFiles.length === 0) {
    pendingCbpFiles = [];
    updateCbpStatusBar();
    return;
  }

  // 已打开的项目不重复列在可选列表里（但标记）
  const alreadyOpen = new Set(openProjects.map((p) => normPath(p.filename)));
  const notOpen = projectFiles.filter((f) => !alreadyOpen.has(normPath(f)));

  // 更新待打开列表与状态栏入口
  pendingCbpFiles = notOpen;
  updateCbpStatusBar();

  if (notOpen.length === 0) return;

  // 已有项目打开（如 reload 后已恢复上次会话）：不自动打开/弹窗，仅更新状态栏入口
  if (openProjects.length > 0) return;

  const mode = detectAutoOpenMode();
  if (mode === 'off') return;

  // 单文件直接打开；多文件让用户多选
  if (notOpen.length === 1) {
    await openProject(notOpen[0]);
    pendingCbpFiles = [];
    updateCbpStatusBar();
    return;
  }

  if (mode === 'single') return;

  // 大工作区保护：工程数超阈值时不自动弹多选（避免一次打开 N 个工程 → clangd/索引全量放大）
  const threshold = detectAutoOpenThreshold();
  if (notOpen.length > threshold) {
    outputChannel?.info(
      logT('[Code::Blocks] {0} unopened project(s) detected, exceeding the auto-open threshold {1}; the automatic prompt was skipped;', notOpen.length, threshold) +
        logT('Open them on demand from the status bar "Code::Blocks projects" item or the project management menu. Consider using a single project directory as the workspace to avoid full workspace scans.') +
        logT(' (threshold: codeblocks.detect.autoOpenThreshold; disable auto-detection: codeblocks.detect.autoOpen=off)'),
    );
    return;
  }

  await pickAndOpenCbp(notOpen);

  // 打开完成后按持久化顺序排列
  applyPersistedOrder();
}

/** 弹出多选让用户打开检测到的 .cbp（供自动检测与状态栏入口复用） */
async function pickAndOpenCbp(files: string[]): Promise<void> {
  const openSet = new Set(openProjects.map((p) => normPath(p.filename)));
  const notOpen = files.filter((f) => !openSet.has(normPath(f)));
  if (notOpen.length === 0) {
    pendingCbpFiles = [];
    updateCbpStatusBar();
    return;
  }
  // 默认勾选：最近打开过的工程 + 当前活动工程（不再默认全选——父目录多工程工作区下"回车打开全部"会放大 clangd/索引开销）
  const preferred = new Set(
    (extContext?.globalState.get<string[]>('codeblocks.recentProjects', []) ?? []).map((f) => normPath(f)),
  );
  if (activeProject) preferred.add(normPath(activeProject.filename));
  const picked = await vscode.window.showQuickPick(
    notOpen.map((f) => ({
      label: `${path.basename(path.dirname(f))}/${path.basename(f)}`,
      description: f,
      picked: preferred.has(normPath(f)),
    })),
    {
      title: i18n.t('{0} Code::Blocks project(s) detected', notOpen.length),
      placeHolder: i18n.t('Space to toggle (only the most recently used projects are pre-selected), Enter to open the selected ones, Esc to skip'),
      canPickMany: true,
    },
  );
  if (picked && picked.length) {
    await withClangdBatch(async () => {
      for (const p of picked) {
        await openProject(p.description!);
      }
    });
  }
  // 重新计算待打开列表（未选中的仍保留在状态栏入口）
  const stillOpen = new Set(openProjects.map((p) => p.filename));
  pendingCbpFiles = notOpen.filter((f) => !stillOpen.has(f));
  updateCbpStatusBar();
}

/** 更新底部状态栏的 Code::Blocks 入口（常驻）：无工程→打开入口，待打开→提示，已打开→项目管理菜单 */
function updateCbpStatusBar(): void {
  if (!cbpStatusBar) return;
  if (openProjects.length > 0) {
    cbpStatusBar.text = i18n.t('$(project) Code::Blocks: {0} project(s)', openProjects.length);
    cbpStatusBar.tooltip = i18n.t('Click to manage projects (open / new / detect workspace projects)');
    cbpStatusBar.command = 'codeblocks.projectManager';
    cbpStatusBar.show();
  } else if (pendingCbpFiles.length > 0) {
    cbpStatusBar.text = i18n.t('$(project) Code::Blocks projects ({0})', pendingCbpFiles.length);
    cbpStatusBar.tooltip = i18n.t('Code::Blocks projects detected but not opened — click to choose which to open');
    cbpStatusBar.command = 'codeblocks.openDetectedProject';
    cbpStatusBar.show();
  } else {
    cbpStatusBar.text = '$(project) Code::Blocks';
    cbpStatusBar.tooltip = i18n.t('Click to open Code::Blocks projects');
    cbpStatusBar.command = 'codeblocks.openProject';
    cbpStatusBar.show();
  }
}

/** 统计当前 ripgrep 进程数（诊断用；Windows 走 tasklist，POSIX 走 ps） */
function countRipgrepProcesses(): Promise<number> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile(
        'tasklist',
        ['/FI', 'IMAGENAME eq rg.exe', '/FO', 'CSV', '/NH'],
        { maxBuffer: 1024 * 1024, windowsHide: true },
        (err, stdout) => {
          if (err || !stdout) return resolve(0);
          resolve((String(stdout).match(/"rg\.exe"/gi) ?? []).length);
        },
      );
      return;
    }
    execFile('ps', ['-eo', 'comm'], { maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) return resolve(0);
      resolve(String(stdout).split(/\r?\n/).filter((l) => l.trim() === 'rg').length);
    });
  });
}

/** 求多个路径的公共父目录（诊断报告用：识别"同一父目录下多工程"结构） */
function commonParentDir(dirs: string[]): string {
  if (dirs.length === 0) return '';
  const parts = dirs.map((d) => d.split(/[\\/]/).filter(Boolean));
  const first = parts[0];
  let i = 0;
  for (; i < first.length; i++) {
    if (!parts.every((p) => p[i] === first[i])) break;
  }
  return first.slice(0, i).join(path.sep) || path.parse(dirs[0]).root;
}

/**
 * 排除项写入目标：**只有文件监视器**（`files.watcherExclude`）。
 *
 * `search.exclude` 不参与监视器，也不参与 `workspace.findFiles`（扩展自己传 exclude），
 * 因此写它没有任何性能收益，只有副作用：用户级 glob 会把**所有工作区**里同名目录中的文件
 * （`Output/bin/map.txt`、生成的 `xcfg.h` 等）从内置搜索中隐藏。
 * 本文件里 `SEARCH_EXCLUDE_KEY` 只出现在**清理/诊断**路径，绝不追加条目。
 */
const WATCHER_EXCLUDE_KEY = 'files.watcherExclude';
const SEARCH_EXCLUDE_KEY = 'search.exclude';

/** 一次清理动作（撤销时需要知道键原本在哪个作用域） */
interface ExcludeRemoval {
  target: vscode.ConfigurationTarget;
  scope: string;
  keys: string[];
}

function excludeScopeLabel(target: vscode.ConfigurationTarget): string {
  return target === vscode.ConfigurationTarget.Global
    ? i18n.t('User settings')
    : i18n.t('Workspace settings');
}

/**
 * 把产物目录排除项写进**用户设置**的 `files.watcherExclude`（`ConfigurationTarget.Global`），
 * 不写工作区 `.vscode/settings.json`，**也不写 `search.exclude`**。
 *
 * 为什么放用户级：这些 glob 是「本机对构建产物的通用防御」，与具体工程内容无关；
 * 写进工作区会把它们提交到仓库（公共区），影响同一工程的其它人，也会在
 * `.vscode/settings.json` 里与用户自己的条目混在一起难以分辨。
 *
 * 为什么不再写 `search.exclude`：构建期风暴来自文件监视器（写文件 → VS Code 重新枚举工作区），
 * `search.exclude` 既不影响监视器也不影响 `workspace.findFiles`。写它只会把产物目录
 * 从**所有工作区**的内置搜索里藏起来（例如把 Output/bin 整棵排除，连 map.txt 一起），
 * 用户搜不到自己的 `.map` / 生成头文件，而性能一点没变好。
 *
 * 同时清理旧版本写进工作区的同名条目（仅限值为 `true` 且键完全一致的项）。
 *
 * @returns added = 本次新增到用户设置的 glob；removed = 从工作区清掉的条目
 */
async function applyWatcherExcludes(globs: readonly string[]): Promise<{ added: string[]; removed: string[] }> {
  const cfg = vscode.workspace.getConfiguration();
  const added = new Set<string>();
  const removed: string[] = [];
  const inspected = cfg.inspect<Record<string, unknown>>(WATCHER_EXCLUDE_KEY);
  const merged = mergeExcludePatterns(inspected?.globalValue ?? undefined, globs);
  if (merged.added.length) {
    await cfg.update(WATCHER_EXCLUDE_KEY, merged.value, vscode.ConfigurationTarget.Global);
    for (const g of merged.added) added.add(g);
  }
  // 迁移：清掉旧版本写进工作区（公共区）的同名条目；其它键（用户自己的）不动
  const wsValue = asExcludePatterns(inspected?.workspaceValue);
  if (wsValue) {
    const gone = globs.filter((g) => wsValue[g] === true);
    if (gone.length) {
      const next: Record<string, unknown> = { ...wsValue };
      for (const g of gone) delete next[g];
      // 空对象 → 传 undefined 直接删除该设置键（避免留下 "files.watcherExclude": {}）
      await cfg.update(WATCHER_EXCLUDE_KEY, Object.keys(next).length ? next : undefined, vscode.ConfigurationTarget.Workspace);
      removed.push(...gone);
    }
  }
  return { added: [...added], removed };
}

/**
 * 清理旧版本自动写进 `search.exclude` 的产物排除项（**只删不加**）。
 *
 * 候选来源（同一作用域内，精确匹配）：
 *  1. 当前打开工程会生成的旧 glob（`collectOutputDirs` + `excludeGlobsFor`，与旧版写入完全一致）；
 *  2. 「`search.exclude` 与 `files.watcherExclude` 在同一作用域都为 `true`」且形状属于旧生成物的键
 *     （`pairedLegacySearchGlobs`：旧版总是成对写入，成对是强信号）。
 *
 * 用户自己写的条目（单边存在、或形状不匹配）一律保留。无候选时零写入 ⇒ 幂等、可反复调用。
 * 只动 `search.exclude`：`files.watcherExclude` 里的宽 glob 是构建期防护，必须保留。
 */
async function cleanupLegacySearchExcludes(): Promise<ExcludeRemoval[]> {
  const cfg = vscode.workspace.getConfiguration();
  const projectGlobs = openProjects.length
    ? collectOutputDirs(openProjects).flatMap((d) => excludeGlobsFor(d))
    : [];
  const searchInsp = cfg.inspect<Record<string, unknown>>(SEARCH_EXCLUDE_KEY);
  const watcherInsp = cfg.inspect<Record<string, unknown>>(WATCHER_EXCLUDE_KEY);
  const scopes: Array<{ target: vscode.ConfigurationTarget; search: unknown; watcher: unknown }> = [
    { target: vscode.ConfigurationTarget.Global, search: searchInsp?.globalValue, watcher: watcherInsp?.globalValue },
    { target: vscode.ConfigurationTarget.Workspace, search: searchInsp?.workspaceValue, watcher: watcherInsp?.workspaceValue },
  ];
  const removals: ExcludeRemoval[] = [];
  for (const scope of scopes) {
    const searchValue = asExcludePatterns(scope.search);
    if (!searchValue) continue;
    const candidates = new Set<string>(projectGlobs.filter((g) => searchValue[g] === true));
    for (const g of pairedLegacySearchGlobs(searchValue, asExcludePatterns(scope.watcher))) candidates.add(g);
    if (candidates.size === 0) continue;
    const { value, removed } = removeExcludePatterns(searchValue, [...candidates]);
    if (removed.length === 0) continue;
    await cfg.update(SEARCH_EXCLUDE_KEY, value, scope.target);
    removals.push({ target: scope.target, scope: excludeScopeLabel(scope.target), keys: removed });
  }
  return removals;
}

/** 撤销一次清理：把键按原作用域写回（通知里的「撤销」按钮） */
async function restoreExcludeRemovals(removals: readonly ExcludeRemoval[]): Promise<void> {
  const cfg = vscode.workspace.getConfiguration();
  for (const { target, keys } of removals) {
    const inspected = cfg.inspect<Record<string, unknown>>(SEARCH_EXCLUDE_KEY);
    const current = target === vscode.ConfigurationTarget.Global ? inspected?.globalValue : inspected?.workspaceValue;
    const merged = mergeExcludePatterns(current ?? undefined, keys);
    await cfg.update(SEARCH_EXCLUDE_KEY, merged.value, target);
  }
}

/** 一次性迁移门控（globalState）：跑过一次就不再打扰 */
const SEARCH_EXCLUDE_CLEANUP_FLAG = 'codeblocks.searchExcludeLegacyCleanup.v1';

/**
 * 清理旧版写进 `search.exclude` 的产物排除项并（首次）给出可撤销通知。
 *
 * 分两次调用：
 *  - 激活早期（工程尚未打开）：靠「两个设置成对」识别，能立刻救回被隐藏的 `map.txt`；
 *  - 工程检测完成后：再按「当前打开工程的精确 glob」补一轮（静默，`notify:false`）。
 * 两次都只在真正删到条目时才写设置，因此重复调用是幂等的、零开销。
 *
 * 通知用 globalState 门控：只提示一次，且**先更新标志再弹窗**——用户关掉通知、
 * 或设置被策略锁定抛错时，不会每次启动都重弹。
 */
async function runSearchExcludeCleanup(opts?: { notify?: boolean }): Promise<void> {
  try {
    const removals = await cleanupLegacySearchExcludes();
    if (removals.length === 0) return;
    const all = removals.flatMap((r) => r.keys);
    outputChannel.info(logT(
      '[Code::Blocks] Removed {0} legacy search exclusion(s) that hid build outputs (e.g. map.txt) from the built-in search: {1}',
      all.length, all.join(', '),
    ));
    if (opts?.notify === false) return;
    if (extContext?.globalState.get<boolean>(SEARCH_EXCLUDE_CLEANUP_FLAG, false)) return;
    await extContext?.globalState.update(SEARCH_EXCLUDE_CLEANUP_FLAG, true);
    const undo = i18n.t('Undo');
    const listing = all.slice(0, 5).join(', ') + (all.length > 5 ? ` (+${all.length - 5})` : '');
    const pick = await vscode.window.showInformationMessage(
      i18n.t('Removed {0} automatically added search exclusion(s) that hid build outputs (e.g. map.txt) from the built-in search: {1}', all.length, listing),
      undo,
    );
    if (pick === undo) {
      await restoreExcludeRemovals(removals);
      outputChannel.info(logT('[Code::Blocks] Restored {0} search exclusion(s)', all.length));
    }
  } catch (e) {
    // 迁移失败不影响任何功能（搜索最多维持原状），但要留痕便于定位（设置被策略锁定等）
    outputChannel.warn(`[Code::Blocks] ${i18n.t('Failed to update user settings: {0}', (e as Error).message)}`);
  }
}

/**
 * 命令 `codeblocks.checkSearchExclusions` —— 逐作用域列出 `search.exclude` 条目，
 * 标出「疑似旧版本自动生成」的项，可一键移除。
 *
 * 只改 `search.exclude`：`files.watcherExclude` 里的同名 glob 是构建期监视防护，保持原样。
 */
async function checkSearchExclusions(): Promise<void> {
  const cfg = vscode.workspace.getConfiguration();
  const searchInsp = cfg.inspect<Record<string, unknown>>(SEARCH_EXCLUDE_KEY);
  const watcherInsp = cfg.inspect<Record<string, unknown>>(WATCHER_EXCLUDE_KEY);
  const projectGlobs = new Set(
    openProjects.length ? collectOutputDirs(openProjects).flatMap((d) => excludeGlobsFor(d)) : [],
  );
  const scopes: Array<{ target: vscode.ConfigurationTarget; search: unknown; watcher: unknown }> = [
    { target: vscode.ConfigurationTarget.Global, search: searchInsp?.globalValue, watcher: watcherInsp?.globalValue },
    { target: vscode.ConfigurationTarget.Workspace, search: searchInsp?.workspaceValue, watcher: watcherInsp?.workspaceValue },
  ];
  type Item = vscode.QuickPickItem & { target?: vscode.ConfigurationTarget; glob?: string };
  const items: Item[] = [];
  for (const scope of scopes) {
    const searchValue = asExcludePatterns(scope.search);
    if (!searchValue) continue;
    const watcherValue = asExcludePatterns(scope.watcher);
    for (const glob of Object.keys(searchValue)) {
      const enabled = searchValue[glob] === true;
      const paired = !!watcherValue && watcherValue[glob] === true;
      const auto = enabled && isLegacyAutoGlob(glob) && (paired || projectGlobs.has(glob));
      items.push({
        label: glob,
        description: enabled ? excludeScopeLabel(scope.target) : excludeScopeLabel(scope.target) + ' — ' + i18n.t('disabled'),
        detail: auto ? i18n.t('Likely added automatically by an older version of this extension') : undefined,
        picked: auto,
        target: auto ? scope.target : undefined,
        glob: auto ? glob : undefined,
      });
    }
  }
  if (items.length === 0) {
    vscode.window.showInformationMessage(i18n.t('No search exclusions are configured: the built-in search can see every workspace file that .gitignore does not ignore'));
    return;
  }
  const picked = await vscode.window.showQuickPick(items, {
    canPickMany: true,
    title: i18n.t('Search exclusions that may hide build outputs'),
    placeHolder: i18n.t('Space to toggle; Enter removes the selected patterns from search.exclude (files.watcherExclude is left untouched)'),
  });
  if (!picked || picked.length === 0) return;
  const byScope = new Map<vscode.ConfigurationTarget, string[]>();
  for (const item of picked) {
    if (item.target === undefined || !item.glob) continue;
    const list = byScope.get(item.target) ?? [];
    list.push(item.glob);
    byScope.set(item.target, list);
  }
  if (byScope.size === 0) {
    vscode.window.showInformationMessage(i18n.t('Nothing was removed (the selected entries were not identified as auto-generated)'));
    return;
  }
  let count = 0;
  for (const [target, globs] of byScope) {
    const current = target === vscode.ConfigurationTarget.Global ? searchInsp?.globalValue : searchInsp?.workspaceValue;
    const { value, removed } = removeExcludePatterns(asExcludePatterns(current), globs);
    if (removed.length === 0) continue;
    await cfg.update(SEARCH_EXCLUDE_KEY, value, target);
    count += removed.length;
  }
  if (count) {
    outputChannel.info(logT('[Code::Blocks] Removed {0} search exclusion(s) on request: {1}', count, [...byScope.values()].flat().join(', ')));
    vscode.window.showInformationMessage(i18n.t('Removed {0} pattern(s) from search.exclude; the built-in search can see them again', count));
  } else {
    vscode.window.showInformationMessage(i18n.t('Nothing was removed'));
  }
}

/**
 * 构建前**自动**把产物目录写入用户设置的 `files.watcherExclude`
 * （默认开启，`codeblocks.build.autoExcludeOutputs` 可关）。
 *
 * 为什么在构建前做：现场实测（RISC-V SDK，56 个单元）构建期会在工程内创建
 * 几十个 `.o`/`.bin`，VS Code 的文件监视会因此反复全工作区枚举：
 * 隔离实验中 `rg.exe` 峰值达 **281**（每个 rg 还带一个 conhost），磁盘与 CPU 同时被吃满；
 * 加上排除后 rg 峰值为 **0**。Code::Blocks 没有监视器，所以同一个工程它只吃 5% CPU。
 *
 * **只写 `files.watcherExclude`**：`search.exclude` 对监视器没有任何作用，
 * 写它只会让内置搜索看不见产物目录里的文件（`map.txt`、生成的 `xcfg.h` 等）。
 *
 * 为什么不弹窗确认：它只向**用户设置**追加 glob（不改源码、不改构建行为，也不进仓库），
 * 属于「保护性增强」；仅首次真正添加时提示一次（带「重载窗口」按钮）。
 */
async function autoExcludeBuildOutputs(opts?: { notify?: boolean }): Promise<void> {
  try {
    if (vscode.workspace.getConfiguration('codeblocks').get<boolean>('build.autoExcludeOutputs', true) === false) return;
    if (openProjects.length === 0) return;
    const dirs = collectOutputDirs(openProjects);
    const globs = dirs.flatMap((d) => excludeGlobsFor(d));
    if (globs.length === 0) return;
    const { added, removed } = await applyWatcherExcludes(globs);
    if (added.length === 0 && removed.length === 0) return;
    if (added.length) {
      outputChannel.info(logT(
        '[Code::Blocks] Auto-excluded {0} build-output glob(s) from file watching to keep the build from flooding the watcher: {1}',
        added.length, added.join(', '),
      ));
    }
    if (removed.length) {
      outputChannel.info(logT(
        '[Code::Blocks] Moved {0} build-output watcher exclusion(s) out of the workspace settings (.vscode/settings.json) into your user settings: {1}',
        removed.length, removed.join(', '),
      ));
    }
    if (!added.length) return; // 只做了工作区清理：无需提示重载
    if (opts?.notify === false) return;
    const reload = i18n.t('Reload Window');
    const pick = await vscode.window.showInformationMessage(
      i18n.t('Excluded build outputs from file watching so the build does not flood VS Code with file events (user settings; the built-in search is not affected; reload the window to apply)'),
      reload,
    );
    if (pick === reload) void vscode.commands.executeCommand('workbench.action.reloadWindow');
  } catch (e) {
    // 自动排除失败不影响构建，但不能静默：设置被策略锁定/只读时，
    // 用户会看到「排除项没生效、构建仍然触发 rg 风暴」，这里留下可定位的日志。
    outputChannel.warn(`[Code::Blocks] ${i18n.t('Failed to update user settings: {0}', (e as Error).message)}`);
  }
}

/**
 * 把构建产物目录写进**用户设置**的 `files.watcherExclude`
 * （命令 `codeblocks.excludeBuildOutputs`）。与构建前自动排除共用同一实现，
 * 区别只在于这里会报错并提示「已排除」。内置搜索（`search.exclude`）不受影响。
 */
async function excludeBuildOutputsFromWatch(): Promise<void> {
  if (openProjects.length === 0) {
    vscode.window.showWarningMessage(i18n.t('Open a Code::Blocks project (.cbp) first'));
    return;
  }
  const dirs = collectOutputDirs(openProjects);
  const globs = dirs.flatMap((d) => excludeGlobsFor(d));
  if (globs.length === 0) {
    vscode.window.showInformationMessage(i18n.t('No build output directory was found in the opened projects'));
    return;
  }
  let added: string[] = [];
  let removed: string[] = [];
  try {
    ({ added, removed } = await applyWatcherExcludes(globs));
  } catch (e) {
    vscode.window.showErrorMessage(i18n.t('Failed to update user settings: {0}', (e as Error).message));
    return;
  }
  if (added.length) {
    outputChannel.info(logT(
      '[Code::Blocks] Added {0} build-output glob(s) to the user settings files.watcherExclude: {1}',
      added.length, added.join(', '),
    ));
  }
  if (removed.length) {
    outputChannel.info(logT(
      '[Code::Blocks] Removed {0} build-output watcher exclusion(s) from the workspace settings (.vscode/settings.json): {1}',
      removed.length, removed.join(', '),
    ));
  }
  if (added.length === 0) {
    vscode.window.showInformationMessage(removed.length
      ? i18n.t('Build outputs are now excluded from file watching in your user settings (cleaned {0} workspace entr(y/ies))', removed.length)
      : i18n.t('Build outputs are already excluded from file watching in your user settings (search.exclude is never touched)'));
    return;
  }
  const reload = i18n.t('Reload Window');
  const pick = await vscode.window.showInformationMessage(
    i18n.t('Excluded {0} build output path(s) from file watching in your user settings (the built-in search is not affected; reload the window for it to take effect)', dirs.length),
    reload,
  );
  if (pick === reload) void vscode.commands.executeCommand('workbench.action.reloadWindow');
}

// ———— 工作区路径守卫（codeblocks.workspace.pathGuard） ————
//
// 背景（实测）：工作区路径含成对 `[ ]` 时，VS Code 的 `PromptFilesLocator` 会把 AI 指令位置
// 拆成「祖先目录 + glob」，于是每次文件变更都用 `rg --files`（无任何 -g 过滤）枚举整个祖先目录。
// 这里只做两件事：把问题说清楚（输出 + 通知），并在用户确认后把 `.github/instructions`、
// `.claude/rules` 两处扫描写进**用户设置**（绝不写工作区 `.vscode/settings.json`）。

/** 本窗口内已提示过的工作区（避免每次触发都弹窗） */
const pathGuardReported = new Set<string>();
const PATH_GUARD_DISMISSED_KEY = 'codeblocks.pathGuard.dismissed';
const PROMPT_SCAN_SETTING_KEY = 'chat.instructionsFilesLocations';

function pathGuardMode(): 'off' | 'prompt' | 'auto' {
  const raw = vscode.workspace.getConfiguration('codeblocks').get<string>('workspace.pathGuard', 'prompt');
  return raw === 'off' || raw === 'auto' ? raw : 'prompt';
}

function pathGuardDismissed(): Set<string> {
  const stored = extContext?.globalState.get<string[]>(PATH_GUARD_DISMISSED_KEY, []) ?? [];
  return new Set(Array.isArray(stored) ? stored : []);
}

async function dismissPathGuard(workspace: string): Promise<void> {
  const key = workspace.toLowerCase();
  const next = [...pathGuardDismissed()];
  if (!next.includes(key)) next.push(key);
  await extContext?.globalState.update(PATH_GUARD_DISMISSED_KEY, next.slice(-50));
}

/**
 * 把两处 AI 指令扫描写入**用户设置**（幂等）。
 * 返回本次新关闭的条目，以及"写入后仍然生效"的条目（工作区级同名条目会覆盖用户级）。
 */
async function applyPromptScanLocations(): Promise<{ changed: string[]; stillEnabled: string[] }> {
  const readEffective = (): string[] => {
    const effective = vscode.workspace.getConfiguration().get<Record<string, unknown>>(PROMPT_SCAN_SETTING_KEY) ?? {};
    return PROMPT_SCAN_LOCATIONS.filter((loc) => effective[loc] !== false);
  };
  const cfg = vscode.workspace.getConfiguration();
  const merged = mergePromptScanLocations(cfg.inspect<Record<string, unknown>>(PROMPT_SCAN_SETTING_KEY)?.globalValue);
  if (merged.changed.length === 0) return { changed: [], stillEnabled: readEffective() };
  await cfg.update(PROMPT_SCAN_SETTING_KEY, merged.value, vscode.ConfigurationTarget.Global);
  return { changed: merged.changed, stillEnabled: readEffective() };
}

/** 检查所有工作区目录，输出报告并在需要时提示用户 */
async function reportWorkspacePathGuard(reason: 'activate' | 'folders' | 'config' | 'manual'): Promise<void> {
  const mode = pathGuardMode();
  if (mode === 'off' && reason !== 'manual') return;
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    if (reason === 'manual') vscode.window.showInformationMessage(i18n.t('Open a workspace folder first'));
    return;
  }
  const dismissed = pathGuardDismissed();
  let reported = false;
  for (const folder of folders) {
    const workspace = folder.uri.fsPath;
    const key = workspace.toLowerCase();
    const analysis = analyzeWorkspacePath(workspace);
    if (analysis.ok) {
      if (reason === 'manual') {
        outputChannel.info(logT('Workspace path looks fine: no glob metacharacters found ({0})', workspace));
        vscode.window.showInformationMessage(i18n.t('Workspace path looks fine: no glob metacharacters found'));
      }
      continue;
    }
    // 已经关闭两处扫描（用户点过 Disable / auto 已写入 / 手动改过设置）：
    // 自动流程不再打扰；手动命令仍给完整报告。重载窗口后 pathGuardReported 会重置，
    // 因此必须按"有效配置"判断，否则每次打开都会重复提示。
    const alreadyClosed = arePromptScanLocationsDisabled(
      vscode.workspace.getConfiguration().get<Record<string, unknown>>(PROMPT_SCAN_SETTING_KEY),
    );
    if (alreadyClosed && reason !== 'manual') continue;
    // auto 模式是用户的显式选择：即使之前点过「不再提示」也要执行修复
    if (reason !== 'manual' && (pathGuardReported.has(key) || (mode !== 'auto' && dismissed.has(key)))) continue;
    pathGuardReported.add(key);
    reported = true;

    const count = countFilesCapped(analysis.searchRoot);
    const countText = count.missing ? '0' : String(count.count);
    const segments = analysis.offending.map((hit) => `"${hit.segment}" (${hit.kind})`).join(', ');
    outputChannel.warn(logT('[Code::Blocks] Workspace path contains glob metacharacter(s): {0}', segments));
    outputChannel.warn(logT('  Workspace: {0}', workspace));
    outputChannel.warn(logT('  VS Code truncates the AI instruction search root to: {0} ({1} file(s){2})', analysis.searchRoot, countText, count.capped ? '+' : ''));
    if (analysis.filePattern) {
      outputChannel.warn(logT('  filePattern: {0} (matched in JavaScript, so ripgrep runs without any -g filter)', analysis.filePattern));
    }
    outputChannel.warn(logT('  Impact: every file change under that folder re-runs rg --files over the whole tree, which inflates the Code.exe process group and pushes CPU to 100% during builds'));
    outputChannel.warn(logT('  Fix: rename the offending folder so it contains no [ ] { } * ?, or disable the two scan locations in user settings'));
    outputChannel.warn(logT('  To revert: set chat.instructionsFilesLocations back to {0}', '{ ".github/instructions": true, ".claude/rules": true }'));
    if (reason === 'manual') outputChannel.show(true);

    if (alreadyClosed) {
      // 修复已生效：只报告，不再弹修复提示（避免每次打开/重载都打扰）
      vscode.window.showInformationMessage(i18n.t('Those two scan locations are already disabled in your user settings'));
      continue;
    }

    let applied: string[] = [];
    let applyError: string | undefined;
    if (mode === 'auto') {
      try {
        const result = await applyPromptScanLocations();
        applied = result.changed;
        if (applied.length) {
          outputChannel.info(logT('[Code::Blocks] Disabled {0} AI instruction scan location(s) in USER settings: {1} (takes effect immediately)', applied.length, applied.join(', ')));
        }
        if (result.stillEnabled.length) {
          outputChannel.warn(logT('  A workspace-level chat.instructionsFilesLocations still enables {0}; remove those entries for the fix to take effect', result.stillEnabled.join(', ')));
        }
      } catch (e) {
        applyError = (e as Error).message;
        outputChannel.warn(`[Code::Blocks] ${i18n.t('Failed to update user settings: {0}', applyError)}`);
      }
    }

    const boxes = applied.length
      ? [i18n.t('Copy diagnostics'), i18n.t("Don't show again")]
      : [i18n.t('Disable those two scan locations'), i18n.t('Copy diagnostics'), i18n.t("Don't show again")];
    const message = i18n.t('Workspace path contains glob metacharacter(s) ([ ] { } * ?). VS Code will enumerate {0} on every file change, which can push CPU to 100% during builds', analysis.searchRoot);
    const pick = applied.length
      ? await vscode.window.showInformationMessage(i18n.t('Disabled .github/instructions and .claude/rules scanning in your user settings (chat.instructionsFilesLocations); takes effect immediately, set both back to true to restore'), ...boxes)
      : applyError !== undefined
        ? await vscode.window.showErrorMessage(i18n.t('Failed to update user settings: {0}', applyError))
        : mode === 'auto'
          ? await vscode.window.showInformationMessage(i18n.t('Those two scan locations are already disabled in your user settings'), ...boxes)
          : await vscode.window.showWarningMessage(message, { modal: false, detail: i18n.t('Detected in: {0}', segments) }, ...boxes);
    if (pick === i18n.t('Copy diagnostics')) {
      await vscode.env.clipboard.writeText([
        `workspace: ${workspace}`,
        `offending: ${segments}`,
        `searchRoot: ${analysis.searchRoot}`,
        `filePattern: ${analysis.filePattern ?? '(none)'}`,
        `files: ${countText}`,
      ].join('\n'));
      vscode.window.showInformationMessage(i18n.t('Diagnostics copied to the clipboard'));
    } else if (pick === i18n.t('Disable those two scan locations')) {
      try {
        const result = await applyPromptScanLocations();
        if (result.changed.length) {
          outputChannel.info(logT('[Code::Blocks] Disabled {0} AI instruction scan location(s) in USER settings: {1} (takes effect immediately)', result.changed.length, result.changed.join(', ')));
          vscode.window.showInformationMessage(i18n.t('Disabled .github/instructions and .claude/rules scanning in your user settings (chat.instructionsFilesLocations); takes effect immediately, set both back to true to restore'));
        } else {
          vscode.window.showInformationMessage(i18n.t('Those two scan locations are already disabled in your user settings'));
        }
        if (result.stillEnabled.length) {
          outputChannel.warn(logT('  A workspace-level chat.instructionsFilesLocations still enables {0}; remove those entries for the fix to take effect', result.stillEnabled.join(', ')));
        }
      } catch (e) {
        outputChannel.warn(`[Code::Blocks] ${i18n.t('Failed to update user settings: {0}', (e as Error).message)}`);
        vscode.window.showErrorMessage(i18n.t('Failed to update user settings: {0}', (e as Error).message));
      }
    } else if (pick === i18n.t("Don't show again")) {
      await dismissPathGuard(workspace);
    }
  }
  if (reason === 'manual' && !reported && folders.length > 0) {
    outputChannel.show(true);
  }
}

async function showWorkspaceScanReport(): Promise<void> {
  const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  const startedAt = Date.now();
  const files = await findProjectFiles(true);
  const scanMs = Date.now() - startedAt;
  const rgCount = await countRipgrepProcesses();
  // 3 秒采样 rg 峰值：区分「一次性扫描」与「持续风暴」（构建期进程暴增的常见真因）
  let rgPeak = rgCount;
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const n = await countRipgrepProcesses();
    if (n > rgPeak) rgPeak = n;
  }
  const mode = detectAutoOpenMode();
  const threshold = detectAutoOpenThreshold();
  const lines: string[] = [];
  lines.push(logT('[Code::Blocks] Workspace scan diagnostics report'));
  lines.push(logT('  Workspace root(s) ({0}): {1}', roots.length, roots.join(logT(' | ')) || logT('(none)')));
  lines.push(i18n.t('  Project files detected: {0} (.cbp/.workspace; a single findFiles with heavy-directory exclusion)', files.length));
  lines.push(i18n.t('  Duration of this full scan: {0}ms', scanMs));
  lines.push(i18n.t('  Current rg (ripgrep) process count: {0}', rgCount));
  lines.push(i18n.t('  rg (ripgrep) peak over a 3s sample: {0}', rgPeak));
  if (rgPeak >= 10) {
    lines.push(
      i18n.t('  Note: ripgrep processes keep piling up — some extension is re-enumerating the whole workspace (workspace.findFiles) on every file change,') +
        i18n.t('during a build each object/bin file triggers another full scan, which is what makes Task Manager show hundreds of rg.exe/conhost.exe and pushes CPU to 100%.'),
    );
    lines.push(
      i18n.t('Disable the offending extension for this workspace (typical culprits: search-history / whole-workspace regex-search / AI workspace indexing), or run the repro script release/repro-rg-storm.ps1 to bisect.'),
    );
  }
  lines.push(i18n.t('  Auto-open mode: {0} (threshold {1})', mode, threshold));
  lines.push(i18n.t('  Opened projects: {0}; pending: {1}', openProjects.length, pendingCbpFiles.length));
  const projectDirs = [...new Set(files.map((f) => path.dirname(f)))];
  lines.push(logT('  Project directories: {0} (common parent: {1})', projectDirs.length, commonParentDir(projectDirs) || logT('(none)')));
  if (projectDirs.length > 1) {
    lines.push(
      i18n.t('  Note: {0} project(s) are spread across several directories (multiple projects under one parent) —', projectDirs.length) +
        i18n.t('Consider using a single project directory as the workspace: workspace-level scan cost grows with the number of files in the directory, and stacking many projects under one parent noticeably slows the machine during builds.'),
    );
  }
  const sameDirMulti = files.length > projectDirs.length;
  if (sameDirMulti) {
    lines.push(i18n.t('  Note: several project files share the same directory; the detection list shows all of them at once.'));
  }
  if (scanMs > 3000) {
    lines.push(i18n.t('  Note: a single scan took over 3s — common causes: slow disk / network drive / antivirus real-time scanning; consider adding the project directory to your antivirus exclusions.'));
  }
  if (rgCount > 4) {
    lines.push(i18n.t('  Note: {0} ripgrep process(es) are running (possibly from another extension scanning the whole workspace).', rgCount));
  }
  if (openProjects.length > threshold) {
    lines.push(i18n.t('  Note: {0} opened project(s) exceed the threshold of {1}; clangd/symbol indexing multiplies accordingly — consider opening fewer projects at once.', openProjects.length, threshold));
  }
  outputChannel?.info(lines.join('\n'));
  vscode.window.showInformationMessage(i18n.t('Workspace scan diagnostics: {0} project(s), scan took {1}ms (see the Code::Blocks output channel)', files.length, scanMs));
}

/** 工作区项目选择项（扩展 QuickPickItem，携带 filename） */
interface WorkspaceProjectPickItem extends vscode.QuickPickItem {
  filename: string;
}

/** 扫描工作区所有 .cbp/.workspace，多选打开（已打开则设为活动工程） */
async function scanAndOpenWorkspaceProjects(): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    vscode.window.showWarningMessage(i18n.t('Open a workspace folder first'));
    return;
  }
  const files = await findProjectFiles(true);
  if (files.length === 0) {
    vscode.window.showInformationMessage(i18n.t('No .cbp / .workspace projects detected in the workspace'));
    return;
  }
  const openSet = new Set(openProjects.map((p) => p.filename));
  const items: WorkspaceProjectPickItem[] = files.map((f) => {
    const isOpen = openSet.has(f);
    return {
      label: `${isOpen ? '$(circle-filled)' : '$(circle-outline)'} ${path.basename(path.dirname(f))}/${path.basename(f)}`,
      description: isOpen ? i18n.t('Opened') : '',
      detail: f,
      picked: !isOpen,
      filename: f,
    };
  });
  const picked = await vscode.window.showQuickPick(items, {
    title: i18n.t('{0} Code::Blocks project(s) detected', files.length),
    placeHolder: i18n.t('Enter to open, Space to toggle, Esc to skip'),
    canPickMany: true,
  });
  if (!picked || picked.length === 0) return;
  for (const p of picked) {
    const f = p.filename;
    if (openSet.has(f)) {
      // 已打开：设为活动工程（不重复打开）
      const proj = openProjects.find((x) => x.filename === f);
      if (proj) setActiveProject(proj, { persist: true });
    } else {
      await openProject(f);
    }
  }
  updateCbpStatusBar();
}

/**
 * 扫描工作区所有项目文件（.cbp + .workspace）。
 *
 * 性能要点（对齐"构建期进程暴增"修复）：
 *  - **一次** findFiles 取代历史上的两次（每次事件少起 1 个 ripgrep 进程）；
 *  - exclude 排除 Output/obj/bin 等重目录（显式传 exclude 会覆盖 files.exclude，故把 .git/.svn/.hg/CVS 等默认项写回）；
 *  - 30s 结果缓存 + 单飞：同一时刻只允许一个全量扫描在跑；
 *  - 结果按路径排序，保证 UI 列表顺序稳定。
 * @param force 忽略缓存强制扫描（激活期、工作区变化、诊断命令、手动"检测工作区项目"）
 */
async function findProjectFiles(force = false): Promise<string[]> {
  const now = Date.now();
  if (!force && projectScanCacheAt > 0 && now - projectScanCacheAt < PROJECT_SCAN_TTL_MS) {
    return [...projectScanCache];
  }
  if (projectScanInFlight) return projectScanInFlight;
  const startedAt = Date.now();
  projectScanInFlight = (async () => {
    try {
      const hits = await vscode.workspace.findFiles('**/*.{cbp,workspace}', PROJECT_SCAN_EXCLUDE, PROJECT_SCAN_MAX_RESULTS);
      const files = [...new Set(hits.map((u) => u.fsPath))].sort((a, b) => a.localeCompare(b));
      projectScanCache = files;
      projectScanCacheAt = Date.now();
      return files;
    } finally {
      projectScanInFlight = undefined;
    }
  })();
  const files = await projectScanInFlight;
  outputChannel?.debug(
    logT('[Code::Blocks] Workspace scan: {0} project file(s) found in {1}ms (heavy directories such as Output/obj/bin/node_modules excluded)', files.length, Date.now() - startedAt),
  );
  return [...files];
}

/** 全量扫描后同步已知工程集合（激活、工作区变化、诊断命令使用） */
function syncKnownProjectFiles(files: string[]): void {
  knownProjectFiles = new Set(files.map((f) => normPath(f)));
}

/** 使工程扫描缓存失效（工程文件增删后由事件路径调用） */
function invalidateProjectScanCache(): void {
  projectScanCacheAt = 0;
}

/** 待打开列表里登记一个工程文件（去重；归一化比较，Windows 大小写不敏感） */
function addPendingProjectFile(file: string): void {
  const key = normPath(file);
  if (openProjects.some((p) => normPath(p.filename) === key)) return;
  if (pendingCbpFiles.some((f) => normPath(f) === key)) return;
  pendingCbpFiles = [...pendingCbpFiles, file];
}

/** 从待打开列表移除一个工程文件 */
function removePendingProjectFile(file: string): void {
  const key = normPath(file);
  pendingCbpFiles = pendingCbpFiles.filter((f) => normPath(f) !== key);
}

/** 自动打开模式（设置 codeblocks.detect.autoOpen：all=多选/all 语义、single=仅单个、off=不自动打开） */
function detectAutoOpenMode(): 'all' | 'single' | 'off' {
  const raw = vscode.workspace.getConfiguration('codeblocks').get<string>('detect.autoOpen', 'all');
  return raw === 'single' || raw === 'off' ? raw : 'all';
}

/** 自动弹多选的工程数阈值（设置 codeblocks.detect.autoOpenThreshold，钳制 1–1000，默认 20） */
function detectAutoOpenThreshold(): number {
  const raw = vscode.workspace.getConfiguration('codeblocks').get<number>('detect.autoOpenThreshold', 20);
  return Number.isFinite(raw) ? Math.max(1, Math.min(1000, raw)) : 20;
}

/** .cbp 新建：增量登记（不触发全量扫描）；必要时沿用"唯一工程自动打开"行为 */
function handleProjectFileCreated(uri: vscode.Uri): void {
  const file = uri.fsPath;
  const key = normPath(file);
  // 原子保存（写临时文件后 rename）只会产生 create：已打开的工程按"外部修改"处理。
  // 同时恢复增量登记——rename 覆盖可能先触发 delete 事件把该文件移出 knownProjectFiles。
  if (openProjects.some((p) => normPath(p.filename) === key)) {
    knownProjectFiles.add(key);
    scheduleExternalChangeCheck(file);
    return;
  }
  const wasKnown = knownProjectFiles.has(key);
  knownProjectFiles.add(key);
  invalidateProjectScanCache();
  addPendingProjectFile(file);
  updateCbpStatusBar();
  if (!wasKnown) {
    outputChannel?.debug(logT('[Code::Blocks] New project file detected: {0} (registered incrementally; no workspace scan was triggered)', file));
  }
  if (openProjects.length > 0) return;
  const mode = detectAutoOpenMode();
  if (mode === 'off') return;
  // 仅有这一个工程且尚未打开 → 保持"自动打开唯一工程"的既有体验
  const notOpen = [...knownProjectFiles].filter((f) => !openProjects.some((p) => normPath(p.filename) === f));
  if (notOpen.length !== 1) return;
  const only = pendingCbpFiles.find((f) => normPath(f) === notOpen[0]) ?? file;
  void openProject(only).then(() => {
    removePendingProjectFile(only);
    updateCbpStatusBar();
  });
}

/** .cbp 变更：只处理已打开的工程（未打开的工程无需重载，也不会触发工作区扫描） */
function handleProjectFileChanged(uri: vscode.Uri): void {
  const file = uri.fsPath;
  const opened = openProjects.some((p) => normPath(p.filename) === normPath(file));
  outputChannel?.info(logT('[Code::Blocks] .cbp change event: {0} (opened={1})', file, opened));
  if (!opened) return;
  scheduleExternalChangeCheck(file);
}

/** .cbp 删除：增量移除（不触发全量扫描）；已打开的工程仅提示，不自动关闭 */
function handleProjectFileDeleted(uri: vscode.Uri): void {
  const file = uri.fsPath;
  const key = normPath(file);
  // 原子保存（临时文件 rename 覆盖）可能先报 delete：文件仍在则按"外部修改"处理，
  // 避免把已打开工程误判为"已删除"并丢增量登记（Windows 上 ReadDirectoryChangesW 常见）。
  if (fs.existsSync(file)) {
    if (openProjects.some((p) => normPath(p.filename) === key)) scheduleExternalChangeCheck(file);
    return;
  }
  const wasKnown = knownProjectFiles.delete(key);
  invalidateProjectScanCache();
  removePendingProjectFile(file);
  updateCbpStatusBar();
  const opened = openProjects.find((p) => normPath(p.filename) === key);
  if (opened) {
    outputChannel?.info(logT('[Code::Blocks] Project file deleted: {0} (it stays in the opened list and can be removed manually)', file));
  } else if (wasKnown) {
    outputChannel?.debug(logT('[Code::Blocks] Removed a project file that no longer exists: {0}', file));
  }
}

// ———— 外部修改检测与重载（对齐 ProjectManagerUI::CheckForExternallyModifiedProjects，projectmanagerui.cpp） ————

/** 外部修改处理模式（设置 codeblocks.detect.checkExternalChanges：off / prompt / auto） */
function detectExternalChangeMode(): 'off' | 'prompt' | 'auto' {
  const raw = vscode.workspace.getConfiguration('codeblocks').get<string>('detect.checkExternalChanges', 'prompt');
  return raw === 'off' || raw === 'auto' ? raw : 'prompt';
}

/** 等待用户决定的工程（normPath 键）；去抖后统一处理，一次保存只问一次 */
const pendingExternalChanges = new Set<string>();
/** 每个工程的去抖计时器 */
const externalChangeTimers = new Map<string, ReturnType<typeof setTimeout>>();
/**
 * 同一时刻只跑一个询问循环（模态弹窗不能并发）。
 * 必须用**先置位**的布尔守卫：若用 `promise` 作守卫，并在循环体内同步完成（如构建中直接 return），
 * finally 会在赋值前把守卫清空，赋值随后又写回一个已完成的 promise ⇒ 之后所有检测被永久吞掉。
 */
let externalChangeRunning = false;

/** 文件事件 → 去抖后检查（编辑器一次保存常连发多个 change 事件） */
function scheduleExternalChangeCheck(file: string, delayMs = 200): void {
  const key = normPath(file);
  const prev = externalChangeTimers.get(key);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    externalChangeTimers.delete(key);
    queueExternalChange(file);
  }, delayMs);
  timer.unref?.();
  externalChangeTimers.set(key, timer);
}

/** 把一个确实被外部改过、且处于打开状态的工程放进待询问队列 */
function queueExternalChange(file: string): void {
  if (detectExternalChangeMode() === 'off') return;
  const project = openProjects.find((p) => normPath(p.filename) === normPath(file));
  if (!project) {
    outputChannel?.debug(logT('[Code::Blocks] External change ignored (project is not open): {0}', file));
    return;
  }
  // <Option check_files="0">：工程显式关闭外部修改检测（对齐 CB cbProject::GetCheckForExternallyModifiedFiles）
  if (project.checkForExternallyModifiedFiles === false) {
    outputChannel?.debug(logT('[Code::Blocks] External change ignored (check_files=0): {0}', file));
    return;
  }
  const changed = projectChangeTracker.hasChanged(project.filename);
  outputChannel?.info(logT(
    '[Code::Blocks] External change check: {0} (mode={1}, tracked={2}, changed={3})',
    file,
    detectExternalChangeMode(),
    projectChangeTracker.isTracked(project.filename),
    changed,
  ));
  if (!changed) return;
  outputChannel?.info(logT('[Code::Blocks] External change detected: {0} (mode={1})', project.filename, detectExternalChangeMode()));
  pendingExternalChanges.add(normPath(project.filename));
  drainExternalChanges();
}

/** 窗口重新获得焦点：检查全部已打开工程（对齐 Code::Blocks 的应用激活时检查） */
function checkExternallyModifiedProjects(): void {
  if (detectExternalChangeMode() === 'off') return;
  let changedCount = 0;
  for (const p of [...openProjects]) {
    if (p.checkForExternallyModifiedFiles === false) continue;
    if (projectChangeTracker.hasChanged(p.filename)) {
      pendingExternalChanges.add(normPath(p.filename));
      changedCount++;
    }
  }
  if (changedCount) {
    outputChannel?.info(logT('[Code::Blocks] Window focus check found {0} externally modified project(s)', changedCount));
  } else {
    outputChannel?.debug(logT('[Code::Blocks] Window focus check: no external project changes ({0} open)', openProjects.length));
  }
  if (!pendingExternalChanges.size) return;
  drainExternalChanges();
}

/** 串行处理待询问队列；构建中不打扰（签名保留 ⇒ 下次获得焦点时会再问） */
function drainExternalChanges(): void {
  if (externalChangeRunning) return;
  externalChangeRunning = true;
  void (async () => {
    try {
      while (pendingExternalChanges.size) {
        if (buildInProgress) return;
        const key = [...pendingExternalChanges][0];
        pendingExternalChanges.delete(key);
        const project = openProjects.find((p) => normPath(p.filename) === key);
        if (!project || project.checkForExternallyModifiedFiles === false
          || !projectChangeTracker.hasChanged(project.filename)) continue;
        const mode = detectExternalChangeMode();
        if (mode === 'off') return;
        if (mode === 'auto') {
          await reloadProjectFromDisk(project.filename, { notify: true });
          continue;
        }
        const hasMore = pendingExternalChanges.size > 0;
        const reload = i18n.t('Reload');
        const reloadAll = i18n.t('Reload All');
        const ignore = i18n.t('Ignore');
        outputChannel?.info(logT('[Code::Blocks] Asking to reload externally modified project: {0}', project.filename));
        const answer = await vscode.window.showWarningMessage(
          i18n.t('Project "{0}" was modified on disk. Reload it? (targets and files are re-read)', project.title),
          { modal: true },
          ...(hasMore ? [reload, reloadAll, ignore] : [reload, ignore]),
        );
        outputChannel?.debug(logT('[Code::Blocks] External change answer: {0}', answer ?? 'dismissed'));
        if (answer === reload || answer === reloadAll) {
          const ok = await reloadProjectFromDisk(project.filename);
          if (ok && answer === reloadAll) {
            for (const rest of [...pendingExternalChanges]) {
              pendingExternalChanges.delete(rest);
              const other = openProjects.find((p) => normPath(p.filename) === rest);
              if (other && projectChangeTracker.hasChanged(other.filename)) await reloadProjectFromDisk(other.filename);
            }
          }
        } else if (answer === ignore) {
          // 等价 Code::Blocks 的 prj->Touch()：只更新基准，下次再改才再问
          projectChangeTracker.remember(project.filename);
          outputChannel?.info(logT('[Code::Blocks] Ignored external changes to the project file: {0}', project.filename));
        } else {
          // 关闭/ESC：本轮不再打扰，签名保留 ⇒ 下次获得焦点时重新询问
          pendingExternalChanges.clear();
          return;
        }
      }
    } catch (e) {
      // 兜底：弹窗/重载链路的意外异常不应变成未处理的 Promise 拒绝（扩展宿主会弹全局错误）
      outputChannel?.warn(`[Code::Blocks] ${(e as Error)?.message ?? String(e)}`);
    } finally {
      externalChangeRunning = false;
    }
  })();
}

// ———— `.workspace` 外部修改检测（G1，对齐 CB CheckForExternallyModifiedProjects 的工作区侧） ————

/** 等待用户决定的工作区（当前只可能有一个打开的 .workspace） */
const pendingWorkspaceChanges = new Set<string>();
/** 工作区去抖计时器 */
const workspaceChangeTimers = new Map<string, ReturnType<typeof setTimeout>>();
let workspaceChangeRunning = false;

/** 工作区文件事件 → 去抖后检查 */
function scheduleWorkspaceChangeCheck(file: string, delayMs = 200): void {
  const key = normPath(file);
  const prev = workspaceChangeTimers.get(key);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    workspaceChangeTimers.delete(key);
    queueWorkspaceChange(file);
  }, delayMs);
  timer.unref?.();
  workspaceChangeTimers.set(key, timer);
}

/** 把一个确实被外部改过、且仍是当前工作区的文件放进待询问队列 */
function queueWorkspaceChange(file: string): void {
  if (detectExternalChangeMode() === 'off') return;
  if (!openedWorkspaceFile || normPath(file) !== normPath(openedWorkspaceFile)) return;
  if (!workspaceChangeTracker.hasChanged(file)) return;
  pendingWorkspaceChanges.add(normPath(file));
  drainWorkspaceChanges();
}

/** 窗口重新获得焦点：检查当前工作区（对齐 CB 的应用激活时检查） */
function checkExternallyModifiedWorkspace(): void {
  if (detectExternalChangeMode() === 'off' || !openedWorkspaceFile) return;
  if (!workspaceChangeTracker.hasChanged(openedWorkspaceFile)) return;
  pendingWorkspaceChanges.add(normPath(openedWorkspaceFile));
  drainWorkspaceChanges();
}

/** 清空工作区状态（关闭工作区 / 最后一个工程关闭） */
function clearWorkspaceState(): void {
  openedWorkspaceFile = undefined;
  workspaceDeps = {};
  workspaceChangeTracker.clear();
  pendingWorkspaceChanges.clear();
  for (const timer of workspaceChangeTimers.values()) clearTimeout(timer);
  workspaceChangeTimers.clear();
  void extContext?.workspaceState.update('codeblocks.openedWorkspace', undefined);
}

/**
 * 从磁盘重新解析工作区并刷新依赖/工程集合。
 * 只重载磁盘签名变化的工程；未变化的保留当前模型与目标选择。
 */
async function reloadWorkspaceFromDisk(filename: string): Promise<boolean> {
  try {
    const ws = new WorkspaceParser().parse(filename);
    const nextDeps: Record<string, string[]> = {};
    for (const [proj, deps] of Object.entries(ws.dependencies)) {
      nextDeps[path.join(ws.basePath, proj)] = deps.map((d) => path.join(ws.basePath, d));
    }
    workspaceDeps = nextDeps;

    for (const rel of ws.projectPaths) {
      const abs = path.join(ws.basePath, rel);
      const open = openProjects.find((p) => normPath(p.filename) === normPath(abs));
      try {
        if (!open) await openProject(abs);
        else if (projectChangeTracker.hasChanged(abs)) await reloadProjectFromDisk(abs);
      } catch (err) {
        outputChannel.warn(logT('[Code::Blocks] Failed to reload workspace project {0}: {1}', abs, (err as Error).message));
      }
    }

    if (ws.activeProject) {
      const activeAbs = path.join(ws.basePath, ws.activeProject);
      const nextActive = openProjects.find((p) => normPath(p.filename) === normPath(activeAbs));
      if (nextActive) setActiveProject(nextActive, { persist: true });
    }

    workspaceChangeTracker.remember(filename);
    projectTreeProvider?.setProjects(openProjects);
    projectTreeProvider?.setActiveProject(activeProject);
    analysisTreeProvider?.refresh();
    markFallbackIndexDirty();
    refreshStatusBars();
    projectSearch?.provider.notifyContextChanged();
    outputChannel.info(logT('[Code::Blocks] Workspace reloaded from disk: {0}', path.basename(filename)));
    return true;
  } catch (err) {
    // 外部工具写到一半/XML 损坏：保留旧状态，并把当前磁盘状态记为基准，避免焦点切换反复报错
    workspaceChangeTracker.remember(filename);
    vscode.window.showErrorMessage(i18n.t('Failed to reload the workspace from disk: {0}', (err as Error).message));
    return false;
  }
}

/** 串行处理工作区询问；构建中不打扰（下次获得焦点时再问） */
function drainWorkspaceChanges(): void {
  if (workspaceChangeRunning) return;
  workspaceChangeRunning = true;
  void (async () => {
    try {
      while (pendingWorkspaceChanges.size) {
        if (buildInProgress) return;
        const key = [...pendingWorkspaceChanges][0];
        pendingWorkspaceChanges.delete(key);
        const file = openedWorkspaceFile;
        if (!file || normPath(file) !== key || !workspaceChangeTracker.hasChanged(file)) continue;
        const mode = detectExternalChangeMode();
        if (mode === 'off') return;
        if (mode === 'auto') {
          await reloadWorkspaceFromDisk(file);
          continue;
        }
        const reload = i18n.t('Reload');
        const ignore = i18n.t('Ignore');
        const answer = await vscode.window.showWarningMessage(
          i18n.t('Workspace "{0}" was modified on disk. Reload it? (project list and dependencies are re-read)', path.basename(file)),
          { modal: true },
          reload,
          ignore,
        );
        if (answer === reload) {
          await reloadWorkspaceFromDisk(file);
        } else if (answer === ignore) {
          workspaceChangeTracker.remember(file);
          outputChannel.info(logT('[Code::Blocks] Ignored external changes to the workspace file: {0}', file));
        } else {
          // 关闭/ESC：本轮不再打扰，签名保留 ⇒ 下次获得焦点时重新询问
          pendingWorkspaceChanges.clear();
          return;
        }
      }
    } catch (e) {
      outputChannel.warn(`[Code::Blocks] ${(e as Error)?.message ?? String(e)}`);
    } finally {
      workspaceChangeRunning = false;
    }
  })();
}

/**
 * 从磁盘重新解析并替换已打开的工程 —— 对齐 ProjectManager::ReloadProject（projectmanager.cpp:301）：
 * 保持工程在列表中的位置、活动工程与选中目标；工程属性面板若开着则关闭（避免旧模型保存覆盖外部改动）。
 */
async function reloadProjectFromDisk(filename: string, opts: { notify?: boolean } = {}): Promise<boolean> {
  const key = normPath(filename);
  const idx = openProjects.findIndex((p) => normPath(p.filename) === key);
  if (idx === -1) return false;
  const previous = openProjects[idx];
  const previousTarget = getSelectedTarget(previous);
  const wasActive = normPath(activeProject?.filename ?? '') === key;
  try {
    const project = new ProjectParser().parse(previous.filename);
    applyGeneratedFiles(project, getCompiler);
    projectChangeTracker.remember(project.filename);
    openProjects[idx] = project;

    ProjectPropertiesPanel.closeFor(previous);
    BuildOptionsPanel.closeFor(previous);

    if (wasActive || !activeProject) activeProject = project;
    // 选中目标沿用（含虚拟目标；目标已删除/改名则回退首个支持当前平台的目标）
    const previousTargetStillExists = !!previousTarget
      && (project.buildTargets.some((t) => t.title === previousTarget) || project.virtualTargets.some((v) => v.title === previousTarget));
    if (previousTargetStillExists) {
      setSelectedTarget(project, previousTarget!);
    } else {
      const titles = project.buildTargets.filter((t) => supportsCurrentPlatform(t.platforms)).map((t) => t.title);
      if (titles.length) setSelectedTarget(project, titles[0]);
      else if (previousTarget) {
        selectedTargets.delete(project.filename);
        persistSelectedTargets();
      }
    }

    invalidateOwnerIndex();
    projectTreeProvider?.setProjects(openProjects);
    projectTreeProvider?.setActiveProject(activeProject);
    analysisTreeProvider?.refresh();
    markFallbackIndexDirty();
    refreshStatusBars();
    void autoExcludeBuildOutputs({ notify: false });
    // 文件/目标可能新增或删除 → 重新生成编译数据库并让 clangd 重新加载
    restartClangdReason = 'project';
    void generateClangdForWorkspace();
    outputChannel.info(logT('[Code::Blocks] Project reloaded from disk: {0}', project.title));
    if (opts.notify) vscode.window.setStatusBarMessage(i18n.t('Project "{0}" reloaded from disk', project.title), 4000);
    return true;
  } catch (err) {
    // 外部工具写到一半/XML 损坏：保留旧模型；同时把当前磁盘状态记为基准，
    // 避免每次窗口获得焦点都重复报错（文件修好后 mtime/size 会再变化 ⇒ 仍会重新询问）。
    projectChangeTracker.remember(previous.filename);
    vscode.window.showErrorMessage(i18n.t('Failed to reload the project from disk: {0}', (err as Error).message));
    return false;
  }
}

/** 选择编译器（内置模板 + 探测到的实际编译器），返回编译器 ID */
async function pickCompiler(): Promise<string | undefined> {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  const defaultId = cfg.get<string>('compilerId', 'gcc');
  const masterPath = cfg.get<string>('masterPath', '');

  // P4：改为异步并行探测（同步实现实测可达 0.3–1.5s 阻塞窗口，向导第 4 步会明显卡顿）。
  // 优先用跨会话缓存预填（与状态栏「选择编译器」共用同一缓存）；首启无缓存时
  // await 一次异步探测（约 0.25s，期间 UI 不冻结）；有缓存时后台异步刷新不阻塞向导。
  let detected: DetectedCompiler[] = [];
  const cached = loadDetectCache();
  if (cached && cached.masterPath === masterPath && Array.isArray(cached.list)) {
    detected = cached.list;
    void detectAllCompilersAsync(masterPath)
      .then((list) => {
        try { saveDetectCache(masterPath, list); } catch { /* 非关键 */ }
      })
      .catch(() => { /* 探测失败：保留缓存列表 */ });
  } else {
    try {
      detected = await detectAllCompilersAsync(masterPath);
      saveDetectCache(masterPath, detected);
    } catch {
      detected = [];
    }
  }

  const seen = new Set<string>();
  const items: { label: string; description?: string }[] = [];
  const push = (id: string, description?: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    items.push({ label: id, description });
  };

  // 内置模板优先（gcc / clang；MSVC 仅 Windows 平台）
  push('gcc', defaultId === 'gcc' ? i18n.t('Default') : undefined);
  push('clang', defaultId === 'clang' ? i18n.t('Default') : undefined);
  if (process.platform === 'win32') {
    push('msvc17');
  }
  // 探测到的（去重；MSVC id 统一映射到 msvc17，与 options_msvc17.xml 对齐）
  for (const d of detected) {
    const id = d.id === 'msvc' ? 'msvc17' : d.id;
    push(id, id === defaultId ? i18n.t('Default') : (d.version ? `v${d.version}` : undefined));
  }

  const picked = await vscode.window.showQuickPick(items, { placeHolder: i18n.t('Select a compiler') });
  return picked?.label ?? defaultId;
}

/** 覆盖确认（默认保留现有文件，对齐 Code::Blocks 向导的逐文件确认） */
async function confirmOverwrite(pathLabel: string): Promise<boolean> {
  const overwrite = i18n.t('Overwrite');
  const keep = i18n.t('Keep Existing');
  const choice = await vscode.window.showWarningMessage(
    i18n.t('"{0}" already exists. Overwrite it?', pathLabel),
    { modal: true },
    overwrite,
    keep,
  );
  return choice === overwrite;
}

/** 新建工程向导（模板选择 → 名称 → 目录 → 编译器 → 生成 .cbp + 骨架文件 → 打开） */
async function createNewProject(): Promise<void> {
  // 1. 选择模板（用户模板置顶，对齐 CB File → New 的 From template… 入口）
  const userItems = userTemplateQuickPickItems();
  const tplPick = await vscode.window.showQuickPick(
    [
      ...userItems,
      ...PROJECT_TEMPLATES.map((t) => ({ label: `$(file-code) ${t.label}`, description: t.description, template: t })),
    ],
    { placeHolder: i18n.t('Select a project template (entries with $(library) are user templates)'), matchOnDescription: true },
  );
  if (!tplPick) return;
  if ((tplPick as any).templateId) {
    await createProjectFromUserTemplate((tplPick as any).templateId);
    return;
  }
  const tpl = (tplPick as any).template;

  // 2. 输入工程名
  const name = await vscode.window.showInputBox({
    prompt: i18n.t('Enter the project name'),
    placeHolder: 'my-project',
    validateInput: (v) => isValidProjectName(v),
  });
  if (!name?.trim()) return;

  // 3. 选择父目录（默认工作区根）
  const defaultUri = vscode.workspace.workspaceFolders?.[0]?.uri;
  const dirUris = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    defaultUri,
    openLabel: i18n.t('Select the Parent Directory'),
    title: i18n.t('Select the project directory'),
  });
  const basePath = dirUris?.[0]?.fsPath ?? defaultUri?.fsPath;
  if (!basePath) {
    vscode.window.showWarningMessage(i18n.t('Open a workspace folder first, or choose a directory'));
    return;
  }

  // 4. 选择编译器
  const compilerId = await pickCompiler();
  if (!compilerId) return;

  // 5. 生成模型并落盘（已存在的 .cbp / 骨架文件逐个确认，默认保留）
  const { project, projectDir } = createProjectFromTemplate(name.trim(), basePath, tpl, compilerId);
  const overwriteSkeleton = new Set<string>();
  if (fs.existsSync(project.filename)) {
    if (!(await confirmOverwrite(project.filename))) {
      vscode.window.showInformationMessage(i18n.t('Project creation cancelled: the existing project file was kept.'));
      return;
    }
  }
  for (const f of tpl.skeleton) {
    const target = path.join(projectDir, f.name);
    if (!fs.existsSync(target)) continue;
    if (await confirmOverwrite(f.name)) overwriteSkeleton.add(f.name);
    else outputChannel.info(logT('[Code::Blocks] Kept existing file: {0}', f.name));
  }
  try {
    fs.mkdirSync(projectDir, { recursive: true });
    // 骨架源文件（保留的文件不覆盖）
    for (const f of tpl.skeleton) {
      const target = path.join(projectDir, f.name);
      if (fs.existsSync(target) && !overwriteSkeleton.has(f.name)) continue;
      writeFileAtomicSync(target, f.content, 'utf-8');
    }
    // .cbp（若用户确认覆盖已有文件，沿用其原编码/BOM）
    const xml = serializeProject(project);
    writeCanonicalProjectFile(project.filename, xml);
    outputChannel.info(logT('[Code::Blocks] Project created: {0} ({1})', project.title, tpl.label));
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to create the project: {0}', (err as Error).message));
    return;
  }

  // 5. 打开
  await openProject(project.filename);
}

// ———— 用户工程模板（第五十九轮 R13） ————

/** 用户模板根目录：<globalStorage>/templates（跨工程持久，随扩展卸载清理） */
function userTemplateRoot(): string {
  return path.join(extContext!.globalStorageUri.fsPath, 'templates');
}

/** 模板列表 → QuickPick 项（label 带 $(library) 图标，description 展示骨架文件数 / 描述） */
function userTemplateQuickPickItems(): (vscode.QuickPickItem & { templateId: string })[] {
  try {
    return listUserTemplates(userTemplateRoot()).map((m) => ({
      label: `$(library) ${m.name}`,
      description: [m.description, i18n.t('{0} skeleton file(s)', (m.files ?? []).length), m.compilerId].filter(Boolean).join(' · '),
      templateId: m.id,
    }));
  } catch {
    return [];
  }
}

/** 选择父目录（默认工作区根；与新建向导同口径） */
async function pickBaseDir(title: string): Promise<string | undefined> {
  const defaultUri = vscode.workspace.workspaceFolders?.[0]?.uri;
  const dirUris = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    defaultUri,
    openLabel: i18n.t('Select the Parent Directory'),
    title,
  });
  if (dirUris?.[0]?.fsPath) return dirUris[0].fsPath;
  return defaultUri?.fsPath;
}

/** 从用户模板实例化工程（复制骨架 + 写 <新名>.cbp），随后打开 */
async function createProjectFromUserTemplate(templateId: string): Promise<void> {
  const name = await vscode.window.showInputBox({
    prompt: i18n.t('Enter the project name (from template)'),
    placeHolder: 'my-project',
    validateInput: (v) => isValidProjectName(v),
  });
  if (!name?.trim()) return;
  const basePath = await pickBaseDir(i18n.t('Select the project directory'));
  if (!basePath) {
    vscode.window.showWarningMessage(i18n.t('Open a workspace folder first, or choose a directory'));
    return;
  }
  const root = userTemplateRoot();
  const manifest = getUserTemplate(root, templateId);
  if (!manifest) {
    vscode.window.showErrorMessage(i18n.t('Template not found: {0}', templateId));
    return;
  }
  const projectDir = path.join(basePath, name.trim());
  const cbpPath = path.join(projectDir, `${name.trim()}.cbp`);
  if (fs.existsSync(cbpPath) && !(await confirmOverwrite(cbpPath))) {
    vscode.window.showInformationMessage(i18n.t('Project creation cancelled: the existing project file was kept.'));
    return;
  }
  const overwriteFiles = new Set<string>();
  for (const rel of manifest.files ?? []) {
    if (!fs.existsSync(path.join(projectDir, rel))) continue;
    if (await confirmOverwrite(rel)) overwriteFiles.add(rel);
    else outputChannel.info(logT('[Code::Blocks] Kept existing file: {0}', rel));
  }
  try {
    const res = instantiateUserTemplate(root, templateId, name.trim(), basePath, {
      overwriteCbp: true,
      overwriteFile: (rel) => overwriteFiles.has(rel),
    });
    outputChannel.info(
      logT('[Code::Blocks] Project created from the template: {0} → {1} ({2} skeleton file(s)', res.manifest.name, res.cbpPath, res.copiedFiles) +
        logT('{0})', res.missingFiles.length ? logT(', missing {0}', res.missingFiles.length) : ''),
    );
    await openProject(res.cbpPath);
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to create the project from the template: {0}', (err as Error).message));
  }
}

/** 把当前工程保存为用户模板（对齐 CB File → Save project as template…） */
async function saveProjectAsTemplate(): Promise<void> {
  const project = requireProject();
  if (!project) return;
  await saveAllBeforeBuild();

  const name = await vscode.window.showInputBox({
    prompt: i18n.t('Template name'),
    value: project.title,
    validateInput: (v) => (v.trim() ? undefined : i18n.t('The template name must not be empty')),
  });
  if (!name?.trim()) return;
  const description = await vscode.window.showInputBox({
    prompt: i18n.t('Template description (optional)'),
    placeHolder: i18n.t('For example: embedded console project skeleton'),
  });
  if (description === undefined) return;

  const root = userTemplateRoot();
  const existing = listUserTemplates(root).some((m) => m.name === name.trim());
  if (existing) {
    const ok = await vscode.window.showWarningMessage(i18n.t('Template "{0}" already exists — overwrite it?', name.trim()), { modal: true }, i18n.t('Overwrite'));
    if (ok !== i18n.t('Overwrite')) return;
  }

  // 骨架文件：工程目录下被引用的文件（排除 .cbp 自身与构建产物目录）
  const projectDir = project.basePath || path.dirname(project.filename);
  const rels = project.files
    .map((f) => path.relative(projectDir, f.absolutePath || path.join(projectDir, f.relativeFilename)))
    .filter((rel) => rel && !rel.startsWith('..') && !path.isAbsolute(rel))
    .filter((rel) => !/^(obj|bin)[\\/]/i.test(rel));

  try {
    const manifest = saveAsUserTemplate({
      root,
      name: name.trim(),
      description,
      projectDir,
      cbpPath: project.filename,
      projectTitle: project.title,
      compilerId: project.compilerId,
      fileRels: rels,
      overwrite: existing,
    });
    outputChannel.info(
      logT('[Code::Blocks] Template saved: {0} ({1} skeleton file(s)) → {2}', manifest.name, manifest.files.length, path.join(root, manifest.id)),
    );
    const pick = await vscode.window.showInformationMessage(
      i18n.t('Template "{0}" saved ({1} skeleton file(s))', manifest.name, manifest.files.length),
      i18n.t('Open the Templates Directory'),
    );
    if (pick === i18n.t('Open the Templates Directory')) {
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(root, manifest.id)));
    }
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to save the template: {0}', (err as Error).message));
  }
}

/**
 * 批量打开工程（启动恢复 / 多选打开）期间抑制「每打开一个工程就全量生成一次 clangd 配置」，
 * 批量结束后统一生成一次：避免 N 个工程触发 N 次数据库扫描 / config 写入 / clangd 重启。
 */
let clangdBatchDepth = 0;
let clangdBatchDeferred = false;

/** 启动恢复（窗口重载后恢复上次会话工程）进行中：此刻 clangd 客户端刚随窗口启动、仍在 initialize */
let sessionRestoreInProgress = false;
/** 当前排队/进行中的 clangd 生成是否由启动恢复触发（决定「仅配置变化」时是否跳过重启） */
let clangdGenerationFromRestore = false;

/** 打开工程后的 clangd 生成请求（批量打开时延后到批量结束） */
function requestClangdGenerationAfterOpen(): void {
  if (clangdBatchDepth > 0) {
    clangdBatchDeferred = true;
    return;
  }
  restartClangdReason = 'open';
  void generateClangdForWorkspace();
}

/** 在批量打开语义下执行 fn（结束时若有延后的生成请求则统一跑一次） */
async function withClangdBatch<T>(fn: () => Promise<T>): Promise<T> {
  clangdBatchDepth++;
  try {
    return await fn();
  } finally {
    clangdBatchDepth--;
    if (clangdBatchDepth === 0 && clangdBatchDeferred) {
      clangdBatchDeferred = false;
      restartClangdReason = 'open';
      void generateClangdForWorkspace();
    }
  }
}

async function openProject(filename: string): Promise<void> {
  try {
    // P3：工程集合/文件列表即将变化 → 失效属主索引（所有重解析路径均经由此处）
    invalidateOwnerIndex();
    if (filename.endsWith('.workspace')) {
      if (openedWorkspaceFile && normPath(openedWorkspaceFile) !== normPath(filename)) clearWorkspaceState();
      openedWorkspaceFile = filename;
      const ws = new WorkspaceParser().parse(filename);
      // 依赖解析为绝对路径（相对 .workspace 目录），供构建时拓扑排序
      const depsAbs: Record<string, string[]> = {};
      for (const [proj, deps] of Object.entries(ws.dependencies)) {
        depsAbs[path.join(ws.basePath, proj)] = deps.map((d) => path.join(ws.basePath, d));
      }
      workspaceDeps = depsAbs;
      // 打开全部项目（对齐 CodeBlocks workspaceloader 第一遍循环）
      for (const rel of ws.projectPaths) {
        await openProject(path.join(ws.basePath, rel));
      }
      // 设置激活项目（active="1"），缺省保持第一个打开的项目
      if (ws.activeProject) {
        const activeAbs = path.join(ws.basePath, ws.activeProject);
        const activeProj = openProjects.find((p) => p.filename === activeAbs);
        if (activeProj) setActiveProject(activeProj, { persist: true });
      }
      // 记住 .workspace 路径，reload 后恢复（重新打开全部项目 + 依赖）
      await extContext?.workspaceState.update('codeblocks.openedWorkspace', filename);
      workspaceChangeTracker.remember(filename);
      return;
    }

    // 已打开则跳过解析/入列表，但仍重新生成 clangd 配置文件（每次打开都刷新）
    if (openProjects.some((p) => p.filename === filename)) {
      // 打开动作用户期望"立刻能分析"：数据库/配置有变化时必须重启 clangd（不受 restartOnActiveProjectSwitch 限制）
      restartClangdReason = 'open';
      void generateClangdForWorkspace();
      projectSearch?.provider.notifyContextChanged();
      return;
    }

    const project = new ProjectParser().parse(filename);
    // 建立 生成器 → 生成文件 关系（对齐 cbProject::AddFile 的 GenFilesHackMap，来自编译器 XML gen 属性）
    applyGeneratedFiles(project, getCompiler);
    // 记录解析时的磁盘签名（外部改动检测基准，对应 cbProject::m_LastModified）
    projectChangeTracker.remember(filename);
    openProjects.push(project);
    // 最近工程记录（E1；状态栏菜单按需拉取动态区）
    recordRecentProject(filename);
    analysisTreeProvider?.refresh();
    if (!activeProject) {
      // 优先恢复上次持久化的活动工程；否则默认第一个打开的工程
      const persisted = extContext?.workspaceState.get<string>('codeblocks.activeProject', '');
      activeProject = (persisted && openProjects.find((p) => p.filename === persisted)) || project;
    }
    // ????????????????/??????????? .o/.d ???????
    // ???????????? VS Code ????????????????
    void autoExcludeBuildOutputs({ notify: false });
    outputChannel.info(logT('[Code::Blocks] Project opened: {0}', project.title));
    outputChannel.info(logT('  Targets: {0}', project.buildTargets.map((t) => t.title).join(', ')));
    // 同名工程（不同目录）靠标题无法区分，补一行路径便于排障
    outputChannel.info(logT('  Project file: {0}', project.filename));

    // 刷新项目树（活动项目高亮随 activeProject 同步）
    projectTreeProvider?.setProjects(openProjects);
    projectTreeProvider?.setActiveProject(activeProject);

    // 标记兜底符号索引待重建（P2：懒构建，不再在打开工程时同步全量读文件）
    markFallbackIndexDirty();

    // 每个工程各自默认选中第一个目标（对齐 CodeBlocks m_ActiveTarget = GetFirstValidBuildTargetName()，跳过不支持平台的目标）
    const titles = project.buildTargets.filter((t) => supportsCurrentPlatform(t.platforms)).map((t) => t.title);
    if (titles.length && !getSelectedTarget(project)) {
      setSelectedTarget(project, titles[0]);
    }
    refreshStatusBars();

    // 持久化打开的项目顺序
    await persistProjectOrder();

    // 仅当新打开工程即活动工程时记录活动路径（避免用非活动工程覆盖上次选择）
    if (activeProject?.filename === filename) {
      await extContext?.workspaceState.update('codeblocks.activeProject', filename);
    }

    vscode.window.showInformationMessage(i18n.t('Code::Blocks project opened: {0}', project.title));

    // 生成 compile_commands.json（clangd 补全，写到工作区外缓存），失败不阻塞。
    // 打开工程后 clangd 必须按新数据库重新分析（首开工程时旧 clangd 进程可能还按"无数据库"的状态在跑）；
    // 批量打开（启动恢复 / 多选）时由 withClangdBatch 合并成一次。
    requestClangdGenerationAfterOpen();
    projectSearch?.provider.notifyContextChanged();
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to open the project: {0}', (err as Error).message));
  }
}

/** 构建前自动保存（对齐 Code::Blocks 的 Save all files before build） */
async function saveAllBeforeBuild(): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  if (cfg.get<boolean>('saveBeforeBuild', true)) {
    await vscode.workspace.saveAll(false);
  }
}

function requireProject(): Project | undefined {
  if (!activeProject) {
    vscode.window.showWarningMessage(i18n.t('Open a Code::Blocks project (.cbp) first'));
    return undefined;
  }
  return activeProject;
}

/** 从 workspaceState 载入各工程构建目标记忆 */
function loadSelectedTargets(): void {
  const saved = extContext?.workspaceState.get<Record<string, string>>(SELECTED_TARGETS_KEY);
  selectedTargets = saved ? new Map(Object.entries(saved)) : new Map();
}

/** 持久化各工程构建目标记忆 */
function persistSelectedTargets(): void {
  void extContext?.workspaceState.update(SELECTED_TARGETS_KEY, Object.fromEntries(selectedTargets));
}

/** 获取工程的构建目标（无记忆返回 undefined） */
function getSelectedTarget(project: Project): string | undefined {
  return selectedTargets.get(project.filename);
}

/** 设置工程的构建目标（无变化则不写，避免无谓持久化） */
function setSelectedTarget(project: Project, title: string): void {
  if (selectedTargets.get(project.filename) === title) return;
  selectedTargets.set(project.filename, title);
  persistSelectedTargets();
}

/** 归一化路径（正斜杠 + 小写，Windows 大小写不敏感比较） */
function normPath(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase();
}

// ———— P3：路径属主索引（活动工程跟随 / 共享文件判定离开热路径） ————
/** 属主索引缓存（openProjects 或文件列表变化时失效；见 invalidateOwnerIndex） */
let ownerIndexCache: PathOwnerIndex | undefined;
/** 共享文件判定缓存（保留旧 hasSharedFiles 语义：含目标文件列表 + path.normalize） */
let sharedFilesCache: boolean | undefined;
/** 活动编辑器→属主 记忆化（同一文件重复触发时跳过查表/回退扫描） */
let lastSyncMemo: { fsPath: string; owner?: Project } | undefined;

/** 失效属主索引缓存（在工程打开/移除等模型变化点调用；下次访问惰性重建） */
function invalidateOwnerIndex(): void {
  ownerIndexCache = undefined;
  sharedFilesCache = undefined;
  lastSyncMemo = undefined;
}

/** 取（或惰性构建）属主索引 */
function ownerPathIndex(): PathOwnerIndex {
  if (!ownerIndexCache) ownerIndexCache = buildPathOwnerIndex(openProjects);
  return ownerIndexCache;
}

/** 统一设置活动工程：更新全局状态、树高亮、状态栏，并按需持久化 */
function setActiveProject(project: Project | undefined, opts: { persist?: boolean } = {}): void {
  if (activeProject?.filename === project?.filename) return;
  activeProject = project;
  macroNavigationIndex.setActiveProject(project);
  projectTreeProvider?.setActiveProject(project);
  refreshStatusBars();
  projectSearch?.provider.notifyContextChanged();
  if (opts.persist && project) {
    void extContext?.workspaceState.update('codeblocks.activeProject', project.filename);
  }
  // 仅当存在共享文件时才需重建（共享文件按活动工程去重）；无共享文件则 DB 内容与活动工程无关
  if (hasSharedFiles()) {
    // 标记：若 DB 实际变化，则重启 clangd 强制刷新已打开文件
    restartClangdReason = 'project';
    void generateClangdForWorkspace();
  }
}

/** 在打开工程列表中循环切换活动工程（delta: -1 上一个 / 1 下一个，对齐 Activate prior/next project） */
function activateRelativeProject(delta: number): void {
  if (!openProjects.length) {
    requireProject();
    return;
  }
  const idx = activeProject ? openProjects.findIndex((p) => p.filename === activeProject!.filename) : -1;
  const nextIdx = idx === -1 ? 0 : (idx + delta + openProjects.length) % openProjects.length;
  const next = openProjects[nextIdx];
  setActiveProject(next, { persist: true });
  vscode.window.setStatusBarMessage(i18n.t('Active project: {0}', next.title), 2000);
}

/** Build options 编译器目录（当前工程/目标用到的编译器 + 可选列表） */
/** 文件是否只读（对齐 CB wxFileName::IsFileWritable） */
function fileReadOnly(absPath: string): boolean {
  try {
    fs.accessSync(absPath, fs.constants.W_OK);
    return false;
  } catch {
    return true;
  }
}

function buildOptionsRuntimeFor(project: Project): BuildOptionsRuntime {
  const compilers = listCompilers();
  const ids = new Set<string>(compilers.map((c) => c.id));
  ids.add(project.compilerId || 'gcc');
  for (const t of project.buildTargets) ids.add(t.compilerId || project.compilerId || 'gcc');
  const loadCatalog = (id: string) => {
    try {
      return compilerLoader ? compilerLoader.load(id) : getCompiler(id);
    } catch {
      return getCompiler(id);
    }
  };
  const compilerCatalogs: BuildOptionsRuntime['compilerCatalogs'] = {};
  const compilerBaseCatalogs: BuildOptionsRuntime['compilerBaseCatalogs'] = {};
  const compilerFlags: BuildOptionsRuntime['compilerFlags'] = {};
  const compilerCommands: NonNullable<BuildOptionsRuntime['compilerCommands']> = {};
  const flagStores = readCompilerFlagStores();
  for (const id of ids) {
    // 用加载器直接取选项目录：避免 getCompiler 触发编译器版本探测（PCH 编译器会 spawn 进程）
    const compiler = loadCatalog(id);
    const base = compiler.options.map((o) => ({
      name: o.name,
      option: o.option,
      additionalLibs: o.additionalLibs,
      category: o.category,
    }));
    compilerBaseCatalogs[id] = base;
    compilerCatalogs[id] = buildCompilerCatalog(id, base, flagStores);
    compilerFlags[id] = readLanguageFlags(
      id,
      { cOnly: compiler.cOnlyFlags ?? [], cppOnly: compiler.cppOnlyFlags ?? [] },
      flagStores,
    );
    // 文件属性 Advanced 页「Default:」展示的默认命令（CB GetCommand 取第一条模板）
    compilerCommands[id] = {
      compileObject: compiler.commands[CommandType.CompileObjectCmd]?.[0]?.command ?? '',
      compileResource: compiler.commands[CommandType.CompileResourceCmd]?.[0]?.command ?? '',
    };
  }
  const projectCompiler = loadCatalog(project.compilerId || 'gcc');
  return {
    compilers,
    compilerCatalogs,
    compilerBaseCatalogs,
    compilerFlags,
    compilerCommands,
    objectExtension: projectCompiler.switches.objectExtension || 'o',
    pchExtension: projectCompiler.switches.PCHExtension || 'gch',
    libExtension: projectCompiler.switches.libExtension || 'a',
    libPrefix: projectCompiler.switches.libPrefix || '',
    // CB FileFilters 的平台相关扩展名
    exeExtension: process.platform === 'win32' ? 'exe' : '',
    dynamicLibExtension: process.platform === 'win32' ? 'dll' : (process.platform === 'darwin' ? 'dylib' : 'so'),
    nativeExtension: process.platform === 'win32' ? 'sys' : '',
    defaultCompilerId: vscode.workspace.getConfiguration('codeblocks').get<string>('compilerId', 'gcc'),
    supportsPch: projectCompiler.switches.supportsPCH !== false,
    defineSwitch: projectCompiler.switches.defines || '-D',
  };
}

function boScopeData(
  title: string,
  compilerId: string,
  options: { compilerOptions: string[]; linkerOptions: string[]; linkLibs: string[]; resourceCompilerOptions: string[] },
  dirs: { includeDirs: string[]; libDirs: string[]; resourceDirs: string[] },
  commands: { before: string[]; after: string[]; always: boolean },
  envVars: Array<{ name: string; value: string }>,
  makeCommands: MakeCommandsMap,
  linkerExecutable: number,
  relations: { compiler: number; linker: number; include: number; lib: number; res: number },
): BuildOptionsScopeData {
  return {
    title,
    compilerId,
    compilerOptions: [...options.compilerOptions],
    resourceCompilerOptions: [...(options.resourceCompilerOptions ?? [])],
    linkerOptions: [...options.linkerOptions],
    linkLibs: [...options.linkLibs],
    linkerExecutable,
    relations,
    includeDirs: [...dirs.includeDirs],
    libDirs: [...dirs.libDirs],
    resourceDirs: [...dirs.resourceDirs],
    commandsBefore: [...commands.before],
    commandsAfter: [...commands.after],
    alwaysPost: commands.always === true,
    envVars: envVars.map((v) => ({ name: v.name, value: v.value })),
    makeCommands: { ...makeCommands },
  };
}

/** 从工程模型构造 Build options 面板数据 */
function buildOptionsDataFor(project: Project): BuildOptionsData {
  const projectScope = boScopeData(
    project.title,
    project.compilerId,
    {
      compilerOptions: project.compilerOptions,
      linkerOptions: project.linkerOptions,
      linkLibs: project.linkLibs,
      resourceCompilerOptions: project.resourceCompilerOptions,
    },
    { includeDirs: project.includeDirs, libDirs: project.libDirs, resourceDirs: project.resourceIncludeDirs },
    { before: project.commandsBeforeBuild, after: project.commandsAfterBuild, always: project.alwaysRunPostBuildSteps },
    project.envVars,
    project.makeCommands,
    0,
    { compiler: 3, linker: 3, include: 3, lib: 3, res: 3 },
  );
  const targets = project.buildTargets.map((t) => ({
    ...boScopeData(
      t.title,
      t.compilerId,
      {
        compilerOptions: t.compilerOptions,
        linkerOptions: t.linkerOptions,
        linkLibs: t.linkLibs,
        resourceCompilerOptions: t.resourceCompilerOptions,
      },
      { includeDirs: t.includeDirs, libDirs: t.libDirs, resourceDirs: t.resourceIncludeDirs },
      { before: t.commandsBeforeBuild, after: t.commandsAfterBuild, always: t.alwaysRunPostBuildSteps },
      t.envVars,
      t.makeCommands,
      t.linkerExecutable ?? 0,
      {
        compiler: t.optionRelations[OptionsRelationType.CompilerOptions],
        linker: t.optionRelations[OptionsRelationType.LinkerOptions],
        include: t.optionRelations[OptionsRelationType.IncludeDirs],
        lib: t.optionRelations[OptionsRelationType.LibDirs],
        res: t.optionRelations[OptionsRelationType.ResDirs],
      },
    ),
    // 目标类型：对齐 CB 的 Commands only 页禁用规则
    targetType: t.targetType,
  }));
  const runtime = buildOptionsRuntimeFor(project);
  return {
    projectTitle: project.title,
    makefileIsCustom: project.makefileIsCustom === true,
    hasBuildScripts:
      (project.buildScripts ?? []).length > 0 ||
      project.buildTargets.some((t) => (t.buildScripts ?? []).length > 0),
    defineSwitch: runtime.defineSwitch,
    project: projectScope,
    targets,
    compilers: runtime.compilers,
    compilerCatalogs: runtime.compilerCatalogs,
    compilerBaseCatalogs: runtime.compilerBaseCatalogs,
    compilerFlags: runtime.compilerFlags,
    defaultCompilerId: runtime.defaultCompilerId,
  };
}

/** 打开 Set programs' arguments 对话框（对齐 CB SelectTargetDlg：每目标的运行参数 / 宿主程序） */
function openRunTargetsPanel(project: Project): void {
  const data: RunTargetsData = {
    projectTitle: project.title,
    commonTopLevelPath: project.commonTopLevelPath || project.basePath,
    defaultExecuteTarget: project.defaultExecuteTarget ?? '',
    activeTarget: getSelectedTarget(project),
    targets: project.buildTargets.map((t) => ({
      title: t.title,
      executionParameters: t.executionParameters ?? '',
      hostApplication: t.hostApplication ?? '',
      runHostApplicationInTerminal: t.runHostApplicationInTerminal === true,
    })),
  };
  RunTargetsPanel.show(data, async (saved) => {
    const live = openProjects.find((p) => normPath(p.filename) === normPath(project.filename));
    if (!live) throw new Error(i18n.t('Project is not open: {0}', project.title));
    for (const s of saved.targets) {
      const t = live.buildTargets.find((x) => x.title === s.title);
      if (!t) throw new Error(i18n.t('Target not found: {0}', s.title));
      t.executionParameters = String(s.executionParameters ?? '').replace(/\r?\n/g, ' ');
      t.hostApplication = String(s.hostApplication ?? '');
      t.runHostApplicationInTerminal = s.runHostApplicationInTerminal === true;
    }
    live.defaultExecuteTarget = String(saved.defaultExecuteTarget ?? '');
    await persistProjectAndReload(live);
  });
}

/** 把 Build options 面板数据应用回工程模型 */
function applyBuildOptionsData(project: Project, data: BuildOptionsData): void {
  // 快照里的目标按标题匹配：找不到说明目标已被改名/删除（面板数据过期），
  // 不能按索引回退，否则会把旧目标的选项写到另一个目标上。先整体校验再落任何字段。
  const targetPairs = data.targets.map((s) => {
    const t = project.buildTargets.find((x) => x.title === s.title);
    if (!t) throw new Error(i18n.t('Target not found: {0}', s.title));
    return { s, t };
  });
  project.compilerId = data.project.compilerId || project.compilerId;
  project.compilerOptions = [...data.project.compilerOptions];
  project.resourceCompilerOptions = [...(data.project.resourceCompilerOptions ?? [])];
  project.linkerOptions = [...data.project.linkerOptions];
  project.linkLibs = [...data.project.linkLibs];
  project.includeDirs = [...data.project.includeDirs];
  project.libDirs = [...data.project.libDirs];
  project.resourceIncludeDirs = [...data.project.resourceDirs];
  project.commandsBeforeBuild = [...data.project.commandsBefore];
  project.commandsAfterBuild = [...data.project.commandsAfter];
  project.alwaysRunPostBuildSteps = data.project.alwaysPost === true;
  project.envVars = (data.project.envVars ?? []).filter((v) => v.name).map((v) => ({ name: v.name, value: v.value }));
  project.makeCommands = { ...(data.project.makeCommands ?? {}) };
  for (const { s, t } of targetPairs) {
    t.compilerId = s.compilerId || t.compilerId;
    t.compilerOptions = [...s.compilerOptions];
    t.resourceCompilerOptions = [...(s.resourceCompilerOptions ?? [])];
    t.linkerOptions = [...s.linkerOptions];
    t.linkLibs = [...s.linkLibs];
    t.includeDirs = [...s.includeDirs];
    t.libDirs = [...s.libDirs];
    t.resourceIncludeDirs = [...s.resourceDirs];
    t.commandsBeforeBuild = [...s.commandsBefore];
    t.commandsAfterBuild = [...s.commandsAfter];
    t.alwaysRunPostBuildSteps = s.alwaysPost === true;
    t.envVars = (s.envVars ?? []).filter((v) => v.name).map((v) => ({ name: v.name, value: v.value }));
    t.makeCommands = { ...(s.makeCommands ?? {}) };
    t.linkerExecutable = Number(s.linkerExecutable ?? 0) as LinkerExecutableOption;
    t.optionRelations[OptionsRelationType.CompilerOptions] = s.relations.compiler;
    t.optionRelations[OptionsRelationType.LinkerOptions] = s.relations.linker;
    t.optionRelations[OptionsRelationType.IncludeDirs] = s.relations.include;
    t.optionRelations[OptionsRelationType.LibDirs] = s.relations.lib;
    t.optionRelations[OptionsRelationType.ResDirs] = s.relations.res;
  }
}

/** 打开独立 Build options 面板（targetTitle 为空 = 工程作用域） */
function openBuildOptionsPanel(project: Project, targetTitle: string | undefined, extensionUri: vscode.Uri): void {
  const targetIndex = targetTitle ? project.buildTargets.findIndex((t) => t.title === targetTitle) : -1;
  const initialScope = targetIndex >= 0 ? String(targetIndex) : 'project';
  BuildOptionsPanel.show(project.title, project.filename, buildOptionsDataFor(project), extensionUri, async (data) => {
    const live = openProjects.find((p) => normPath(p.filename) === normPath(project.filename));
    if (!live) throw new Error(i18n.t('Project is not open: {0}', project.title));
    applyBuildOptionsData(live, data);
    await persistProjectAndReload(live);
  }, initialScope);
}

/** 打开工程属性面板（initialTab 可直达指定 tab，如 notes；focusFile 可在文件 tab 定位某文件） */
function showProjectPropertiesPanel(
  project: Project,
  extensionUri: vscode.Uri,
  initialTab?: string,
  focusFile?: string,
): void {
  const runtime = buildOptionsRuntimeFor(project);
  ProjectPropertiesPanel.show(project, extensionUri, async (targets, files, options, searchDirs, projectSettings, buildScripts, notes, virtualTargets, debuggerSettings) => {
    await saveProjectProperties(project, targets, files, options, searchDirs, projectSettings, buildScripts, notes, virtualTargets, debuggerSettings);
  }, initialTab, focusFile, runtime);
}

/** 写回 .cbp 并立即刷新外部改动检测基准（扩展自写盘不应触发"文件已被修改"提示） */
function writeCbpAndRemember(cbpPath: string, content: string): void {
  writeCanonicalProjectFile(cbpPath, content);
  projectChangeTracker.remember(cbpPath);
}

/** 读取工程文本（.cbp / .workspace）：UTF-8 严格优先、GBK 回退，并返回编码/BOM 供就地回写 */
function readProjectText(file: string): ProjectTextFile {
  return readProjectTextFile(file);
}

/** 按原编码/BOM 写回工程文本（避免把旧 ANSI 工程或 BOM 状态静默改掉） */
function writeProjectText(file: string, text: string, meta: ProjectTextMeta): void {
  writeProjectTextFile(file, text, meta);
  projectChangeTracker.remember(file);
}

/** 序列化写回 .cbp 并重新解析刷新（供工程属性保存 / 执行参数修改共用） */
async function persistProjectAndReload(project: Project): Promise<void> {
  const xml = serializeProject(project);
  writeCbpAndRemember(project.filename, xml);
  const idx = openProjects.findIndex((p) => p.filename === project.filename);
  if (idx !== -1) openProjects.splice(idx, 1);
  const wasActive = activeProject?.filename === project.filename;
  await openProject(project.filename);
  if (wasActive) {
    activeProject = openProjects.find((p) => p.filename === project.filename);
    projectTreeProvider?.setActiveProject(activeProject);
    updateTargetStatusBar();
    updateCompilerStatusBar();
  }
}

/**
 * R9：从目标导出独立工程（对齐 CB ProjectOptions → Create project from target）：
 * 确认 → 选保存位置（默认 <工程名>_<目标名>.cbp）→ 生成单目标工程 → 写盘 → 可立即打开。
 */
async function exportTargetAsProject(targetTitleArg?: unknown, projectFilenameArg?: unknown): Promise<void> {
  const requested = String(projectFilenameArg ?? '').trim();
  const project = requested
    ? openProjects.find((p) => normPath(p.filename) === normPath(requested))
    : requireProject();
  if (!project) return;
  let targetTitle = String(targetTitleArg ?? '').trim();
  if (!targetTitle || !project.buildTargets.some((t) => t.title === targetTitle)) {
    const pick = await vscode.window.showQuickPick(
      project.buildTargets.map((t) => ({ label: t.title, description: i18n.t('Output: {0}', t.outputFilename) })),
      { placeHolder: i18n.t('Select the build target to export') },
    );
    if (!pick) return;
    targetTitle = pick.label;
  }
  const confirm = await vscode.window.showWarningMessage(
    i18n.t('Export target "{0}" as a standalone project? (only files belonging to that target are included)', targetTitle),
    { modal: true },
    i18n.t('Export'),
  );
  if (confirm !== i18n.t('Export')) return;
  await saveAllBeforeBuild();
  const safe = targetTitle.replace(/[^\w.-]+/g, '_');
  const base = path.basename(project.filename, path.extname(project.filename));
  const suggested = path.join(path.dirname(project.filename), `${base}_${safe}.cbp`);
  const save = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(suggested),
    filters: { 'Code::Blocks project': ['cbp'] },
  });
  if (!save) return;
  const exported = buildTargetExportProject(project, targetTitle);
  const meta: ProjectTextMeta = tryReadProjectTextFile(save.fsPath)
    ?? tryReadProjectTextFile(project.filename)
    ?? { encoding: 'utf-8', bom: false };
  writeProjectTextFile(save.fsPath, serializeProject(exported, { encoding: meta.encoding }), meta);
  outputChannel.info(logT('[Code::Blocks] Exported the project from the target: {0} (target {1}, {2} file(s))', save.fsPath, targetTitle, exported.files.length));
  const pick = await vscode.window.showInformationMessage(i18n.t('Project exported ({0} file(s))', exported.files.length), i18n.t('Open'), i18n.t('Later'));
  if (pick === i18n.t('Open')) {
    await openProject(save.fsPath);
  }
}

// ———— 快捷键冲突检测（第四十五轮） ————

/** 扩展自身贡献的键位（从随包 package.json 读取，保证与实际生效一致） */
function ownKeybindings(): KeybindingDef[] {
  try {
    const pkgPath = path.join(extContext?.extensionPath ?? '', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    const list: any[] = pkg?.contributes?.keybindings ?? [];
    return list.map((b) => ({
      key: String(b.key ?? ''),
      command: String(b.command ?? ''),
      when: b.when ? String(b.when) : undefined,
      source: i18n.t('Extension'),
    }));
  } catch {
    return [];
  }
}

/** 用户 keybindings.json 路径（<userData>/User/keybindings.json） */
function userKeybindingsPath(): string | undefined {
  const gs = extContext?.globalStorageUri?.fsPath;
  if (!gs) return undefined;
  // <userData>/User/globalStorage/<publisher>.<name> → 上两级即 <userData>/User
  return path.join(path.dirname(path.dirname(gs)), 'keybindings.json');
}

/** 读取用户 keybindings.json（JSONC 容错；不存在/损坏返回空） */
function readUserKeybindings(): KeybindingDef[] {
  try {
    const p = userKeybindingsPath();
    if (!p || !fs.existsSync(p)) return [];
    const arr = parseJsonc(fs.readFileSync(p, 'utf-8'));
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((b: any) => b && typeof b.key === 'string')
      .map((b: any) => ({
        key: String(b.key),
        command: String(b.command ?? ''),
        when: b.when ? String(b.when) : undefined,
        source: i18n.t('User keybindings.json'),
      }));
  } catch {
    return [];
  }
}

/** 其他已安装扩展贡献的键位（~/.vscode/extensions/<扩展目录>/package.json） */
function readOtherExtensionKeybindings(): KeybindingDef[] {
  const out: KeybindingDef[] = [];
  try {
    const home = process.env.USERPROFILE || process.env.HOME || '';
    if (!home) return out;
    for (const root of [path.join(home, '.vscode', 'extensions'), path.join(home, '.vscode-insiders', 'extensions')]) {
      if (!fs.existsSync(root)) continue;
      for (const dir of fs.readdirSync(root)) {
        const manifest = path.join(root, dir, 'package.json');
        if (!fs.existsSync(manifest)) continue;
        try {
          const pkg = JSON.parse(fs.readFileSync(manifest, 'utf-8'));
          if (pkg?.name === 'originium-ide' || pkg?.name === 'codeblocks-vscode') continue; // 跳过自身（含旧 ID）
          const list: any[] = pkg?.contributes?.keybindings ?? [];
          for (const b of list) {
            if (!b || typeof b.key !== 'string') continue;
            out.push({
              key: String(b.key),
              command: String(b.command ?? ''),
              when: b.when ? String(b.when) : undefined,
              source: i18n.t('Extension:{0}', pkg?.name ?? dir),
            });
          }
        } catch { /* 单个扩展清单损坏则跳过 */ }
      }
    }
  } catch { /* 目录不可读则忽略 */ }
  return out;
}

/** 完整冲突检测（含 VS Code 内置默认表） */
function collectKeybindingConflicts(): ConflictItem[] {
  return collectConflicts(ownKeybindings(), readUserKeybindings(), readOtherExtensionKeybindings());
}

/** 文本报告（输出通道 / 剪贴板共用） */
function formatConflictReport(findings: ConflictItem[]): string {
  const lines = [logT('[Code::Blocks] Keybinding conflict check: {0} item(s)', findings.length)];
  for (const f of findings) {
    const level = f.level === 'high' ? i18n.t('High') : f.level === 'medium' ? i18n.t('Medium') : i18n.t('Low');
    lines.push(`  [${level}] ${f.key} → ${f.command}${f.gated ? i18n.t(' (CB fidelity mode)') : ''}`);
    for (const x of f.findings) lines.push(i18n.t('      Conflict: {0} → {1}{2}', x.source, x.command, x.when ? ` (when: ${x.when})` : ''));
    if (f.note) lines.push(i18n.t('      Note: {0}', f.note));
  }
  return lines.join('\n');
}

/** 启动静默检测：仅用户级真实撞车；输出通道 + 一次性状态栏提示（不弹窗） */
function checkUserKeybindingConflictsQuietly(context: vscode.ExtensionContext): void {
  try {
    const findings = collectConflicts(ownKeybindings(), readUserKeybindings(), [], { includeDefaults: false })
      .filter((f) => f.level !== 'info');
    if (!findings.length) return;
    const seen = new Set(context.globalState.get<string[]>('codeblocks.keybindingWarnings', []) ?? []);
    const fresh = findings.filter((f) => !seen.has(`${normalizeKey(f.key)}|${f.command}`));
    if (!fresh.length) return;
    for (const f of fresh) {
      outputChannel.warn(logT('[Code::Blocks] Keybinding conflict: {0} is bound to both {1} and {2} (run Code::Blocks: Check Keybinding Conflicts for details)', f.key, f.command, f.findings.map((x) => x.command).join(' / ')));
    }
    const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 40);
    item.text = i18n.t('$(warning) Code::Blocks: {0} keybinding conflict(s)', fresh.length);
    item.tooltip = i18n.t('Detected conflicts with user keybindings (or another source) — click to view the list');
    item.command = 'codeblocks.keybindings.check';
    item.show();
    setTimeout(() => item.dispose(), 30000);
    void context.globalState.update('codeblocks.keybindingWarnings', [...seen, ...fresh.map((f) => `${normalizeKey(f.key)}|${f.command}`)]);
  } catch { /* 非关键：检测失败不影响激活 */ }
}

// ———— 快捷键托管配置（第四十六轮，方案 A） ————

/** 设置中的 overrides（已解析，忽略非法/未知项） */
function keybindingsOverrideMap(): Map<string, string> {
  return parseOverrides(vscode.workspace.getConfiguration('codeblocks').get('keybindings.overrides')).overrides;
}

/** 应用结果（面板/命令共用反馈） */
interface KeybindingApplyResult {
  ok: boolean;
  changed: boolean;
  added: number;
  removed: number;
  path?: string;
  message?: string;
}

/** 将 overrides 物化写入用户 keybindings.json（仅托管条目；首次备份 + 回读校验，失败回滚） */
function applyKeybindings(opts: { silent?: boolean } = {}): KeybindingApplyResult {
  try {
    const parsed = parseOverrides(vscode.workspace.getConfiguration('codeblocks').get('keybindings.overrides'));
    const desired = computeDesiredEntries(parsed.overrides, MANAGED_KEYBINDINGS);
    const target = userKeybindingsPath();
    if (!target) {
      outputChannel.warn(logT('[Code::Blocks] Cannot locate the user keybindings.json path'));
      return { ok: false, changed: false, added: 0, removed: 0, message: i18n.t('Cannot locate the user keybindings.json path') };
    }
    const exists = fs.existsSync(target);
    const text = exists ? fs.readFileSync(target, 'utf-8') : '';
    const backup = `${target}.codeblocks-backup`;
    const result = updateKeybindingsText(text, desired, MANAGED_COMMANDS);
    for (const inv of parsed.invalid) {
      outputChannel.warn(logT('[Code::Blocks] Invalid keybinding setting: {0} = {1} ({2})', inv.id, inv.value, inv.error));
    }
    for (const u of parsed.unknown) {
      outputChannel.warn(logT('[Code::Blocks] The keybinding settings contain an unknown key name: {0} (see the key name list in the settings description)', u));
    }
    if (!result.changed) {
      if (!opts.silent) vscode.window.setStatusBarMessage(i18n.t('Keybindings already match the settings — nothing to write'), 3000);
      return { ok: true, changed: false, added: 0, removed: 0, path: target, message: i18n.t('Already matches the settings — nothing to write') };
    }
    if (exists && text.trim() && !fs.existsSync(backup)) fs.copyFileSync(target, backup);
    fs.writeFileSync(target, result.text, 'utf-8');
    // 回读校验：损坏则回滚
    try {
      parseJsonc(fs.readFileSync(target, 'utf-8'));
    } catch (err) {
      if (fs.existsSync(backup)) fs.copyFileSync(backup, target);
      throw new Error(i18n.t('Post-write validation failed, rolled back: {0}', (err as Error).message));
    }
    outputChannel.info(logT('[Code::Blocks] Keybindings written to the user keybindings.json: +{0} / -{1} entries ({2})', result.added, result.removed, target));
    if (!opts.silent) vscode.window.setStatusBarMessage(i18n.t('Keybindings applied (+{0} / -{1})', result.added, result.removed), 3000);
    return { ok: true, changed: true, added: result.added, removed: result.removed, path: target, message: i18n.t('Wrote +{0} / -{1} entries', result.added, result.removed) };
  } catch (err) {
    outputChannel.error(logT('[Code::Blocks] Failed to apply keybindings: {0}', (err as Error).message));
    if (!opts.silent) vscode.window.showErrorMessage(i18n.t('Failed to apply keybindings: {0}', (err as Error).message));
    return { ok: false, changed: false, added: 0, removed: 0, message: (err as Error).message };
  }
}

/** 托管覆盖状态（D7：设置 vs 用户 keybindings.json 实际条目） */
interface ManagedStatus {
  label: string;
  ok: boolean;
  line: string;
  detail: string;
}

function describeManagedOverrides(): ManagedStatus[] {
  try {
    const parsed = parseOverrides(vscode.workspace.getConfiguration('codeblocks').get('keybindings.overrides'));
    const out: ManagedStatus[] = [];
    for (const inv of parsed.invalid) {
      out.push({ label: inv.id, ok: false, line: i18n.t('  [invalid] {0} = {1} ({2})', inv.id, inv.value, inv.error), detail: i18n.t('Change it to a valid keybinding or clear the key name') });
    }
    for (const u of parsed.unknown) {
      out.push({ label: u, ok: false, line: i18n.t('  [unknown key name] {0}', u), detail: i18n.t('Not in the managed table (see the key name list in the settings description)') });
    }
    if (!parsed.overrides.size) return out;
    const target = userKeybindingsPath();
    const text = target && fs.existsSync(target) ? fs.readFileSync(target, 'utf-8') : '';
    const fileEntries = readManagedEntries(text, MANAGED_COMMANDS);
    const desired = computeDesiredEntries(parsed.overrides, MANAGED_KEYBINDINGS);
    const { missing, extra } = diffManaged(desired, fileEntries);
    for (const m of MANAGED_KEYBINDINGS) {
      if (!parsed.overrides.has(m.id)) continue;
      const value = parsed.overrides.get(m.id) ?? '';
      const ok = !missing.some((x) => x.command === m.command) && !extra.some((x) => x.command === m.command);
      out.push({
        label: m.label,
        ok,
        line: i18n.t('  [managed] {0} → {1}: {2}', m.id, value === '' ? i18n.t('Unbind') : value, ok ? i18n.t('Applied') : i18n.t('Not written / mismatch (run Apply Keybindings)')),
        detail: `${m.command}${m.when ? ` · when: ${m.when}` : ''}`,
      });
    }
    return out;
  } catch {
    return [];
  }
}

// ———— 快捷键可视化设置与方案导入/导出（第四十七轮，方案 A + D5） ————

/** 设置/清除单项覆盖并立即应用（面板与向导共用） */
async function setKeybindingOverride(id: string, key: string | undefined): Promise<KeybindingApplyResult> {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  const map = { ...(cfg.get<Record<string, string>>('keybindings.overrides', {}) ?? {}) };
  if (key === undefined) delete map[id];
  else map[id] = key;
  await cfg.update('keybindings.overrides', map, vscode.ConfigurationTarget.Global);
  return applyKeybindings({ silent: true });
}

/**
 * `keybindings.overrides` 变更的去抖应用（D-12：句柄在模块级，供「恢复默认」先取消未决应用，
 * 避免窗口期内用旧设置把托管条目写回 keybindings.json）。
 */
let keybindingApplyTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleKeybindingApply(delayMs = 800): void {
  cancelPendingKeybindingApply();
  keybindingApplyTimer = setTimeout(() => {
    keybindingApplyTimer = undefined;
    applyKeybindings({ silent: true });
    KeybindingPanel.refreshIfOpen();
  }, delayMs);
}
function cancelPendingKeybindingApply(): void {
  if (keybindingApplyTimer) { clearTimeout(keybindingApplyTimer); keybindingApplyTimer = undefined; }
}

/** 恢复默认：清理文件中托管条目 + 清空覆盖设置（命令与面板共用；confirm=true 时先模态确认） */
async function performKeybindingsReset(opts: { confirm?: boolean } = {}): Promise<KeybindingApplyResult> {
  if (opts.confirm) {
    const pick = await vscode.window.showWarningMessage(
      i18n.t('Reset all custom keybindings? (this clears the managed entries in the file and the overrides in the settings, restoring the default keybindings)'),
      { modal: true },
      i18n.t('Reset'),
    );
    if (pick !== i18n.t('Reset')) return { ok: false, changed: false, added: 0, removed: 0, message: i18n.t('Cancelled') };
  }
  let removed = 0;
  // D-12：去抖窗口内的「旧设置」会把托管条目写回 keybindings.json（先清文件、后写设置的顺序 + 未取消的去抖定时器）。
  // 这里先取消未决去抖，再按「写设置 → 清文件 → 立即应用」的固定顺序收敛，最后清掉 update 触发的去抖（上面已同步应用）。
  cancelPendingKeybindingApply();
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  try { await cfg.update('keybindings.overrides', {}, vscode.ConfigurationTarget.Global); } catch { /* 忽略 */ }
  try { await cfg.update('keybindings.overrides', undefined, vscode.ConfigurationTarget.Workspace); } catch { /* 忽略 */ }
  try {
    const target = userKeybindingsPath();
    if (target && fs.existsSync(target)) {
      const text = fs.readFileSync(target, 'utf-8');
      const result = updateKeybindingsText(text, [], MANAGED_COMMANDS);
      if (result.changed) fs.writeFileSync(target, result.text, 'utf-8');
      removed = result.removed;
      outputChannel.info(logT('[Code::Blocks] Cleared the managed entries in the user keybindings.json (-{0})', removed));
    }
  } catch (err) {
    outputChannel.warn(logT('[Code::Blocks] Failed to clean keybindings.json: {0}', (err as Error).message));
  }
  applyKeybindings({ silent: true });
  cancelPendingKeybindingApply();
  return { ok: true, changed: removed > 0, added: 0, removed, message: i18n.t('Restored the defaults (cleared {0} managed entry(ies))', removed) };
}

/** 面板数据（行模型 + 路径 + cbStyle + 设置告警） */
function keybindingsPanelState(): KeybindingPanelState {
  const parsed = parseOverrides(vscode.workspace.getConfiguration('codeblocks').get('keybindings.overrides'));
  const target = userKeybindingsPath();
  let fileEntries: ReturnType<typeof readManagedEntries> = [];
  try {
    const text = target && fs.existsSync(target) ? fs.readFileSync(target, 'utf-8') : '';
    fileEntries = readManagedEntries(text, MANAGED_COMMANDS);
  } catch { /* 忽略读取失败 */ }
  const notices: string[] = [];
  for (const inv of parsed.invalid) notices.push(i18n.t('Invalid keybinding in the settings: {0} = {1} ({2})', inv.id, inv.value, inv.error));
  for (const u of parsed.unknown) notices.push(i18n.t('Unknown key name in the settings: {0} (it will be ignored)', u));
  return {
    rows: buildKeybindingRows(parsed.overrides, fileEntries, MANAGED_KEYBINDINGS),
    path: target ?? '',
    cbStyle: vscode.workspace.getConfiguration('codeblocks').get<boolean>('keybindings.cbStyle', false),
    notices,
  };
}

/** 打开可视化快捷键设置面板（命令与菜单共用） */
function openKeybindingPanel(): void {
  const uri = extContext?.extensionUri;
  if (!uri) return;
  KeybindingPanel.show(uri, {
    getState: () => keybindingsPanelState(),
    validate: validateChord,
    setOverride: (id, key) => setKeybindingOverride(id, key),
    clearOverride: (id) => setKeybindingOverride(id, undefined),
    resetAll: () => performKeybindingsReset({ confirm: true }),
    apply: async () => applyKeybindings(),
    check: () => void vscode.commands.executeCommand('codeblocks.keybindings.check'),
    openFile: () => {
      const p = userKeybindingsPath();
      if (p && fs.existsSync(p)) void vscode.commands.executeCommand('vscode.open', vscode.Uri.file(p));
      else vscode.window.showInformationMessage(i18n.t('The user keybindings.json does not exist yet (it is created automatically once you change any keybinding)'));
    },
    exportScheme: () => void vscode.commands.executeCommand('codeblocks.keybindings.export'),
    importScheme: () => void vscode.commands.executeCommand('codeblocks.keybindings.import'),
  });
}

/** 导出键位方案（D5） */
async function exportKeybindingScheme(): Promise<void> {
  const overrides = keybindingsOverrideMap();
  if (!overrides.size) {
    vscode.window.showWarningMessage(i18n.t('There are no custom keybindings to export (change any keybinding in the panel or settings first)'));
    return;
  }
  const uri = await vscode.window.showSaveDialog({
    filters: { 'JSON': ['json'] },
    saveLabel: i18n.t('Export Keybinding Scheme'),
    title: i18n.t('Export {0} custom keybinding(s)', overrides.size),
  });
  if (!uri) return;
  try {
    fs.writeFileSync(uri.fsPath, buildExportPayload(overrides), 'utf-8');
    vscode.window.showInformationMessage(i18n.t('Exported {0} keybinding(s) to {1}', overrides.size, uri.fsPath));
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Export failed: {0}', (err as Error).message));
  }
}

/** 导入键位方案（D5；合并或覆盖，非法/未知项忽略） */
async function importKeybindingScheme(): Promise<void> {
  const uris = await vscode.window.showOpenDialog({
    canSelectMany: false,
    filters: { 'JSON': ['json'] },
    openLabel: i18n.t('Import Keybinding Scheme'),
  });
  if (!uris?.length) return;
  let parsed: ReturnType<typeof parseImportPayload>;
  try {
    parsed = parseImportPayload(fs.readFileSync(uris[0].fsPath, 'utf-8'));
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Read failed: {0}', (err as Error).message));
    return;
  }
  if (parsed.error) { vscode.window.showErrorMessage(parsed.error); return; }
  if (!parsed.overrides.size) { vscode.window.showWarningMessage(i18n.t('The scheme contains no usable keybindings')); return; }
  const ignored = parsed.invalid.length + parsed.unknown.length;
  const mode = await vscode.window.showQuickPick(
    [
      { label: i18n.t('$(merge) Merge'), description: i18n.t('Keep the existing customizations; imported entries overwrite commands with the same name'), m: 'merge' },
      { label: i18n.t('$(replace) Overwrite'), description: i18n.t('Replace all existing customizations'), m: 'replace' },
    ],
    { placeHolder: i18n.t('Import {0} item(s){1}', parsed.overrides.size, ignored ? i18n.t(' ({0} invalid/unknown item(s) ignored)', ignored) : '') },
  );
  if (!mode) return;
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  const cur = cfg.get<Record<string, string>>('keybindings.overrides', {}) ?? {};
  const next = mode.m === 'merge'
    ? { ...cur, ...Object.fromEntries(parsed.overrides) }
    : Object.fromEntries(parsed.overrides);
  await cfg.update('keybindings.overrides', next, vscode.ConfigurationTarget.Global);
  const r = applyKeybindings();
  if (!r.ok) return;
  vscode.window.showInformationMessage(i18n.t('Imported {0} item(s) and applied{1}', parsed.overrides.size, ignored ? i18n.t(' ({0} item(s) ignored)', ignored) : ''));
  KeybindingPanel.refreshIfOpen();
}

/** 是否有打开的 C/C++ 源文件（用于判断是否值得重启 clangd 刷新诊断） */
function hasOpenSourceFile(): boolean {
  return vscode.window.visibleTextEditors.some((e) =>
    /\.(c|cpp|cc|cxx|h|hpp|hh|hxx)$/i.test(e.document.uri.fsPath),
  );
}

/**
 * clangd 扩展是否已激活（= 语言服务器已在跑）。
 * 重启只为"让已启动的服务器读新数据库/配置"——服务器没跑时无需唤醒（下次打开源文件会自然读到新配置）。
 */
function clangdExtensionActive(): boolean {
  try {
    return vscode.extensions.getExtension(CLANGD_EXTENSION_ID)?.isActive === true;
  } catch {
    return false;
  }
}

/** 当前打开的 C/C++ 文档（clangd 只重解析已打开文件） */
function openCppDocuments(): vscode.TextDocument[] {
  return vscode.workspace.textDocuments.filter((d) => !d.isClosed && isCppSourceFile(d.uri.fsPath));
}

/** 自动刷新开关（codeblocks.clangd.refreshOnExternalChange，默认开启） */
function clangdExternalRefreshEnabled(): boolean {
  return vscode.workspace.getConfiguration('codeblocks').get<boolean>('clangd.refreshOnExternalChange', true) !== false;
}

/** 头文件宏上下文开关（关闭时 watcher 也不需要为宏刷新常驻） */
function headerMacroContextEnabled(): boolean {
  try {
    return vscode.workspace.getConfiguration('codeblocks').get<string>('clangd.headerMacroContext', 'auto') !== 'off';
  } catch {
    return false;
  }
}

/** 焦点兜底日志开关（codeblocks.clangd.logExternalRefresh，默认关闭；只影响这条日志） */
function clangdExternalRefreshLogEnabled(): boolean {
  try {
    return vscode.workspace.getConfiguration('codeblocks').get<boolean>('clangd.logExternalRefresh', false) === true;
  } catch {
    return false;
  }
}

type ClangdReparseResult = 'sent' | 'not-running' | 'no-open-files' | 'failed';

/** 外部改动刷新的错误留痕：扩展停用/输出通道销毁后不得再抛错（否则会变成未处理拒绝） */
function logClangdRefreshError(err: unknown): void {
  try {
    outputChannel?.debug(logT('[Code::Blocks] Could not ask clangd to re-analyze the open files: {0}', (err as Error)?.message ?? String(err)));
  } catch {
    /* 扩展停用后输出通道已销毁：此时无处可写，忽略 */
  }
}

/**
 * 让 clangd 重解析已打开文件：发送一次 `textDocument/didSave`。
 *
 * clangd 的 `onDocumentDidSave` 会 `reparseOpenFilesIfNeeded(全部打开文件)`——使用编辑器草稿内容并
 * 重新读磁盘头文件，因此不写盘、不弄脏缓冲区、不重启语言服务器、不触发整库重建索引。
 * 这是 clangd 上游唯一无需重启的「外部改动后刷新诊断」入口（`workspace/didChangeWatchedFiles`
 * 不会重跑已打开文件的诊断，见 tools/clangdExternalRefresh.ts 顶部说明）。
 */
function sendClangdReparse(): ClangdReparseResult {
  const client = getClangdLanguageClient();
  if (!client || clangdClientStateOf(client) !== CLANGD_CLIENT_STATE_RUNNING) return 'not-running';
  const send = client.sendNotification;
  if (typeof send !== 'function') return 'not-running';
  const docs = openCppDocuments();
  if (!docs.length) return 'no-open-files';
  // 一个通知足够：clangd 收到任一打开文件的 didSave 后会重解析其全部打开文件
  const uri = docs[0].uri.toString();
  try {
    void Promise.resolve(send.call(client, 'textDocument/didSave', { textDocument: { uri } })).catch(logClangdRefreshError);
  } catch (err) {
    logClangdRefreshError(err);
    return 'failed';
  }
  return 'sent';
}

/**
 * 请求一次外部刷新（文件 watcher / 窗口焦点兜底共用）。
 * 构建中只登记，构建结束由 flushPendingClangdRestart 补执行。
 */
function requestClangdExternalRefresh(file: string, reason: 'file' | 'focus'): void {
  if (!clangdExternalRefreshEnabled()) return;
  if (vscode.workspace.getConfiguration('codeblocks').get<boolean>('clangd.enabled', true) === false) return;
  const client = getClangdLanguageClient();
  if (!client || clangdClientStateOf(client) !== CLANGD_CLIENT_STATE_RUNNING) return;
  if (!openCppDocuments().length) return;
  lastExternalChangePath = file;
  externalRefreshReason = reason;
  if (buildInProgress) {
    if (!pendingClangdExternalRefresh) {
      outputChannel.info(logT('[Code::Blocks] Build in progress; deferring the clangd re-analysis until it finishes'));
    }
    pendingClangdExternalRefresh = true;
    return;
  }
  clangdExternalRefresh?.request();
}

/** 合并器执行体：构建中被推迟的请求由 flushPendingClangdRestart 补跑 */
function runClangdExternalRefresh(): void {
  // 去抖窗口内设置/工程状态可能已变化：执行前再确认一次
  if (!clangdExternalRefreshEnabled()) return;
  if (vscode.workspace.getConfiguration('codeblocks').get<boolean>('clangd.enabled', true) === false) return;
  if (buildInProgress) {
    pendingClangdExternalRefresh = true;
    return;
  }
  const result = sendClangdReparse();
  if (result !== 'sent') return;
  const count = openCppDocuments().length;
  if (externalRefreshReason === 'focus') {
    if (clangdExternalRefreshLogEnabled()) {
      outputChannel.info(logT(
        '[Code::Blocks] Window focused; asked clangd to re-analyze {0} open C/C++ file(s) (covers workspace-external files or missed watcher events)',
        count,
      ));
    }
    return;
  }
  outputChannel.info(logT(
    '[Code::Blocks] External change detected in {0}; asked clangd to re-analyze {1} open C/C++ file(s)',
    lastExternalChangePath, count,
  ));
}

/**
 * 窗口获得焦点时的兜底刷新：覆盖工作区外 SDK 头、网络盘、被 files.watcherExclude 排除的目录，
 * 以及 watcher 漏掉的原子保存等事件。10s 节流；无变化时 clangd 复用 preamble/AST，成本主要是 stat。
 */
function requestClangdRefreshOnFocus(): void {
  if (!clangdExternalRefreshEnabled()) return;
  if (vscode.workspace.getConfiguration('codeblocks').get<boolean>('clangd.enabled', true) === false) return;
  const now = Date.now();
  if (!shouldRefreshClangdOnFocus(now, lastFocusClangdRefreshAt, CLANGD_FOCUS_REFRESH_MIN_INTERVAL_MS)) return;
  const client = getClangdLanguageClient();
  if (!client || clangdClientStateOf(client) !== CLANGD_CLIENT_STATE_RUNNING) return;
  if (!openCppDocuments().length) return;
  lastFocusClangdRefreshAt = now;
  requestClangdExternalRefresh('', 'focus');
}

/**
 * 工作区 C/C++ 文件 watcher 回调：把外部改动转成一次 clangd 重解析。
 *
 * - 非打开文件：外部改写/生成/删除 → 刷新；
 * - 已打开文件：本地保存已由 clangd 自己的 didSave 处理（RecentSaveTracker 宽限窗口）→ 跳过；
 *   其它来源（外部编辑器、git、脚本、VS Code 自动重载）→ 刷新。
 */
function handleWorkspaceCppFileEvent(uri: vscode.Uri): void {
  // 非 C/C++ 扩展名的宏定义文件由 definitionFileWatchers 覆盖（这里统一按“宏相关文件”判断）。
  if (!isCppLikeFile(uri.fsPath) && !macroNavigationIndex.isDefinitionFile(uri.fsPath)) return;
  if (vscode.workspace.getConfiguration('codeblocks').get<boolean>('clangd.enabled', true) === false) return;
  // 宏上下文刷新不依赖 clangd 是否正在运行：先登记重算，配置写入后由生成阶段决定重启/didSave。
  scheduleHeaderMacroContextRefresh(uri.fsPath);
  if (!clangdExternalRefreshEnabled()) return;
  if (!isCppSourceFile(uri.fsPath)) return;
  const client = getClangdLanguageClient();
  if (!client || clangdClientStateOf(client) !== CLANGD_CLIENT_STATE_RUNNING) return;
  const docs = openCppDocuments();
  if (!docs.length) return;
  const key = normPath(uri.fsPath);
  const fileIsOpen = vscode.workspace.textDocuments.some((d) => normPath(d.uri.fsPath) === key);
  if (!shouldRefreshClangdForExternalChange({
    enabled: true,
    clangdRunning: true,
    openCppFileCount: docs.length,
    fileIsOpen,
    savedLocallyRecently: recentLocalSaves.wasSavedRecently(key),
  })) return;
  requestClangdExternalRefresh(uri.fsPath, 'file');
}

/** 配置变化是否值得重启 clangd（设置开关 + clangd 集成启用 + 扩展已安装） */
function clangdConfigRestartEnabled(): boolean {
  if (!clangdExtensionPresent) return false;
  try {
    const cfg = vscode.workspace.getConfiguration('codeblocks');
    return cfg.get<boolean>('clangd.enabled', true) !== false
      && cfg.get<boolean>('clangd.restartOnConfigChange', true) !== false;
  } catch {
    return false;
  }
}

/**
 * 工程 `.clangd` / 用户级 `config.yaml` 外部变化：重启 clangd 才能让已打开文件应用新配置。
 *
 * clangd 不监听配置文件；`didSave` 在内容/头文件未变时不会重新发布诊断（实测：写 `.clangd`
 * 抑制 `-Wunused-function` 后 didSave 无新诊断，必须发生一次内容变更或重启）。
 * 扩展自身写 config.yaml 的事件由 lastSelfClangdConfigWriteAt 宽限窗口排除（那条路径已在
 * 生成逻辑里按需重启，避免启动恢复期间重复触发连接竞态）。
 */
function handleClangdConfigFileEvent(): void {
  if (!clangdConfigRestartEnabled()) return;
  if (isRecentSelfClangdConfigWrite(Date.now(), lastSelfClangdConfigWriteAt)) return;
  const client = getClangdLanguageClient();
  if (!client || clangdClientStateOf(client) !== CLANGD_CLIENT_STATE_RUNNING) return;
  if (!openCppDocuments().length) return;
  outputChannel.info(logT('[Code::Blocks] clangd configuration changed on disk; restarting clangd to apply it'));
  scheduleClangdRestart();
}

function createClangdConfigWatcher(pattern: string | vscode.RelativePattern): void {
  try {
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    const onEvent = (): void => handleClangdConfigFileEvent();
    watcher.onDidCreate(onEvent);
    watcher.onDidChange(onEvent);
    watcher.onDidDelete(onEvent);
    clangdConfigWatchers.push(watcher);
  } catch (err) {
    outputChannel.warn(logT('[Code::Blocks] Failed to watch the clangd configuration file: {0}', (err as Error)?.message ?? String(err)));
  }
}

function disposeCppFileWatcher(): void {
  cppFileWatcher?.dispose();
  cppFileWatcher = undefined;
}

function disposeClangdFileWatchers(): void {
  disposeCppFileWatcher();
  disposeDefinitionFileWatchers();
  for (const watcher of clangdConfigWatchers) watcher.dispose();
  clangdConfigWatchers = [];
}

/**
 * 按当前设置/扩展安装状态创建或销毁 clangd 相关 watcher：
 *  - C/C++ 文件 watcher 仅用于外部改动后重解析（refreshOnExternalChange）；
 *  - 配置 watcher 仅用于配置变化后重启（restartOnConfigChange）。
 * 未安装 clangd 扩展时两者都不创建，避免无意义的递归 watcher。
 */
function disposeDefinitionFileWatchers(): void {
  for (const w of definitionFileWatchers) w.watcher.dispose();
  definitionFileWatchers = [];
}

/**
 * 为非 C/C++ 扩展名的宏定义文件创建 per-file watcher。
 *
 * `-dD` 可以把宏定义解析到任意文件（`*.def`、`*.cfg`、无扩展名…），这些扩展名不在 C/C++
 * watcher glob 内，外部改写（git 切分支、脚本生成、其它编辑器）收不到事件。
 * 数量有上限：超限时只告警一次，避免 per-file watcher 泛滥。
 */
function reconcileDefinitionFileWatchers(): void {
  const wanted = new Set<string>();
  for (const file of macroNavigationIndex.definitionFiles()) {
    const ext = path.extname(file);
    if (isHeaderExtension(ext)) continue;      // 已被 C/C++ watcher 覆盖
    if (isCppSourceFile(file)) continue;
    wanted.add(normPath(file));
  }
  if (wanted.size > MAX_DEFINITION_FILE_WATCHERS) {
    outputChannel.warn(logT('[Code::Blocks] Too many macro definition files ({0}); watching only the first {1}', wanted.size, MAX_DEFINITION_FILE_WATCHERS));
  }
  const limited = [...wanted].slice(0, MAX_DEFINITION_FILE_WATCHERS);
  const limitedSet = new Set(limited);
  for (const w of [...definitionFileWatchers]) {
    if (!limitedSet.has(w.key)) {
      w.watcher.dispose();
      definitionFileWatchers = definitionFileWatchers.filter((x) => x !== w);
    }
  }
  const existing = new Set(definitionFileWatchers.map((w) => w.key));
  for (const key of limited) {
    if (existing.has(key)) continue;
    try {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(path.dirname(key)), path.basename(key)),
      );
      const onEvent = (uri: vscode.Uri): void => handleWorkspaceCppFileEvent(uri);
      watcher.onDidCreate(onEvent);
      watcher.onDidChange(onEvent);
      watcher.onDidDelete(onEvent);
      definitionFileWatchers.push({ key, watcher });
    } catch (err) {
      outputChannel.warn(logT('[Code::Blocks] Failed to watch the macro definition file {0}: {1}', key, (err as Error)?.message ?? String(err)));
    }
  }
}

function reconcileClangdFileWatchers(): void {
  const cfgEnabled = (() => {
    try {
      return vscode.workspace.getConfiguration('codeblocks').get<boolean>('clangd.enabled', true) !== false;
    } catch {
      return false;
    }
  })();
  if (clangdExtensionPresent && cfgEnabled && (clangdExternalRefreshEnabled() || headerMacroContextEnabled())) {
    if (!cppFileWatcher) {
      try {
        const watcher = vscode.workspace.createFileSystemWatcher(CPP_FILE_WATCH_GLOB);
        const onEvent = (uri: vscode.Uri): void => handleWorkspaceCppFileEvent(uri);
        watcher.onDidCreate(onEvent);
        watcher.onDidChange(onEvent);
        watcher.onDidDelete(onEvent);
        cppFileWatcher = watcher;
      } catch (err) {
        outputChannel.warn(logT('[Code::Blocks] Failed to watch workspace C/C++ files: {0}', (err as Error)?.message ?? String(err)));
      }
    }
  } else {
    disposeCppFileWatcher();
  }
  // 非 C/C++ 扩展名的宏定义文件单独监听（依赖已建立的导航索引）
  if (clangdExtensionPresent && cfgEnabled && headerMacroContextEnabled()) {
    reconcileDefinitionFileWatchers();
  } else {
    disposeDefinitionFileWatchers();
  }
  if (clangdConfigRestartEnabled()) {
    if (!clangdConfigWatchers.length) {
      createClangdConfigWatcher('**/.clangd');
      try {
        const cfgPath = clangdUserConfigPath();
        createClangdConfigWatcher(new vscode.RelativePattern(vscode.Uri.file(path.dirname(cfgPath)), path.basename(cfgPath)));
      } catch {
        /* 配置路径不可解析时仍保留工程 .clangd 监听 */
      }
    }
  } else {
    for (const watcher of clangdConfigWatchers) watcher.dispose();
    clangdConfigWatchers = [];
  }
}

/**
 * 重启 clangd（最佳努力；clangd 扩展未安装时静默忽略）；返回是否已成功发出重启命令。
 *
 * 注意不要直接调用：自动触发请走 scheduleClangdRestart()（合并窗口 + 最小间隔），
 * 否则连续两次 `clangd.restart` 会让 clangd 扩展在旧客户端命令注销前重新注册
 * `clangd.applyFix`，抛 "command 'clangd.applyFix' already exists" 并导致客户端启动失败。
 */
async function restartClangd(): Promise<boolean> {
  // 首选 LanguageClient.restart()：内部 await stop() 后才 start()，命令注销与注册严格串行，
  // 不会出现 clangd 扩展 restart 命令「dispose 旧客户端后立刻 create 新客户端」的重复注册竞态。
  const client = getClangdLanguageClient();
  if (client && typeof client.restart === 'function') {
    try {
      await client.restart();
      clangdClientSettledAt = Date.now();
      refreshInactiveRegions();
      return true;
    } catch (err) {
      outputChannel?.warn(logT('[Code::Blocks] Restarting clangd through its language client failed; falling back to the clangd.restart command ({0})', (err as Error)?.message ?? String(err)));
    }
  }
  try {
    await vscode.commands.executeCommand('clangd.restart');
    clangdClientSettledAt = Date.now();
    refreshInactiveRegions();
    return true;
  } catch (err) {
    const message = (err as Error)?.message ?? String(err);
    if (/already exists/i.test(message)) {
      // 与上一次重启撞车：等旧客户端完全释放后再试一次
      outputChannel?.warn(logT('[Code::Blocks] clangd restart raced with the previous client; retrying once ({0})', message));
      await new Promise((resolve) => setTimeout(resolve, CLANGD_RESTART_MIN_INTERVAL_MS));
      try {
        await vscode.commands.executeCommand('clangd.restart');
        refreshInactiveRegions();
        return true;
      } catch {
        return false;
      }
    }
    // 忽略：clangd 扩展不存在或命令不可用
    return false;
  }
}

/** 重启完成后立即修复 inactiveRegions 装饰（轮询兜底见 ClangdInactiveRegionsWatcher） */
function refreshInactiveRegions(): void {
  inactiveRegionsWatcher?.refresh();
}

/** clangd 扩展 v1 API 暴露的 LanguageClient（只读探测状态；restart 由本扩展在我方控制下调用） */
interface ClangdLanguageClientLike {
  /** vscode-languageclient State：1 = Stopped / 2 = Running / 3 = Starting */
  state?: number;
  /** 串行 stop() → start()；比 clangd 扩展的 restart 命令安全（后者 dispose 后立即 create） */
  restart?: () => Promise<void>;
  /** 原始 LSP 通知（用于 textDocument/didSave 触发 clangd 重解析已打开文件） */
  sendNotification?: (method: string, params: unknown) => Promise<void>;
}

/** 读取 clangd 扩展导出的 LanguageClient（旧版本无 getApi 时返回 undefined） */
function getClangdLanguageClient(): ClangdLanguageClientLike | undefined {
  try {
    const ext = vscode.extensions.getExtension(CLANGD_EXTENSION_ID);
    if (!ext?.isActive) return undefined;
    const api = (ext.exports as { getApi?: (version: number) => unknown } | undefined)?.getApi?.(1) as
      | { languageClient?: ClangdLanguageClientLike }
      | undefined;
    return api?.languageClient;
  } catch {
    return undefined;
  }
}

function clangdClientStateOf(client: ClangdLanguageClientLike | undefined): number | undefined {
  return client && typeof client.state === 'number' ? client.state : undefined;
}

/**
 * 等 clangd 客户端稳定再重启（详细语义见 tools/clangdRestart.ts）。
 *
 * clangd 扩展的 `clangd.restart` 只判断「是否正在启动」，随后 `dispose()` 旧客户端并立即 `create()` 新客户端。
 * 若旧客户端刚结束启动、命令注册尚未完成就 dispose，新客户端会在旧命令仍在册时重新注册
 * `clangd.applyFix`，抛 "command 'clangd.applyFix' already exists" → 客户端启动失败（语言服务器退出）。
 */
function waitForClangdClientReady(
  client: ClangdLanguageClientLike | undefined,
  allowStartWhenStopped = false,
): Promise<boolean> {
  // 客户端已稳定运行 > 3s：无需再等 2s 稳定期（宏修改后的立即重启主要收益在此）。
  const state = clangdClientStateOf(client);
  const stable = state === CLANGD_CLIENT_STATE_RUNNING
    && clangdClientSettledAt > 0
    && Date.now() - clangdClientSettledAt > CLANGD_STABLE_SETTLE_SKIP_MS;
  return waitForClangdRestartable(() => clangdClientStateOf(client), {
    allowStartWhenStopped,
    settleMs: stable ? 0 : undefined,
    onStartTimeout: () => outputChannel?.warn(logT('[Code::Blocks] clangd is still starting; skipping this restart to avoid a language-client race')),
  });
}

/**
 * 自动重启合并器：打开工程 / 切换活动工程 / 重新生成数据库常在同一秒内连续请求重启，
 * 合并为一次并保证最小间隔；执行前再等 clangd 客户端稳定，避免命令重复注册竞态。
 *
 * 单飞（见 tools/clangdRestart.ts）：上一次 restart 未结束时到达的请求**不会**并发排期，
 * 而是等本次结束后补跑一次——否则一次慢重启（等 Starting 最长 20s + 稳定期 + 撞车重试）会被下一次叠上来。
 * 执行层与判定层用同一套「重启有意义吗」的前提；不满足时留一行日志，避免"日志说在重启、实际没重启"。
 */
let clangdRestartRetries = 0;
let clangdRestartRetryTimer: ReturnType<typeof setTimeout> | undefined;

/** 取消未到期的有限重试（手动重启 / 扩展停用时调用） */
function clearClangdRestartRetry(): void {
  clangdRestartRetries = 0;
  if (clangdRestartRetryTimer) {
    clearTimeout(clangdRestartRetryTimer);
    clangdRestartRetryTimer = undefined;
  }
}

const clangdRestart = createClangdRestartCoalescer(async () => {
  // 未安装：clangd.restart 命令不存在，直接跳过并留痕（判定层的 hasConsumer 可能只因打开了源文件而为真）
  const clangdExt = vscode.extensions.getExtension(CLANGD_EXTENSION_ID);
  if (!clangdExt) {
    outputChannel.info(logT('[Code::Blocks] clangd restart skipped: the clangd extension is not installed'));
    return;
  }
  // 已安装但未激活 = 服务器没在跑：此时执行 clangd.restart 会让 clangd 扩展在 activate 期间
  // 与命令调用各自创建一个客户端（→ applyFix 重复注册）。打开源文件会按新数据库/配置自然启动，故跳过。
  if (!clangdExt.isActive) {
    outputChannel.info(logT('[Code::Blocks] clangd restart skipped: the clangd extension is idle (it starts on the next C/C++ file open and reads the new compile database / config then)'));
    return;
  }
  const client = getClangdLanguageClient();
  if (clangdClientStateOf(client) === CLANGD_CLIENT_STATE_STOPPED) {
    outputChannel.info(logT('[Code::Blocks] clangd restart skipped: the language client is stopped (it reads the new compile database / config when it starts again)'));
    return;
  }
  if (!(await waitForClangdClientReady(client))) {
    // 仍启动中 / 稳定期内又停止：有限重试，避免一次必要的重启被静默丢弃
    const retry = nextClangdRestartRetry(clangdRestartRetries);
    if (!retry.retry) {
      outputChannel.warn(logT('[Code::Blocks] clangd restart skipped after {0} retr(y/ies): the language client never became ready', clangdRestartRetries));
      return;
    }
    clangdRestartRetries = retry.attempt;
    outputChannel.warn(logT('[Code::Blocks] clangd restart deferred ({0}/{1}); retrying in {2}s', retry.attempt, CLANGD_RESTART_MAX_RETRIES, Math.round(retry.delayMs / 1000)));
    clangdRestartRetryTimer = setTimeout(() => {
      clangdRestartRetryTimer = undefined;
      clangdRestart.request();
    }, retry.delayMs);
    return;
  }
  clearClangdRestartRetry();
  await restartClangd();
});

/**
 * 请求重启 clangd：构建进行中只登记，构建结束（flushPendingClangdRestart）再执行。
 * 目的：避免 clangd 整库重索引与编译进程同时跑，拉高构建期 CPU 峰值。
 */
function scheduleClangdRestart(): void {
  if (buildInProgress) {
    pendingClangdRestart = true;
    outputChannel.info(logT('[Code::Blocks] Build in progress; deferring the clangd restart until it finishes (avoids index/compile CPU contention)'));
    return;
  }
  clangdRestart.request();
}

/**
 * 宏 `-D` 变化后的立即重启：短合并窗口 + 不设最小间隔（仍单飞 + 稳定期保护）。
 * clangd 不监听 config.yaml，必须重启才能应用新的宏环境；常规 1.5s/5s 会明显拖慢反馈。
 */
function scheduleImmediateClangdRestart(): void {
  if (buildInProgress) {
    pendingClangdRestart = true;
    outputChannel.info(logT('[Code::Blocks] Build in progress; deferring the clangd restart until it finishes (avoids index/compile CPU contention)'));
    return;
  }
  clangdRestart.request({ debounceMs: 200, minIntervalMs: 0 });
}

/** 构建结束：补执行构建期间被推迟的 clangd 重启（无待处理项时零操作） */
function flushPendingClangdRestart(): void {
  if (buildInProgress) return;
  if (pendingClangdExternalRefresh) {
    pendingClangdExternalRefresh = false;
    clangdExternalRefresh?.request();
  }
  const restart = pendingClangdRestart;
  const regen = pendingClangdGeneration;
  const regenInteractive = pendingClangdGenerationInteractive;
  pendingClangdRestart = false;
  pendingClangdGeneration = false;
  pendingClangdGenerationInteractive = false;
  if (regen) {
    // 生成链路自身会在数据库变化时调度重启，这里不再额外重启（避免整库重复索引）
    outputChannel.info(logT('[Code::Blocks] Build finished; generating the compile database deferred during the build'));
    void runClangdGeneration(regenInteractive);
    return;
  }
  if (!restart) return;
  outputChannel.info(logT('[Code::Blocks] Build finished; restarting clangd to apply the new compile database'));
  clangdRestart.request();
}

/**
 * G3：codeblocks.build.persistLog 变更提醒。
 * 输出通道类型在激活期创建（普通通道 ⇄ 日志通道），中途切换需重建通道且会清空当前输出，
 * 故不做热切换，只提示重载窗口（给一键重载按钮，避免用户以为设置没生效）。
 */
/**
 * 切换运行时界面语言（命令 `codeblocks.ui.switchLanguage`）。
 *
 * 三态：跟随 VS Code 显示语言 / 始终英文 / 始终中文（简体）→ 写全局设置 `codeblocks.ui.language`。
 * 运行时文案（弹窗/QuickPick/状态栏/面板标题）写入后即时生效（设置监听刷新语言缓存）；
 * 静态贡献项（命令标题、设置界面描述、视图名）由 VS Code 按显示语言解析 package.nls.*.json，
 * **无法**运行时切换 ⇒ 提示用户可重载窗口（重载只为让显示语言解析生效，不是本设置有缓存）。
 */
async function switchUiLanguage(): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  const current = cfg.get<string>(i18n.LANGUAGE_SETTING, 'auto');
  const languageName = (value: i18n.UiLanguageSetting): string => {
    if (value === 'en') return 'English';
    if (value === 'zh-cn') return i18n.t('Always Chinese (Simplified)');
    return i18n.t('Follow the VS Code display language');
  };
  const items: (vscode.QuickPickItem & { value: i18n.UiLanguageSetting })[] = [
    {
      label: i18n.t('Follow the VS Code display language'),
      detail: i18n.t('Runtime text follows the VS Code display language'),
      value: 'auto',
    },
    { label: 'English', detail: i18n.t('Force English runtime text'), value: 'en' },
    { label: i18n.t('Chinese (Simplified)'), detail: i18n.t('Force Chinese (Simplified) runtime text'), value: 'zh-cn' },
  ];
  for (const it of items) {
    if (it.value === current) it.description = i18n.t('Current');
  }
  const picked = await vscode.window.showQuickPick(items, {
    title: i18n.t('Switch UI Language…'),
    placeHolder: i18n.t('Runtime UI language'),
  });
  if (!picked) return;
  await cfg.update(i18n.LANGUAGE_SETTING, picked.value, vscode.ConfigurationTarget.Global);
  // update() 会触发设置监听（即时生效）；显式刷新一次以覆盖「值未变化 / 监听未派发」的宿主差异
  i18n.refreshUiLanguage();
  refreshStatusBars();
  refreshOpenPanelsForLanguage();
  const pick = await vscode.window.showInformationMessage(
    i18n.t(
      'UI language: {0}. Command titles and the Settings UI follow the VS Code display language — reload the window to apply them.',
      languageName(picked.value),
    ),
    i18n.t('Reload Window'),
  );
  if (pick === i18n.t('Reload Window')) {
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
  }
}

/**
 * 语言切换后刷新已打开面板的**标题**（正文与标签在下次打开时按新语言渲染）。
 * 刻意不重渲染 HTML：工程属性面板的编辑态只存在于 WebView（未保存的改动会被整体丢弃），
 * 而语言属于外观偏好，不值得冒丢改动的风险。
 */
function refreshOpenPanelsForLanguage(): void {
  ProjectPropertiesPanel.refreshTitleIfOpen();
  KeybindingPanel.refreshTitleIfOpen();
  BuildOptionsPanel.refreshTitleIfOpen();
  RunTargetsPanel.refreshTitleIfOpen();
}

async function promptReloadForPersistLog(): Promise<void> {
  const on = vscode.workspace.getConfiguration('codeblocks').get<boolean>('build.persistLog', false);
  const pick = await vscode.window.showWarningMessage(
    i18n.t('codeblocks.build.persistLog has been turned {0}; reload the window to apply.', on ? i18n.t('On (log written to disk, kept across sessions)') : i18n.t('Off (cleared on window reload)')),
    i18n.t('Reload Window'), i18n.t('Later'),
  );
  if (pick === i18n.t('Reload Window')) {
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
  }
}

/**
 * G4：clangd.enabled 关闭提醒（true → false）。
 * 扩展只是停止「生成/更新」用户级 config.yaml，已写入的片段仍会被 clangd 读取（继续用旧编译数据库），
 * 且片段是用户级配置（优先级高于项目 .clangd），不清理就等于设置没生效 ⇒ 提示如何让其失效。
 */
async function promptClangdDisabledLeftover(): Promise<void> {
  const fragments = listManagedFragments(readClangdUserConfigText());
  if (!fragments.length) return; // 从未写过片段 ⇒ 无遗留，静默
  const pick = await vscode.window.showWarningMessage(
    i18n.t('codeblocks.clangd.enabled is off: the extension no longer generates/updates the clangd config, but in the user-level clangd config.yaml')
    + i18n.t('{0} extension fragment(s) will still be read (clangd keeps analyzing with the old compile database).', fragments.length)
    + i18n.t('To disable it completely, open that config and delete the `# >>> codeblocks-vscode …` marker block.'),
    i18n.t('Open clangd Config'), i18n.t('Later'),
  );
  if (pick === i18n.t('Open clangd Config')) {
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(clangdUserConfigPath()));
      await vscode.window.showTextDocument(doc, { preview: false });
    } catch {
      outputChannel.warn(logT('[Code::Blocks] Cannot open the clangd config: {0}', clangdUserConfigPath()));
    }
  }
}

/**
 * 是否存在被多个工程共享的文件（同一源文件出现在多个 .cbp 中）。
 * P3：结果按索引代缓存（invalidateOwnerIndex 失效），不再每次活动工程切换全量重扫。
 * 语义保留旧实现：统计 项目文件 + 目标文件（path.normalize + 小写）。
 */
function hasSharedFiles(): boolean {
  if (sharedFilesCache === undefined) {
    const seen = new Set<string>();
    let shared = false;
    for (const p of openProjects) {
      const local = new Set<string>();
      const addAll = (files: ProjectFile[]) => {
        for (const f of files) {
          local.add(path.normalize(f.absolutePath).toLowerCase());
        }
      };
      addAll(p.files);
      for (const t of p.buildTargets) addAll(t.files);
      for (const key of local) {
        if (seen.has(key)) {
          shared = true;
          break;
        }
        seen.add(key);
      }
      if (shared) break;
    }
    sharedFilesCache = shared;
  }
  return sharedFilesCache;
}

/**
 * 将活动工程同步到当前活动编辑器所属工程（文件被多个/零个工程拥有时保持现状）。
 * P3 热路径优化：
 *  1) 精确匹配改用属主索引 O(1) 查表（旧实现每次 O(项目×文件) normPath 扫描）；
 *  2) 同一文件重复触发（输出面板/调试控制台焦点切换等）由 lastSyncMemo 短路。
 */
function syncActiveProjectToEditor(): void {
  const fsPath = vscode.window.activeTextEditor?.document?.uri?.fsPath;
  if (!fsPath) return;
  if (lastSyncMemo && lastSyncMemo.fsPath === fsPath) {
    const cached = lastSyncMemo.owner;
    if (cached && cached.filename !== activeProject?.filename) {
      setActiveProject(cached, { persist: true });
    }
    return;
  }
  const norm = normPath(fsPath);
  // 精确匹配优先：文件被唯一工程收录时才切换
  let owner = findSoleOwner(ownerPathIndex(), fsPath);
  if (!owner) {
    // 回退：按工程树（commonTopLevelPath）唯一包含判断
    const treeOwners = openProjects.filter((p) => {
      const root = normPath(p.commonTopLevelPath || p.basePath).replace(/\/+$/, '');
      return !!root && (norm === root || norm.startsWith(root + '/'));
    });
    if (treeOwners.length === 1) owner = treeOwners[0];
  }
  lastSyncMemo = { fsPath, owner };
  if (owner && owner.filename !== activeProject?.filename) {
    setActiveProject(owner, { persist: true });
  }
}

/** 计算多个目录的公共祖先目录（Windows 大小写不敏感比较，返回带尾分隔符） */
function commonAncestor(dirs: string[]): string {
  if (!dirs.length) return '';
  const norm = dirs.map((d) => path.resolve(d).split(path.sep));
  const first = norm[0];
  let prefix: string[] = [];
  for (let i = 0; i < first.length; i++) {
    const seg = first[i].toLowerCase();
    if (norm.every((p) => (p[i] ?? '').toLowerCase() === seg)) {
      prefix.push(first[i]);
    } else {
      break;
    }
  }
  let dir = prefix.join(path.sep);
  if (!dir.endsWith(path.sep)) dir += path.sep;
  return dir;
}

/** 路径短哈希（用于缓存目录命名） */
function hashPath(p: string): string {
  return crypto.createHash('md5').update(p.replace(/\\/g, '/').toLowerCase()).digest('hex').slice(0, 12);
}

/** 从烘焙后的编译命令中提取 -I 目录并解析为绝对路径（供头文件回退 flag 使用） */
function extractAbsoluteIncludeDirs(entries: CompileCommandEntry[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of entries) {
    // 兼容 -Ipath / -I "path" / -I"path" 三种写法（含空格路径）
    const re = /-I\s*"([^"]+)"|-I\s*([^\s"]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(e.command)) !== null) {
      const raw = m[1] ?? m[2];
      if (!raw) continue;
      const abs = path.resolve(e.directory, raw);
      const norm = path.normalize(abs);
      if (!seen.has(norm)) {
        seen.add(norm);
        out.push(abs);
      }
    }
  }
  return out;
}

/** 从项目 + 目标编译选项中提取影响 multilib / 目标架构的 flag（供 GCC include 查询选择正确系统头目录） */
function extractMultilibFlags(project: Project, target?: BuildTarget): string[] {
  const opts = [...(project.compilerOptions ?? []), ...(target?.compilerOptions ?? [])];
  const re = /^-(march|mcpu|mfpu|mfloat-abi|mabi|mtune)=/;
  const out: string[] = [];
  for (const o of opts) {
    const t = o.trim();
    if (re.test(t)) out.push(t);
  }
  return out;
}

/**
 * 判断一个文件是否可能影响头文件宏环境（保存/外部修改后需要重算宏上下文）。
 *
 * 判定**与文件名/扩展名无关**，只要满足任一条件即参与：
 *  - 已被索引记录为「注入宏的定义文件」（`-dD` 可解析到任意文件名：`*.def`、`*.cfg`、无扩展名…）；
 *  - 工程 Unit 中的文件；
 *  - 位于工程根、工程 include 目录、或系统 include 目录之下（SDK/工具链头同样能改变宏值）；
 *  - 是快照已收录的编译单元（改源文件的 `#include` 会改变前置头识别结果）。
 */
function isMacroRelevantFile(file: string): boolean {
  if (!file) return false;
  if (macroNavigationIndex.isDefinitionFile(file)) return true;
  const key = normPath(file);
  for (const p of openProjects) {
    if (p.files.some((f) => normPath(f.absolutePath) === key)) return true;
  }
  if (lastClangdSnapshot) {
    const roots = [
      ...lastClangdSnapshot.orderedProjects.map((p) => p.commonTopLevelPath || p.basePath),
      ...lastClangdSnapshot.projects.flatMap((d) => d.includeDirs),
      ...lastClangdSnapshot.systemIncludesAll,
    ];
    for (const root of roots) {
      const r = normPath(root).replace(/\/+$/, '');
      if (r && (key === r || key.startsWith(r + '/'))) return true;
    }
    for (const entry of lastClangdSnapshot.entries) {
      if (normPath(entry.file) === key) return true;
    }
  }
  // 快照尚未建立（首次生成前）：退回工程根判定，避免漏掉首轮保存
  for (const p of openProjects) {
    const root = normPath(p.commonTopLevelPath || p.basePath).replace(/\/+$/, '');
    if (root && (key === root || key.startsWith(root + '/'))) return true;
  }
  return false;
}

/** 是否为 C/C++ 文件（watcher 事件的第一道过滤；非 C 扩展名的定义文件由额外 watcher 覆盖） */
function isCppLikeFile(file: string): boolean {
  return isCppSourceFile(file) || isHeaderExtension(path.extname(file));
}

/**
 * 触发宏上下文刷新（去抖；返回是否登记了刷新）。
 *
 * 计划分级（与具体文件名无关）：
 *  - 快照仍有效 ⇒ 快应用（复用编译命令与系统 include，只重算宏上下文/导航索引）：定义文件 120ms，其它宏相关文件 250ms；
 *  - 快照失效 / 生成中 ⇒ 全量生成（500ms），由生成阶段自己判断是否重启。
 */
function scheduleHeaderMacroContextRefresh(file: string): boolean {
  if (!isMacroRelevantFile(file)) return false;
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  if (cfg.get<string>('clangd.headerMacroContext', 'auto') === 'off') return false;
  if (cfg.get<boolean>('clangd.enabled', true) === false) return false;
  if (!openProjects.length) return false;
  const trackedDefinition = macroNavigationIndex.isDefinitionFile(file);
  const fast = canFastRefreshMacroContext();
  if (headerMacroContextRefreshTimer) clearTimeout(headerMacroContextRefreshTimer);
  headerMacroContextRefreshFast = fast;
  headerMacroContextRefreshTimer = setTimeout(() => {
    headerMacroContextRefreshTimer = undefined;
    const useFast = headerMacroContextRefreshFast;
    headerMacroContextRefreshFast = false;
    if (useFast && refreshMacroContextFast()) return;
    void generateClangdForWorkspace();
  }, fast ? (trackedDefinition ? 120 : 250) : 500);
  return true;
}

/**
 * 为整个工作区生成 clangd 所需的 compile_commands.json（写到工作区外的缓存目录），
 * 并更新用户级 clangd 配置（config.yaml，If.PathMatch 按工程树作用域指向缓存目录）。
 * 不生成/修改工作区内的 .clangd 或 compile_commands.json，不影响用户自有文件。
 * 带去抖 + 单飞：打开多个项目会连续触发，合并为一次，避免并发写同一文件。
 */
async function generateClangdForWorkspace(interactive = false): Promise<void> {
  if (sessionRestoreInProgress) clangdGenerationFromRestore = true;
  if (clangdGenTimer) clearTimeout(clangdGenTimer);
  clangdGenTimer = setTimeout(() => {
    clangdGenTimer = undefined;
    void runClangdGeneration(interactive);
  }, 150);
}

/**
 * 生成快照签名：工程文件/目标/编译器/相关设置任一变化都必须回退全量生成。
 * 编辑任意头/源文件不改变这些输入 ⇒ 签名一致 ⇒ 可走宏快应用。
 */
function clangdSnapshotSignature(): string {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  const settings = [
    ...CLANGD_GENERATED_KEYS.map((k) => [k, cfg.get(k)] as const),
    ['codeblocks.compilerId', cfg.get('compilerId')] as const,
    ['codeblocks.masterPath', cfg.get('masterPath')] as const,
    ['codeblocks.compilerPrograms', cfg.get('compilerPrograms')] as const,
  ];
  const projects = openProjects.map((p) => ({
    filename: p.filename,
    basePath: p.basePath,
    commonTopLevelPath: p.commonTopLevelPath,
    compilerId: p.compilerId,
    targets: p.buildTargets.map((t) => ({ title: t.title, compilerId: t.compilerId })),
    files: p.files.map((f) => f.absolutePath),
  }));
  return JSON.stringify({ settings, projects, active: activeProject?.filename ?? '' });
}

/** 是否可以走快应用（快照有效且输入未变化） */
function canFastRefreshMacroContext(): boolean {
  if (!lastClangdSnapshot) return false;
  if (buildInProgress || clangdGenRunning) return false;
  if (vscode.workspace.getConfiguration('codeblocks').get<boolean>('clangd.enabled', true) === false) return false;
  if (!detectClangd()) return false;
  return lastClangdSnapshot.signature === clangdSnapshotSignature();
}

/** 宏相关文件变化后的快应用：复用生成快照，只重算宏上下文并立即重启 clangd；返回是否已处理 */
function refreshMacroContextFast(): boolean {
  const snapshot = lastClangdSnapshot;
  if (!snapshot || !canFastRefreshMacroContext()) return false;
  const started = Date.now();
  void (async () => {
    await applyClangdSnapshot(snapshot, {
      interactive: false,
      restartReason: undefined,
      fromSessionRestore: false,
    });
    outputChannel.debug(logT('[Code::Blocks] Header macro refresh (fast): {0} ms', Date.now() - started));
  })();
  return true;
}

/** 设置项三态解析：'default' → undefined（该键不写入片段，交给 clangd 默认值/用户配置） */
function triStateBoolean(v: string): boolean | undefined {
  if (v === 'true' || v === 'yes' || v === 'on') return true;
  if (v === 'false' || v === 'no' || v === 'off') return false;
  return undefined;
}

/** 设置项枚举解析：'default'/'omit' → undefined（不写该键）；否则取映射值（键统一小写比较） */
function enumOrUndefined<T extends string>(v: string, map: Record<string, T>): T | undefined {
  return map[String(v).toLowerCase()];
}

/** clangd 默认压制项（与 package.json 里 codeblocks.clangd.suppressedWarnings 的默认值一致） */
const SUPPRESSED_WARNINGS_DEFAULT = ['-Wunused-function', 'redefinition_different_typedef'];

/** 去重（保持原有顺序；clangd 片段里重复项无意义，还会把片段撑长） */
function dedupeStrings(list: string[]): string[] {
  const out: string[] = [];
  for (const v of list) {
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/**
 * 读取「字符串数组」设置（容错）：手改 settings.json 时容易把数组写成字符串
 * （如 `"codeblocks.clangd.suppressedWarnings": "-Wunused-function, -Wempty-body"`，VS Code 不强制类型）
 * 或写成非数组。字符串按逗号/分号/空白拆分，非数组回退设置默认值；两者都在输出通道留痕——
 * 否则「设置里配了却没写进 config.yaml」无从排查（片段里会出现单字符压制项）。
 * 顺带 trim、去空、去重。返回可直接写入片段的列表。
 */
function readStringArraySetting(cfg: vscode.WorkspaceConfiguration, key: string, fallback: string[]): string[] {
  const raw = cfg.get<unknown>(key, fallback);
  let value: string[];
  let fix = '';
  if (Array.isArray(raw)) {
    value = dedupeStrings(raw.map((v) => String(v).trim()).filter(Boolean));
  } else if (typeof raw === 'string') {
    value = dedupeStrings(raw.split(/[,;\s]+/).map((v) => v.trim()).filter(Boolean));
    fix = i18n.t('Detected a string (split on commas/semicolons/whitespace)');
  } else {
    value = dedupeStrings(fallback.map((v) => String(v).trim()).filter(Boolean));
    fix = i18n.t('Invalid type (fell back to the default)');
  }
  if (fix) {
    outputChannel.warn(logT('[Code::Blocks] Setting codeblocks.{0} {1} → {2}', key, fix, JSON.stringify(value)));
  }
  return value;
}

/** VS Code 的 clangd.arguments 里是否已包含 --query-driver（工作区/用户/默认值任一层级有即算） */
function clangdArgsHaveQueryDriver(): boolean {
  const inspected = vscode.workspace.getConfiguration('clangd').inspect<string[]>('arguments');
  const all = [
    ...(inspected?.defaultValue ?? []),
    ...(inspected?.globalValue ?? []),
    ...(inspected?.workspaceValue ?? []),
    ...(inspected?.workspaceFolderValue ?? []),
  ];
  return all.some((a) => typeof a === 'string' && a.startsWith('--query-driver'));
}

/**
 * 清理 clangd 遗留配置（命令入口）：
 * ① 扩展片段中作用域目录/编译数据库已不存在者（历史残留）；
 * ② 扩展缓存目录里已无对应片段的孤儿 compile_commands.json 目录（可重建）。
 * 先打印明细与数量，用户确认后执行；全程只触碰扩展自己的标记块与缓存目录。
 */
async function cleanClangdConfigInteractive(): Promise<void> {
  const stale = findStaleClangdFragments(readClangdUserConfigText());
  const cacheRoot = extContext ? path.join(extContext.globalStorageUri.fsPath, 'clangd') : '';
  const referenced = new Set(listManagedFragments(readClangdUserConfigText()).map((f) => f.databaseDir));
  const orphanDirs: string[] = [];
  if (cacheRoot && fs.existsSync(cacheRoot)) {
    for (const e of fs.readdirSync(cacheRoot, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const dir = path.join(cacheRoot, e.name);
      if (!referenced.has(dir.replace(/\\/g, '/'))) orphanDirs.push(dir);
    }
  }

  outputChannel.show(true);
  outputChannel.info(logT('[Code::Blocks] clangd config check: {0} stale fragment(s), {1} orphan cache directory(ies)', stale.length, orphanDirs.length));
  for (const s of stale) {
    outputChannel.info(logT('[Code::Blocks]   Stale fragment {0} ← {1} ({2})', s.hash, s.scopeDir, s.reason === 'scope-missing' ? logT('scope directory does not exist') : logT('compile database directory does not exist')));
  }
  for (const d of orphanDirs) outputChannel.info(logT('[Code::Blocks]   Orphan cache {0}', d));

  if (!stale.length && !orphanDirs.length) {
    vscode.window.showInformationMessage(i18n.t('clangd config is clean: no stale fragments or cache directories to remove'));
    return;
  }
  const pick = await vscode.window.showWarningMessage(
    i18n.t('Will clean {0} stale clangd config fragment(s) and {1} orphan cache directory(ies) (your own configuration is unaffected; the cache is rebuilt the next time the project is opened). See the output channel for details.', stale.length, orphanDirs.length),
    { modal: true },
    i18n.t('Clean now'),
  );
  if (pick !== i18n.t('Clean now')) return;

  const { removed } = cleanStaleClangdFragments();
  let cacheRemoved = 0;
  for (const d of orphanDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
      cacheRemoved++;
    } catch (err) {
      outputChannel.warn(logT('[Code::Blocks] Failed to delete the cache directory (can be ignored): {0} — {1}', d, (err as Error).message));
    }
  }
  outputChannel.info(logT('[Code::Blocks] Cleaned: {0} config fragment(s), {1} cache directory(ies)', removed.length, cacheRemoved));
  vscode.window.showInformationMessage(i18n.t('Cleaned {0} stale clangd config fragment(s) and {1} orphan cache directory(ies)', removed.length, cacheRemoved));
}

/**
 * 配置 clangd 的 --query-driver（交叉编译器保真）：
 * 让 clangd 直接向工程的交叉 gcc 查询系统头/目标信息（stddef.h 等与真实工具链一致），
 * 替代扩展手写 -isystem/--target 的迂回方案。写入 VS Code 的 clangd.arguments（合并去重）。
 */
async function applyClangdQueryDriverInteractive(): Promise<void> {
  const project = activeProject;
  if (!project) {
    vscode.window.showWarningMessage(i18n.t('Open a Code::Blocks project first (needed to derive the cross-compiler path)'));
    return;
  }
  const compilerId = project.buildTargets[0]?.compilerId ?? project.compilerId;
  const compiler = getCompiler(compilerId);
  // 裸程序名 + masterPath → 完整路径（否则 dirname('gcc.exe') = '.'，写出的 --query-driver=./* 无效）
  const cPath = resolveCompilerProgram(compiler.programs.C || compiler.programs.CPP, compiler.masterPath);
  if (!cPath) {
    vscode.window.showWarningMessage(i18n.t('Compiler "{0}" has no usable compiler program path, cannot derive --query-driver', compiler.name));
    return;
  }
  const dir = path.dirname(cPath).replace(/\\/g, '/');
  const arg = `--query-driver=${dir}/*`;
  const cfg = vscode.workspace.getConfiguration('clangd');
  const inspected = cfg.inspect<string[]>('arguments');
  const current = inspected?.workspaceValue ?? inspected?.globalValue ?? inspected?.defaultValue ?? [];
  const next = current.includes(arg) ? current : [...current, arg];

  const target = await vscode.window.showQuickPick(
    [
      { label: i18n.t('Write to the workspace settings (recommended)'), description: i18n.t('.vscode/settings.json —— affects only this project'), id: 'workspace' },
      { label: i18n.t('Write to the user settings'), description: i18n.t('Affects all workspaces (including other, non-Code::Blocks projects)'), id: 'global' },
      { label: i18n.t('Copy to the clipboard only'), description: i18n.t('Paste it into the settings yourself'), id: 'clipboard' },
    ],
    { placeHolder: i18n.t('Will write clangd.arguments: {0}', arg) },
  );
  if (!target) return;

  if (target.id === 'clipboard') {
    await vscode.env.clipboard.writeText(JSON.stringify({ 'clangd.arguments': next }, null, 2));
    vscode.window.showInformationMessage(i18n.t('clangd.arguments copied to the clipboard'));
    return;
  }
  const cfgTarget = target.id === 'global' ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace;
  const ok = await vscode.window.showWarningMessage(
    i18n.t('Merge {0} into clangd.arguments (keeping the existing {1} item(s)) and write to the {2} settings? Also set CompileFlags.BuiltinHeaders to QueryDriver (you can change codeblocks.clangd.builtinHeaders later)?', arg, current.length, target.id === 'global' ? i18n.t('User') : i18n.t('Workspace')),
    { modal: true },
    i18n.t('Write to settings'),
  );
  if (ok !== i18n.t('Write to settings')) return;
  await cfg.update('arguments', next, cfgTarget);
  outputChannel.info(logT('[Code::Blocks] clangd.arguments written ({0} settings): {1}', target.id === 'global' ? logT('User') : logT('Workspace'), arg));
  const useBuiltin = await vscode.window.showInformationMessage(
    i18n.t('--query-driver has been written. Also set codeblocks.clangd.builtinHeaders to queryDriver (to use the cross toolchain\'s builtin headers)?'),
    i18n.t('Set as queryDriver'),
    i18n.t('Not now'),
  );
  if (useBuiltin === i18n.t('Set as queryDriver')) {
    await vscode.workspace.getConfiguration('codeblocks').update('clangd.builtinHeaders', 'queryDriver', vscode.ConfigurationTarget.Workspace);
    void generateClangdForWorkspace();
  }
}

async function runClangdGeneration(interactive: boolean): Promise<void> {
  // 构建进行中：只登记，构建结束（flushPendingClangdRestart）再生成。
  // 理由见 pendingClangdGeneration 注释（同步 spawn 交叉编译器 + 与编译抢 CPU）。
  if (buildInProgress) {
    pendingClangdGeneration = true;
    pendingClangdGenerationInteractive = pendingClangdGenerationInteractive || interactive;
    outputChannel.info(logT('[Code::Blocks] Build in progress; deferring compile-database generation until it finishes'));
    return;
  }
  // 生成进行中：记下待重跑（合并为一次），跑完后再执行一次，避免「生成期间改设置」被静默丢弃
  if (clangdGenRunning) {
    clangdGenPending = true;
    if (interactive) clangdGenPendingInteractive = true;
    return;
  }
  clangdGenRunning = true;
  try {
    let runInteractive = interactive;
    for (;;) {
      clangdGenPending = false;
      clangdGenPendingInteractive = false;
      await generateClangdForWorkspaceInternal(runInteractive);
      if (!clangdGenPending) break;
      runInteractive = clangdGenPendingInteractive || runInteractive;
    }
  } finally {
    clangdGenRunning = false;
    clangdGenPending = false;
    clangdGenPendingInteractive = false;
  }
}

async function generateClangdForWorkspaceInternal(interactive: boolean): Promise<void> {
  // 捕获本次是否由「活动工程切换 / 编译器设置变化」触发（用于 DB 变化后决定是否重启 clangd）
  const restartReason = restartClangdReason;
  restartClangdReason = undefined;
  const fromSessionRestore = clangdGenerationFromRestore;
  clangdGenerationFromRestore = false;
  try {
    if (!extContext) return;
    // 工程/编译器/设置变化后的全量生成：清空宏上下文缓存，避免沿用旧工程结构的结果。
    resetHeaderMacroContextCaches();
    const cfg = vscode.workspace.getConfiguration('codeblocks');
    const clangdEnabled = cfg.get<boolean>('clangd.enabled', true);
    if (!clangdEnabled) {
      fallbackEnabled = true; // clangd 集成禁用，启用兜底补全
      clangdDiagnosticsEnabled = false;
      macroNavigationIndex = new MacroNavigationIndex();
      lastClangdSnapshot = undefined;
      outputChannel.warn(logT('[Code::Blocks] clangd integration is disabled (codeblocks.clangd.enabled = false)'));
      return;
    }

    // 手动生成（命令/交互式）：顺手清掉检测缓存 —— 刚通过 clangd 扩展下载/安装完时也能立刻被检测到
    if (interactive) clearClangdDetectionCache();
    const clangd = detectClangd();
    fallbackEnabled = !clangd; // 检测到 clangd 则禁用兜底补全，避免重复提示
    // D-10：仅当 clangd **扩展**已安装时才让出 Problems 诊断——只有 clangd 二进制（例如仅装了 LLVM）而扩展
    // 未安装/被禁用时，构建引擎必须继续写 Problems，否则编译警告/错误对用户完全不可见
    // （实测：日志有 warning 而 Problems 0 条）。vscode.extensions.getExtension 对未安装/被禁用的扩展返回 undefined。
    clangdDiagnosticsEnabled = !!clangd && !!vscode.extensions.getExtension(CLANGD_EXTENSION_ID);

    if (!openProjects.length) {
      macroNavigationIndex = new MacroNavigationIndex();
      lastClangdSnapshot = undefined;
      // 启动/设置变更触发的静默生成：无工程直接返回；命令/菜单手动触发时给出提示，避免“点了没反应”
      if (interactive) vscode.window.showWarningMessage(i18n.t('Open a Code::Blocks project (.cbp) first'));
      return;
    }

    // 收集所有打开项目的编译单元（每项目用其编译器 + 该系统 include 路径）。
    // 活动工程排最前：共享文件（同文件出现在多个工程）时保留活动工程的编译命令（对齐 CodeBlocks 活动工程决定 flag）。
    const orderedProjects = [
      ...openProjects.filter((p) => p.filename === activeProject?.filename),
      ...openProjects.filter((p) => p.filename !== activeProject?.filename),
    ];
    const entries: CompileCommandEntry[] = [];
    const seenFiles = new Set<string>();
    const scopePaths: string[] = [];
    const includeCache = new Map<string, string[]>();
    const systemIncludesAll = new Set<string>();
    const projectClangdData: Array<{
      project: Project;
      rawEntries: CompileCommandEntry[];
      includeDirs: string[];
      compilerC?: string;
      compilerCpp?: string;
    }> = [];
    let targetTriple: string | undefined;
    /** 第一个可用工程的 C 编译器路径（供 query-driver 提示与 CompileFlags 使用） */
    let firstCompilerPath: string | undefined;
    for (const p of orderedProjects) {
      try {
        const targetCompilerId = p.buildTargets[0]?.compilerId ?? p.compilerId;
        const compiler = getCompiler(targetCompilerId);
        // 裸程序名（gcc.exe）+ masterPath 解析为完整路径：宿主 PATH 未含工具链时也能探测系统头/目标三元组
        const cPath = resolveCompilerProgram(compiler.programs.C, compiler.masterPath);
        const cppPath = resolveCompilerProgram(compiler.programs.CPP, compiler.masterPath);
        const cacheKey = cPath || compiler.name;
        if (!firstCompilerPath && cPath) firstCompilerPath = cPath;
        let systemIncludes = includeCache.get(cacheKey);
        if (!systemIncludes && clangd) {
          // 带上目标架构 flag（-march 等），让 GCC 选择正确的 multilib 系统头目录
          const multilibFlags = extractMultilibFlags(p, p.buildTargets[0]);
          systemIncludes = queryCompilerSystemIncludes(cPath, cppPath, multilibFlags);
          includeCache.set(cacheKey, systemIncludes);
          if (!targetTriple) targetTriple = queryCompilerTarget(cPath);
        }
        if (systemIncludes) {
          for (const d of systemIncludes) systemIncludesAll.add(path.normalize(d));
        }
        // 同一文件只保留一条（活动工程优先，因其排在最前）
        const collected = collectClangdEntriesDetailed(p, compiler, outputChannel, systemIncludes ?? []);
        for (const e of collected.entries) {
          const key = path.normalize(e.file).toLowerCase();
          if (seenFiles.has(key)) continue;
          seenFiles.add(key);
          entries.push(e);
        }
        projectClangdData.push({
          project: p,
          rawEntries: collected.raw,
          includeDirs: extractAbsoluteIncludeDirs(collected.entries),
          compilerC: cPath,
          compilerCpp: cppPath,
        });
        scopePaths.push(p.commonTopLevelPath || p.basePath);
      } catch (err) {
        // 单个项目失败不影响其它项目
        outputChannel.error(logT('[Code::Blocks] Failed to generate compile commands (project {0}): {1}', p.title, (err as Error).message));
      }
    }

    if (!entries.length) {
      // 没有任何可分析编译单元：清空导航索引，避免 DefinitionProvider 指向已删除/失效的头文件。
      macroNavigationIndex = new MacroNavigationIndex();
      macroNavigationIndex.setActiveProject(activeProject?.filename);
      return;
    }

    // 缓存目录：<globalStorage>/clangd/<公共祖先哈希>
    const scope = commonAncestor(scopePaths) || (activeProject?.basePath ?? '');
    const cacheDir = path.join(extContext.globalStorageUri.fsPath, 'clangd', hashPath(scope));
    const { outPath, count, skipped } = writeClangdDatabase(entries, cacheDir);
    outputChannel.info(`[Code::Blocks] ${skipped
      ? logT('compile_commands.json is unchanged, skipping the write')
      : logT('Regenerated compile_commands.json ({0} compile command(s)) → {1}', count, outPath)}`);

    const snapshot: ClangdSnapshot = {
      signature: clangdSnapshotSignature(),
      projects: projectClangdData,
      orderedProjects,
      entries,
      cacheDir,
      scope,
      targetTriple,
      systemIncludesAll: [...systemIncludesAll],
      firstCompilerPath,
      entryCount: count,
      databaseUnchanged: skipped,
    };
    lastClangdSnapshot = snapshot;
    await applyClangdSnapshot(snapshot, { interactive, restartReason, fromSessionRestore });
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to generate compile_commands.json: {0}', (err as Error).message));
  }
}

/**
 * 应用一次生成快照：重算宏上下文、写 clangd 配置、按需重启。
 * 全量生成与“宏定义文件保存快路径”共用，保证两条路径的产物一致。
 */
async function applyClangdSnapshot(
  snapshot: ClangdSnapshot,
  opts: ClangdApplyOptions,
): Promise<void> {
  // 应用期间又来的请求（连续保存头文件 / 快路径撞上全量生成）：只留最新一条尾随执行，
  // 避免两路并发改宏索引与重复重启；也不能直接丢弃——否则刚写好的编译数据库不会被应用。
  if (clangdApplyRunning) {
    pendingClangdApply = { snapshot, opts };
    return;
  }
  clangdApplyRunning = true;
  try {
    let current: { snapshot: ClangdSnapshot; opts: ClangdApplyOptions } | undefined = { snapshot, opts };
    while (current) {
      await applyClangdSnapshotNow(current.snapshot, current.opts);
      current = pendingClangdApply;
      pendingClangdApply = undefined;
    }
  } finally {
    clangdApplyRunning = false;
    pendingClangdApply = undefined;
  }
}

async function applyClangdSnapshotNow(
  snapshot: ClangdSnapshot,
  opts: ClangdApplyOptions,
): Promise<void> {
  const { interactive, restartReason, fromSessionRestore } = opts;
  const navigationGeneration = ++macroNavigationGeneration;
  headerMacroContextChanged = false;
  try {
    if (!extContext) return;
    const cfg = vscode.workspace.getConfiguration('codeblocks');
    const clangdEnabled = cfg.get<boolean>('clangd.enabled', true);
    if (!clangdEnabled) {
      fallbackEnabled = true; // clangd 集成禁用，启用兜底补全
      clangdDiagnosticsEnabled = false;
      macroNavigationIndex = new MacroNavigationIndex();
      lastClangdSnapshot = undefined;
      outputChannel.warn(logT('[Code::Blocks] clangd integration is disabled (codeblocks.clangd.enabled = false)'));
      return;
    }

    if (interactive) clearClangdDetectionCache();
    const clangd = detectClangd();
    fallbackEnabled = !clangd; // 检测到 clangd 则禁用兜底补全，避免重复提示
    clangdDiagnosticsEnabled = !!clangd && !!vscode.extensions.getExtension(CLANGD_EXTENSION_ID);

    if (!openProjects.length) {
      macroNavigationIndex = new MacroNavigationIndex();
      lastClangdSnapshot = undefined;
      if (interactive) vscode.window.showWarningMessage(i18n.t('Open a Code::Blocks project (.cbp) first'));
      return;
    }

    const { orderedProjects, entries, cacheDir, scope, targetTriple, firstCompilerPath } = snapshot;
    const systemIncludesAll = new Set(snapshot.systemIncludesAll);
    const projectClangdData = snapshot.projects;
    const count = snapshot.entryCount;
    // 是否实际写入了新的 clangd 配置片段（仅配置变化时是否需要重启见下方判定）
    let configWritten = false;

    if (clangd) {
      // 头文件回退 flag：编译数据库里只有 .c 条目，头文件需靠 Add 提供 -I/-isystem/--target
      const includeDirs = extractAbsoluteIncludeDirs(entries);
      const headerFlags: string[] = [];
      if (targetTriple) headerFlags.push(`--target=${targetTriple}`);

      // 头文件宏上下文：从真实编译单元推导公共前置头，转换成 -D 宏。
      // 与 forcedIncludes 互补：forcedIncludes 提供类型上下文，这里提供配置头里的功能宏。
      // 不再生成 `-include context-*.h`：clangd 会把宏定义归到该文件，导致 Go to Definition 跳缓存目录。
      const headerMacroMode = cfg.get<string>('clangd.headerMacroContext', 'auto');
      const contextBindings: Array<{ project: Project; context: HeaderMacroContextResult; flags: string[] }> = [];
      const nextMacroNavigationIndex = new MacroNavigationIndex();
      nextMacroNavigationIndex.setActiveProject(activeProject?.filename);
      if (headerMacroMode !== 'off') {
        // 上次索引里的定义文件（可能位于工程外/SDK 目录）也纳入 -dM 失效指纹：
        // 否则改外部头会命中旧 dump，表现为“改了宏但灰显不变”。
        const knownDefinitionFiles = [...macroNavigationIndex.definitionFiles()];
        for (const d of projectClangdData) {
          try {
            const context = createProjectHeaderMacroContext({
              project: d.project,
              rawEntries: d.rawEntries,
              includeDirs: d.includeDirs,
              cacheDir,
              compilerC: d.compilerC,
              compilerCpp: d.compilerCpp,
              extraWatchFiles: knownDefinitionFiles,
            });
            if (context.defines.length) {
              const preFlags = extractHeaderPreprocessorFlags(d.rawEntries);
              if (preFlags.conflicts.length) {
                outputChannel.debug(logT('[Code::Blocks] Header macro context: skipped conflicting preprocessor flags: {0}', preFlags.conflicts.join(', ')));
              }
              contextBindings.push({
                project: d.project,
                context,
                flags: [...preFlags.flags, ...context.defines],
              });
              nextMacroNavigationIndex.replaceProject(d.project, context.definitions);
              if (context.budgetDropped > 0) {
                outputChannel.warn(logT('[Code::Blocks] Header macro context for {0}: dropped {1} macro(s) to stay within the -D length limit', d.project.title, context.budgetDropped));
              }
              outputChannel.debug(logT('[Code::Blocks] Header macro context ({0}): {1} -D macro(s), {2} definition(s), preludes: {3}{4}',
                d.project.title, context.macroCount, context.definitions.length,
                context.preludes.map((p) => path.basename(p)).join(', '),
                context.conflicts ? `, ${context.conflicts} conflict(s)` : ''));
            } else if (context.reason === 'too-many-define-flags') {
              outputChannel.warn(logT('[Code::Blocks] Header macro context skipped for {0}: too many -D flags (Windows command-line safety limit)', d.project.title));
            } else {
              outputChannel.debug(logT('[Code::Blocks] Header macro context skipped for {0}: {1}', d.project.title, context.reason ?? 'unknown'));
            }
          } catch (err) {
            outputChannel.warn(logT('[Code::Blocks] Failed to build the header macro context for {0}: {1}', d.project.title, (err as Error).message));
          }
        }
      }
      // 索引原子替换：先给定义导航，再决定是否重写配置/重启 clangd。
      const navigationCurrent = navigationGeneration === macroNavigationGeneration;
      if (navigationCurrent) {
        // 生成期间活动工程可能已切换：以最新活动工程写入索引，避免共享文件按旧工程消歧。
        nextMacroNavigationIndex.setActiveProject(activeProject?.filename);
        macroNavigationIndex = nextMacroNavigationIndex;
      }
      // 旧版本生成的 context-*.h 不再被引用，全部清掉。
      pruneHeaderContextCache(cacheDir, new Set());
      const contextVariants = buildHeaderContextVariants(contextBindings);
      if (contextVariants.warning) {
        outputChannel.warn(logT('[Code::Blocks] Header macro context: {0}', contextVariants.warning));
        // 宏上下文被安全跳过时没有 -D 注入，导航索引也不应继续声称这些宏可用。
        if (navigationCurrent) {
          macroNavigationIndex = new MacroNavigationIndex();
          macroNavigationIndex.setActiveProject(activeProject?.filename);
        }
      }
      const contextFingerprint = JSON.stringify(contextVariants.variants);
      headerMacroContextChanged = navigationCurrent && contextFingerprint !== lastHeaderMacroContextFingerprint;
      if (navigationCurrent) lastHeaderMacroContextFingerprint = contextFingerprint;
      // 索引变化后同步「非 C/C++ 扩展名定义文件」的 watcher（-dD 可解析到 .def/.cfg/无扩展名文件）
      if (navigationCurrent) reconcileDefinitionFileWatchers();
      if (contextBindings.length) {
        const totalMacros = contextBindings.reduce((n, b) => n + b.context.macroCount, 0);
        const totalDefinitions = contextBindings.reduce((n, b) => n + b.context.definitions.length, 0);
        outputChannel.info(logT('[Code::Blocks] Header macro context: {0} project(s), {1} -D macro(s), {2} definition(s){3}',
          contextBindings.length, totalMacros, totalDefinitions, headerMacroContextChanged ? logT(' (updated)') : ''));
      }

      // 继承真实编译命令里的宏/include 参数（-D/-U/-include/-imacros/-std）；
      // 先于 forcedIncludes 写入，保证 global.h 等基础头也看到工程宏。
      const commonPreFlags = extractHeaderPreprocessorFlags(projectClangdData.flatMap((d) => d.rawEntries));
      if (commonPreFlags.conflicts.length) {
        outputChannel.debug(logT('[Code::Blocks] Header fallback: skipped conflicting preprocessor flags: {0}', commonPreFlags.conflicts.join(', ')));
      }
      headerFlags.push(...commonPreFlags.flags);

      // 工程级 C/C++ parser 附加搜索目录（<Extensions><code_completion><search_path>）
      const parserDirs = new Set<string>();
      for (const p of orderedProjects) {
        for (const d of parseProjectCodeCompletionSearchPaths(p.extensions)) {
          const abs = path.isAbsolute(d) ? d : path.join(p.basePath, d);
          parserDirs.add(path.normalize(abs));
        }
      }
      for (const d of parserDirs) {
        if (!includeDirs.some((x) => path.normalize(x).toLowerCase() === d.toLowerCase())) {
          headerFlags.push('-I', d.replace(/\\/g, '/'));
        }
      }
      // -I 与路径拆成两个独立元素（与 -isystem 一致），避免含空格路径依赖 clangd 的拆分行为
      for (const d of includeDirs) {
        headerFlags.push('-I', d.replace(/\\/g, '/'));
      }
      // 基础头文件预包含：头文件单独分析时缺类型/宏上下文（unknown type name u8/u16 等）。
      // 用工程约定的基础头（类型 + 宏 + 寄存器 + 库封装），而非「包含几乎所有头文件」的主头文件：
      // 主头文件会对「被它包含的头文件」造成递归包含（clangd 报 main file cannot be included recursively），
      // 进而产生大量级联错误。
      const forcedIncludes = readStringArraySetting(cfg, 'clangd.forcedIncludes', ['global.h']);
      for (const h of forcedIncludes) {
        if (includeDirs.some((d) => fs.existsSync(path.join(d, h)))) {
          headerFlags.push('-include', h);
        }
      }
      for (const d of systemIncludesAll) {
        headerFlags.push('-isystem', d.replace(/\\/g, '/'));
      }
      // 头文件单独分析时压制全部诊断（SDK 头文件不自包含，误报多）；.c 文件诊断不受影响
      const suppressHeader = cfg.get<boolean>('clangd.suppressHeaderDiagnostics', true);
      if (suppressHeader) {
        // 放开错误上限：递归级联虽被 Suppress:* 隐藏，但会计数触发「too many errors」汇总，放开后消除
        headerFlags.push('-ferror-limit=0');
      }

      // 更新用户级 clangd 配置（工作区外，If.PathMatch 作用域到本工程树）
      // 默认压制：嵌入式 SDK 预期噪声（-Wunused-function）+ 跨界 typedef 冲突误报（redefinition_different_typedef，SDK 头 vs 工具链系统头）
      const suppressedWarnings = readStringArraySetting(cfg, 'clangd.suppressedWarnings', SUPPRESSED_WARNINGS_DEFAULT);
      // 片段内其余键：默认值与历史硬编码值一致（产物不变）；'omit'/'default' ⇒ 该键不写，交给 clangd 默认值或用户自有配置
      const extraConfig = cfg.get<string>('clangd.extraConfig', '');
      // 配置 watcher 会监听用户级 config.yaml：先记下“自己正在写”的时间，避免把本次写入当成外部编辑
      lastSelfClangdConfigWriteAt = Date.now();
      const { written, removed } = updateClangdUserConfig([{
        dir: scope,
        databaseDir: cacheDir,
        headerFlags,
        headerContexts: contextVariants.variants,
        suppressedWarnings,
        suppressHeaderDiagnostics: suppressHeader,
        unusedIncludes: enumOrUndefined<'None' | 'Strict'>(cfg.get<string>('clangd.unusedIncludes', 'none'), { none: 'None', strict: 'Strict' }),
        headerInsertion: enumOrUndefined<'Never' | 'IWYU'>(cfg.get<string>('clangd.headerInsertion', 'never'), { never: 'Never', iwyu: 'IWYU' }),
        builtinHeaders: enumOrUndefined<'Clangd' | 'QueryDriver'>(cfg.get<string>('clangd.builtinHeaders', 'clangd'), { clangd: 'Clangd', querydriver: 'QueryDriver' }),
        indexStandardLibrary: triStateBoolean(cfg.get<string>('clangd.indexStandardLibrary', 'default')),
        indexBackground: enumOrUndefined<'Build' | 'Skip'>(cfg.get<string>('clangd.indexBackground', 'default'), { build: 'Build', skip: 'Skip' }),
        clangTidyOff: cfg.get<string>('clangd.clangTidy', 'default') === 'off',
        completionAllScopes: triStateBoolean(cfg.get<string>('clangd.completionAllScopes', 'default')),
        inlayHintsEnabled: triStateBoolean(cfg.get<string>('clangd.inlayHints', 'default')),
        documentationCommentFormat: enumOrUndefined<'Plaintext' | 'Markdown' | 'Doxygen'>(cfg.get<string>('clangd.documentationCommentFormat', 'default'), {
          plaintext: 'Plaintext', markdown: 'Markdown', doxygen: 'Doxygen',
        }),
        excludeDirs: readStringArraySetting(cfg, 'clangd.excludeDirs', []),
        extraConfig,
      }]);
      if (written) lastSelfClangdConfigWriteAt = Date.now();
      if (removed.length) {
        outputChannel.info(logT('[Code::Blocks] Cleaned {0} stale clangd config fragment(s) (the scope directory / compile database no longer exists)', removed.length));
        for (const r of removed.slice(0, 5)) {
          outputChannel.debug(logT('[Code::Blocks]   Cleaned {0} ← {1} ({2})', r.hash, r.scopeDir, r.reason === 'scope-missing' ? logT('scope directory does not exist') : logT('compile database directory does not exist')));
        }
        if (removed.length > 5) outputChannel.debug(logT('[Code::Blocks]   …plus {0} more (run "Clean Stale clangd Config" to see them all)', removed.length - 5));
      }
      for (const w of extraConfigWarnings(extraConfig)) {
        outputChannel.warn(logT('[Code::Blocks] codeblocks.clangd.extraConfig {0}; this may make clangd discard the whole config.yaml (including this extension\'s fragment)', w));
      }
      // builtinHeaders=queryDriver 但 clangd.arguments 还没配 --query-driver：给一次性可操作提示（不自动改设置）
      if (cfg.get<string>('clangd.builtinHeaders', 'clangd') === 'queryDriver' && firstCompilerPath && !clangdArgsHaveQueryDriver()) {
        outputChannel.warn(logT('[Code::Blocks] codeblocks.clangd.builtinHeaders is queryDriver, but VS Code\'s clangd.arguments does not contain --query-driver yet;')
          + logT('Run the command "Code::Blocks: Configure clangd --query-driver" to write it in one click (suggested value --query-driver={0}/*)', path.dirname(firstCompilerPath).replace(/\\/g, '/')));
      }
      outputChannel.info(written
        ? logT('[Code::Blocks] clangd user config updated → {0}', clangdUserConfigPath())
        : logT('[Code::Blocks] clangd user config unchanged, skipping the write'));
      configWritten = written;
      outputChannel.info(logT('[Code::Blocks] clangd detected: {0}', clangd));
      if (interactive) {
        vscode.window.showInformationMessage(i18n.t('compile_commands.json generated ({0} entries) and clangd detected — completion / navigation are ready', count));
      }
    } else {
      // 没有 clangd 时不保留旧的宏定义索引，避免 DefinitionProvider 指向已经失效的头文件。
      if (navigationGeneration === macroNavigationGeneration) {
        macroNavigationIndex = new MacroNavigationIndex();
        macroNavigationIndex.setActiveProject(activeProject?.filename);
      }
      outputChannel.warn(logT('[Code::Blocks] No clangd detected; completion / navigation are unavailable for now. See the hints below for installation.'));
      if (interactive) {
        const pick = await vscode.window.showWarningMessage(
          i18n.t('No clangd detected. Install the VS Code "clangd" extension and run its "Download language server" command, or install the LLVM toolchain.'),
          i18n.t('Open the Marketplace'),
          i18n.t('Learn how to install'),
        );
        if (pick === i18n.t('Open the Marketplace')) {
          vscode.commands.executeCommand('workbench.extensions.search', CLANGD_EXTENSION_ID);
        } else if (pick === i18n.t('Learn how to install')) {
          vscode.env.openExternal(vscode.Uri.parse('https://clangd.llvm.org/installation.html'));
        }
      }
    }

    // 编译数据库/配置实际变化 → 重启 clangd，让已打开文件按新编译命令/配置重新分析：
    //  - 'open'（打开工程）：必须重启（不受开关限制）——打开动作本身就是"让它开始按本工程分析"；
    //    否则上次会话遗留的 clangd 进程仍按旧配置（或"没有编译数据库"）继续工作，看起来就是"没触发分析"
    //  - 'compiler'（编译器设置变化）：必须重启（不重启等于设置没生效）
    //  - 'project'（切换活动工程）：尊重 clangd.restartOnActiveProjectSwitch（重启会触发重新索引，允许关闭）
    //  - 仅配置变化（设置变更 / 配置片段重写）：clangd 不监听 config.yaml，且 didSave 在内容未变时
    //    不会重新发布诊断（实测），因此需要重启；由 clangd.restartOnConfigChange（默认开）控制
    // 门槛：clangd 扩展已激活（服务器在跑，重启才有意义）或存在已打开 C/C++ 文件（重启只为刷新它们）
    //
    // 启动恢复期间「仅配置变化」跳过重启：此刻 clangd 进程刚随窗口重载启动（正在 initialize），
    // 调用 clangd.restart 会与其自身初始化竞态（command 'clangd.applyFix' already exists →
    // “couldn't create connection to server”弹窗）；配置会在下次编辑/保存或手动重启后生效。
    // 判定真值表见 tools/clangdRestart.ts（decideClangdRestart / shouldRestartClangdForConfigChange，有单测覆盖）。
    const hasConsumer = clangdExtensionActive() || hasOpenSourceFile();
    const restartAction = decideClangdRestart({
      reason: restartReason,
      databaseUnchanged: snapshot.databaseUnchanged,
      configWritten,
      fromSessionRestore,
      restartAllowed: restartReason === 'compiler'
        || restartReason === 'open'
        || cfg.get<boolean>('clangd.restartOnActiveProjectSwitch', true),
      hasConsumer,
    });
    const configRestart = shouldRestartClangdForConfigChange({
      configWritten,
      restartOnConfigChange: cfg.get<boolean>('clangd.restartOnConfigChange', true) !== false,
      fromSessionRestore,
      hasConsumer,
      generationReason: restartReason,
    });
    if (restartAction === 'restart') {
      outputChannel.info(restartReason === 'compiler'
        ? logT('[Code::Blocks] Compiler settings changed; restarting clangd to refresh the open files')
        : restartReason === 'open'
          ? logT('[Code::Blocks] Project opened; restarting clangd to apply the new compile database / config')
          : logT('[Code::Blocks] Active project switched; restarting clangd to refresh the open files'));
      // 宏环境同时变化时走快通道：常规 1.5s 合并 + 5s 最小间隔会让宏修改的反馈明显变慢
      if (headerMacroContextChanged) scheduleImmediateClangdRestart();
      else scheduleClangdRestart();
    } else if (restartAction === 'skip-config-only') {
      outputChannel.info(logT('[Code::Blocks] clangd restart skipped: only the configuration changed during the startup restore (it takes effect on the next edit/save; restart clangd manually if needed)'));
    } else if (configRestart) {
      outputChannel.info(logT('[Code::Blocks] clangd user config updated; restarting clangd so open files pick it up'));
      if (headerMacroContextChanged) scheduleImmediateClangdRestart();
      else scheduleClangdRestart();
    }
    if (headerMacroContextChanged && configWritten && restartAction !== 'restart' && !configRestart
      && !restartReason && !fromSessionRestore && hasConsumer) {
      // -D 宏写在 config.yaml 中，clangd 不监听配置文件；仅在 restartOnConfigChange=false 时会走到这里。
      // 宏 flags 变化属于编译语义变化，不能只靠 didSave（didSave 不会重读 config.yaml），因此强制重启。
      outputChannel.info(logT('[Code::Blocks] Header macro -D flags changed; restarting clangd to apply the new macro environment'));
      scheduleImmediateClangdRestart();
    } else if (headerMacroContextChanged && restartAction !== 'restart' && !configRestart) {
      const result = sendClangdReparse();
      if (result === 'sent') {
        outputChannel.info(logT('[Code::Blocks] Header macro context changed; asked clangd to re-analyze the open files'));
      } else {
        outputChannel.debug(logT('[Code::Blocks] Header macro context changed, but clangd re-analysis was not possible ({0})', result));
      }
    }
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to generate compile_commands.json: {0}', (err as Error).message));
  }
}

/**
 * 兜底符号索引懒构建（P2）——
 * 原实现在每次 openProject/removeProject 时同步读取全部源文件（且 clangd 场景完全冗余：
 * 兜底 provider 不生效、索引仅被 Symbols 视图使用）。现改为：
 *  - markFallbackIndexDirty() 只置脏（打开/移除工程、归属变化等调用方沿用原调用点）；
 *  - 首次兜底请求（补全/悬停/跳转/文档符号，均异步）或 Symbols 视图可见时，
 *    requestFallbackIndexBuild() 异步分片构建一次（批间让出事件循环，单飞防重入）。
 */
let fallbackIndexDirty = false;
let fallbackIndexBuild: Promise<void> | undefined;
/** Symbols 视图当前是否可见（决定置脏时是否立即触发构建；不可见则等视图打开或首次兜底请求） */
let symbolsViewVisible = false;

/** 收集所有已打开项目及其目标的源文件（绝对路径去重） */
function collectFallbackIndexFiles(): string[] {
  const files = new Set<string>();
  for (const p of openProjects) {
    for (const f of p.files) files.add(f.absolutePath);
    for (const t of p.buildTargets) {
      for (const f of t.files) files.add(f.absolutePath);
    }
  }
  return [...files];
}

/** 标记兜底索引需要重建（不立即读取文件）；Symbols 视图可见时顺带触发异步构建 */
function markFallbackIndexDirty(): void {
  fallbackIndexDirty = true;
  if (symbolsViewVisible) void requestFallbackIndexBuild();
}

/** 按需构建兜底索引（单飞：进行中的构建被复用；构建期间再次置脏则收尾时追加重建，失败除外） */
function requestFallbackIndexBuild(): Promise<void> {
  if (!fallbackIndexDirty) return Promise.resolve();
  if (!fallbackIndexBuild) {
    fallbackIndexDirty = false;
    fallbackIndexBuild = (async () => {
      let failed = false;
      try {
        await fallbackIndex.rebuildAsync(collectFallbackIndexFiles());
        symbolTreeProvider?.refresh();
      } catch {
        failed = true;
        fallbackIndexDirty = true; // 构建异常：保留脏标记，由下一次外部触发重试（不在收尾立即重试，避免失败重试环）
      } finally {
        fallbackIndexBuild = undefined;
        // P2 复核修复：单飞期间再次置脏（如多工程连续打开）且视图可见 → 追加一次重建，
        // 避免置脏被合并吞掉、索引停留在旧快照；构建失败时不立即重试（failed 守卫）
        if (!failed && fallbackIndexDirty && symbolsViewVisible) void requestFallbackIndexBuild();
      }
    })();
  }
  return fallbackIndexBuild;
}

/** 持久化项目打开顺序到 workspaceState */
async function persistProjectOrder(): Promise<void> {
  if (!extContext) return;
  await extContext.workspaceState.update(
    'codeblocks.projectOrder',
    openProjects.map((p) => p.filename),
  );
}

/** 从 workspaceState 恢复项目顺序 */
function restoreProjectOrder(): string[] {
  return extContext?.workspaceState.get<string[]>('codeblocks.projectOrder') ?? [];
}

/** 恢复上次会话打开的项目：优先 .workspace（重新打开全部项目+依赖），否则按持久化顺序恢复各项目 */
async function restorePersistedProjects(): Promise<void> {
  if (openProjects.length > 0) return;
  sessionRestoreInProgress = true;
  try {
    await withClangdBatch(async () => {
      const wsPath = extContext?.workspaceState.get<string>('codeblocks.openedWorkspace', '');
      if (wsPath && fs.existsSync(wsPath)) {
        await openProject(wsPath);
        return;
      }
      const order = restoreProjectOrder();
      const fallback = extContext?.workspaceState.get<string>('codeblocks.activeProject', '') ?? '';
      const list = order.length ? order : [fallback].filter(Boolean);
      // 恢复上限：上次会话打开了 N 个工程时不再全部恢复（父目录多工程工作区下会成倍放大 clangd/索引开销）
      const limit = detectAutoOpenThreshold();
      const use = list.length > limit ? list.slice(0, limit) : list;
      if (list.length > limit) {
        outputChannel?.info(
          logT('[Code::Blocks] The last session had {0} projects open; restoring only the first {1}', list.length, limit) +
            logT(' (threshold: codeblocks.detect.autoOpenThreshold; open the rest from the status bar or the project management menu)'),
        );
      }
      for (const fn of use) {
        if (fn && fs.existsSync(fn) && !openProjects.some((p) => p.filename === fn)) {
          await openProject(fn);
        }
      }
    });
  } finally {
    sessionRestoreInProgress = false;
  }
}

/** 拖拽重排：把 src 移到 target 之前（target 为空则移到最后） */
function reorderProjects(srcFilename: string, targetFilename: string | undefined): void {
  const srcIdx = openProjects.findIndex((p) => p.filename === srcFilename);
  if (srcIdx === -1) return;

  const [moved] = openProjects.splice(srcIdx, 1);
  if (!targetFilename) {
    openProjects.push(moved);
  } else {
    const targetIdx = openProjects.findIndex((p) => p.filename === targetFilename);
    if (targetIdx === -1) {
      openProjects.push(moved);
    } else {
      openProjects.splice(targetIdx, 0, moved);
    }
  }
  projectTreeProvider?.setProjects(openProjects);
  persistProjectOrder();
  projectSearch?.provider.notifyContextChanged();
}

/** 按持久化顺序重排已打开的项目（恢复上次会话的编译顺序） */
function applyPersistedOrder(): void {
  const order = restoreProjectOrder();
  if (!order.length) return;
  const byFilename = new Map(openProjects.map((p) => [p.filename, p]));
  const reordered: Project[] = [];
  for (const fn of order) {
    const p = byFilename.get(fn);
    if (p) {
      reordered.push(p);
      byFilename.delete(fn);
    }
  }
  // 剩余（未在持久化顺序中的新项目）追加到末尾
  for (const p of byFilename.values()) reordered.push(p);
  openProjects = reordered;
  projectTreeProvider?.setProjects(openProjects);
}

/** 从右键菜单传入的节点参数中解析项目 filename */
function resolveProjectFilename(node: any): string | undefined {
  if (!node) return undefined;
  // 右键菜单传入的可能是 TreeNode，也可能是 { project: { filename } }
  const filename = node?.project?.filename;
  return typeof filename === 'string' ? filename : undefined;
}

/** 创建默认空构建目标（对齐 ProjectBuildTarget 构造默认值） */
function createEmptyTarget(): BuildTarget {
  return {
    title: '',
    targetType: TargetType.ConsoleOnly,
    compilerId: 'gcc',
    outputFilename: '',
    objectOutput: '',
    depsOutput: '',
    executionParameters: '',
    workingDir: '',
    hostApplication: '',
    runHostApplicationInTerminal: false,
    makeCommands: {},
    optionRelations: {
      [OptionsRelationType.CompilerOptions]: OptionsRelation.AppendToParentOptions,
      [OptionsRelationType.LinkerOptions]: OptionsRelation.AppendToParentOptions,
      [OptionsRelationType.IncludeDirs]: OptionsRelation.AppendToParentOptions,
      [OptionsRelationType.LibDirs]: OptionsRelation.AppendToParentOptions,
      [OptionsRelationType.ResDirs]: OptionsRelation.AppendToParentOptions,
    },
    compilerOptions: [],
    linkerOptions: [],
    resourceCompilerOptions: [],
    includeDirs: [],
    libDirs: [],
    resourceIncludeDirs: [],
    linkLibs: [],
    files: [],
    linkerExecutable: LinkerExecutableOption.AutoDetect,
    createDefFile: false,
    createStaticLib: false,
    impLib: '',
    defFile: '',
    prefixAuto: true,
    extensionAuto: true,
    useConsoleRunner: true,
    includeInTargetAll: false,
    platforms: 0xff,
    commandsBeforeBuild: [],
    commandsAfterBuild: [],
    commandsBeforeClean: [],
    commandsAfterClean: [],
    buildScripts: [],
    envVars: [],
    alwaysRunPostBuildSteps: false,
    externalDeps: [],
    additionalOutput: [],
  };
}

/**
 * 保存工程属性面板的编辑结果（构建目标 + 文件归属/编译选项）：
 * 应用增删改 → 同步文件目标归属 → 序列化写回 .cbp → 重新解析刷新树。
 */
async function saveProjectProperties(
  project: Project,
  edits: TargetEditData[],
  fileEdits: FileEditData[],
  options: BuildOptionsEditData,
  searchDirs: SearchDirsEditData,
  projectSettings: ProjectSettingsEditData,
  buildScripts: BuildScriptsEditData,
  notes: NotesEditData,
  virtualTargets: VirtualTargetEditData[],
  debuggerSettings: DebuggerSettingsEditData,
): Promise<void> {
  // 项目设置（标题/默认编译器/虚拟文件夹）—— 先应用，files 的自定义命令按新默认编译器写入
  project.title = projectSettings.title.trim() || project.title;
  project.compilerId = projectSettings.compilerId.trim() || project.compilerId;
  project.virtualFolders = projectSettings.virtualFolders;
  // 工程高级设置（R7：platforms / pch_mode / extended_obj_names / makefile 模式）
  project.platforms = Number.isFinite(projectSettings.platforms) ? projectSettings.platforms : project.platforms;
  project.pchMode = projectSettings.pchMode;
  project.extendedObjNames = projectSettings.extendedObjNames === true;
  project.makefileIsCustom = projectSettings.makefileIsCustom === true;
  project.makefile = projectSettings.makefile.trim();
  project.executionDir = projectSettings.executionDir.trim();
  project.checkForExternallyModifiedFiles = projectSettings.checkForExternallyModifiedFiles !== false;
  project.makeCommands = { ...(projectSettings.makeCommands ?? {}) };
  project.extensions = applyProjectCodeCompletionSearchPaths(project.extensions, projectSettings.codeCompletionSearchPaths ?? []);
  // 环境变量（R1：<Build><Environment>，项目级）——构建/运行宏 $(NAME) + Run/Debug 进程环境
  project.envVars = (projectSettings.envVars ?? [])
    .filter((v) => v.name)
    .map((v) => ({ name: v.name, value: v.value }));
  // 项目自定义变量（C3）：写回模型 + Extensions 原始节点（序列化时按节点重建；空 = 移除节点）
  const cvResult = applyCustomVariables(project.extensions, projectSettings.customVariables ?? []);
  project.extensions = cvResult.extensions;
  project.customVariables = cvResult.variables;
  if (cvResult.skipped.length) {
    outputChannel.warn(logT('[Code::Blocks] Skipped invalid custom variable names (no spaces, etc.): {0}', cvResult.skipped.join(', ')));
  }
  // 调试器配置（R3/R4：Extensions/debugger —— search_path + remote_debugging；保留其它扩展节点）
  project.extensions = applyProjectDebuggerConfig(project.extensions, debuggerSettings);
  project.notes = notes.notes;
  project.showNotesOnLoad = notes.showNotesOnLoad;
  project.buildScripts = buildScripts.project.scripts;
  project.commandsBeforeBuild = buildScripts.project.before;
  project.commandsAfterBuild = buildScripts.project.after;
  project.alwaysRunPostBuildSteps = buildScripts.project.always === true;

  const oldByOriginal = new Map(project.buildTargets.map((t) => [t.title, t]));
  const renameMap = new Map<string, string>(); // 旧标题 → 新标题
  const newTargets: BuildTarget[] = [];
  const newTitles = new Set<string>();

  for (const e of edits) {
    const title = e.title.trim();
    if (!title) throw new Error(i18n.t('Target title cannot be empty'));
    if (newTitles.has(title)) throw new Error(i18n.t('Duplicate target title: "{0}"', title));

    let t: BuildTarget;
    if (e.originalTitle && oldByOriginal.has(e.originalTitle)) {
      t = oldByOriginal.get(e.originalTitle)!;
      if (t.title !== title) {
        renameMap.set(t.title, title);
        t.title = title;
      }
    } else {
      t = createEmptyTarget();
      t.title = title;
    }
    t.targetType = e.targetType as TargetType;
    t.outputFilename = e.outputFilename;
    t.objectOutput = e.objectOutput || '';
    t.compilerId = e.compilerId.trim() || project.compilerId;
    t.executionParameters = e.executionParameters ?? '';
    // 外部依赖 / 附加输出（C2：<Option external_deps> / <Option additional_output>）
    t.externalDeps = [...(e.externalDeps ?? [])];
    t.additionalOutput = [...(e.additionalOutput ?? [])];
    // 目标环境变量（R1：<Environment>，同名时覆盖项目变量）
    t.envVars = (e.envVars ?? []).filter((v) => v.name).map((v) => ({ name: v.name, value: v.value }));
    // 高级字段（R6：working_dir / deps_output / platforms / 宿主程序 / 库命名策略）
    t.workingDir = e.workingDir ?? '';
    t.depsOutput = e.depsOutput ?? '';
    t.platforms = Number.isFinite(e.platforms) ? e.platforms : t.platforms;
    t.hostApplication = e.hostApplication ?? '';
    t.runHostApplicationInTerminal = e.runHostApplicationInTerminal === true;
    t.useConsoleRunner = e.useConsoleRunner !== false;
    t.impLib = e.impLib ?? '';
    t.defFile = e.defFile ?? '';
    t.createDefFile = e.createDefFile === true;
    t.createStaticLib = e.createStaticLib === true;
    t.prefixAuto = e.prefixAuto !== false;
    t.extensionAuto = e.extensionAuto !== false;
    t.linkerExecutable = Number(e.linkerExecutable ?? 0) as LinkerExecutableOption;
    t.makeCommands = { ...(e.makeCommands ?? {}) };
    newTargets.push(t);
    newTitles.add(title);
  }

  // 同步文件目标归属：
  //  - 隐式归属所有目标的文件（未写 target）：保持归属所有新目标
  //  - 显式写了 target 的文件：重命名替换标题，被删除的目标从归属中移除
  for (const f of project.files) {
    if (!f.explicitTargets) {
      f.buildTargets = [...newTitles];
      continue;
    }
    const mapped = new Set<string>();
    for (const bt of f.buildTargets) {
      const mappedTitle = renameMap.get(bt) ?? bt;
      if (newTitles.has(mappedTitle)) mapped.add(mappedTitle);
    }
    f.buildTargets = [...mapped];
  }

  project.buildTargets = newTargets;

  // 应用文件编辑（编译变量 / 编译 / 链接 / 自定义命令 / 目标归属 / 只读）
  const fileByRel = new Map(project.files.map((f) => [f.relativeFilename, f]));
  for (const fe of fileEdits) {
    const f = fileByRel.get(fe.relativeFilename);
    if (!f) continue;

    // 编译变量：自由文本；CB 在 compile 且为空时补 "CPP"（projectfileoptionsdlg.cpp:EndModal）
    const cv = fe.compilerVar.trim();
    f.compilerVar = cv || (fe.compile ? 'CPP' : '');
    f.compile = fe.compile;
    f.link = fe.link;
    f.weight = fe.weight;
    f.virtualFolder = fe.virtualFolder;

    // 自定义构建：按编译器映射整体替换（CB 仅保留 buildCommand 非空的条目）
    const customBuild: Record<string, { command: string; use: boolean }> = {};
    for (const [id, v] of Object.entries(fe.customBuild ?? {})) {
      const command = (v.command ?? '').trim();
      if (command) customBuild[id] = { command, use: v.use === true };
    }
    f.customBuildCommands = customBuild;

    // 只读状态变化时改文件权限（CB ToggleFileReadOnly）
    if (fe.statistics && fe.statistics.readOnly !== fileReadOnly(f.absolutePath)) {
      try {
        fs.chmodSync(f.absolutePath, fe.statistics.readOnly ? 0o444 : 0o666);
      } catch {
        // 权限不足时忽略（CB 记录调试日志后继续）
      }
    }

    // 目标归属：勾选全部 → 隐式归属所有目标；否则显式
    const checked = fe.buildTargets.filter((t) => newTitles.has(t));
    if (checked.length === newTitles.size && newTitles.size > 0) {
      f.explicitTargets = false;
      f.buildTargets = [...newTitles];
    } else {
      f.explicitTargets = true;
      f.buildTargets = checked;
    }
  }

  // 应用编译/链接选项（项目级 + 各目标，options.targets 与 newTargets 顺序对齐）
  project.compilerOptions = options.project.compilerOptions;
  project.linkerOptions = options.project.linkerOptions;
  project.linkLibs = options.project.linkLibs;
  project.resourceCompilerOptions = options.project.resourceCompilerOptions;
  for (let i = 0; i < newTargets.length && i < options.targets.length; i++) {
    newTargets[i].compilerOptions = options.targets[i].compilerOptions;
    newTargets[i].linkerOptions = options.targets[i].linkerOptions;
    newTargets[i].linkLibs = options.targets[i].linkLibs;
    newTargets[i].resourceCompilerOptions = options.targets[i].resourceCompilerOptions;
    newTargets[i].optionRelations[OptionsRelationType.CompilerOptions] = options.targets[i].relations.compiler;
    newTargets[i].optionRelations[OptionsRelationType.LinkerOptions] = options.targets[i].relations.linker;
    newTargets[i].optionRelations[OptionsRelationType.IncludeDirs] = options.targets[i].relations.include;
    newTargets[i].optionRelations[OptionsRelationType.LibDirs] = options.targets[i].relations.lib;
    newTargets[i].optionRelations[OptionsRelationType.ResDirs] = options.targets[i].relations.res;
  }

  // 应用搜索目录（项目级 + 各目标，与 newTargets 顺序对齐）
  project.includeDirs = searchDirs.project.includeDirs;
  project.libDirs = searchDirs.project.libDirs;
  project.resourceIncludeDirs = searchDirs.project.resourceDirs;
  for (let i = 0; i < newTargets.length && i < searchDirs.targets.length; i++) {
    newTargets[i].includeDirs = searchDirs.targets[i].includeDirs;
    newTargets[i].libDirs = searchDirs.targets[i].libDirs;
    newTargets[i].resourceIncludeDirs = searchDirs.targets[i].resourceDirs;
  }

  // 应用构建脚本 + pre/post build 命令（目标级，与 newTargets 顺序对齐；项目级已在函数开头应用）
  for (let i = 0; i < newTargets.length && i < buildScripts.targets.length; i++) {
    newTargets[i].buildScripts = buildScripts.targets[i].scripts;
    newTargets[i].commandsBeforeBuild = buildScripts.targets[i].before;
    newTargets[i].commandsAfterBuild = buildScripts.targets[i].after;
    newTargets[i].alwaysRunPostBuildSteps = buildScripts.targets[i].always === true;
  }

  // 应用虚拟目标（直接重建：alias + 过滤为仍然存在的新目标标题）
  project.virtualTargets = virtualTargets
    .map((v) => ({ title: v.alias.trim(), targets: v.targets.filter((t) => newTitles.has(t)) }))
    .filter((v) => v.title);

  // 同步选中目标记忆（重命名/删除时保持一致）
  const oldSelected = getSelectedTarget(project);
  if (oldSelected) {
    const mappedSelected = renameMap.get(oldSelected) ?? oldSelected;
    if (newTitles.has(mappedSelected)) {
      setSelectedTarget(project, mappedSelected);
    } else if (newTargets.length) {
      selectedTargets.delete(project.filename);
      persistSelectedTargets();
      setSelectedTarget(project, newTargets[0].title);
    }
  }

  // 序列化写回 .cbp + 重新解析刷新（与执行参数修改共用）
  outputChannel.info(logT('[Code::Blocks] Project properties saved: {0} ({1} target(s))', project.title, newTargets.length));
  await persistProjectAndReload(project);
}


/** 从右键菜单传入的文件节点解析出 project + file */
function resolveFileNode(node: any): { project?: Project; file?: ProjectFile } {
  if (!node) return {};
  const project: Project | undefined = node?.project;
  const file: ProjectFile | undefined = node?.file;
  return { project, file };
}

/** 上移/下移项目（delta: -1 上移，1 下移） */
function moveProject(filename: string, delta: number): void {
  const idx = openProjects.findIndex((p) => p.filename === filename);
  if (idx === -1) return;
  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= openProjects.length) return;
  const [moved] = openProjects.splice(idx, 1);
  openProjects.splice(targetIdx, 0, moved);
  projectTreeProvider?.setProjects(openProjects);
  persistProjectOrder();
  projectSearch?.provider.notifyContextChanged();
}

/** 移除项目（仅从侧边栏移除，不删除磁盘文件） */
function removeProject(filename: string): void {
  const idx = openProjects.findIndex((p) => p.filename === filename);
  if (idx === -1) return;
  const [removed] = openProjects.splice(idx, 1);
  projectChangeTracker.forget(filename);
  // G1：工作区依赖里移除该工程的出边/入边；最后一个工程关闭时清空工作区状态
  const key = normPath(filename);
  for (const [proj, deps] of Object.entries(workspaceDeps)) {
    if (normPath(proj) === key) delete workspaceDeps[proj];
    else workspaceDeps[proj] = deps.filter((d) => normPath(d) !== key);
  }
  invalidateOwnerIndex(); // P3：工程集合变化 → 属主索引失效
  macroNavigationGeneration++;
  macroNavigationIndex.clearProject(removed);
  if (activeProject?.filename === filename) {
    setActiveProject(openProjects[0], { persist: true });
  }
  projectTreeProvider?.setProjects(openProjects);
  refreshStatusBars();
  persistProjectOrder();
  markFallbackIndexDirty(); // P2：懒构建
  analysisTreeProvider?.refresh();
  projectSearch?.provider.notifyContextChanged();
  if (openProjects.length === 0) clearWorkspaceState();
  outputChannel.info(logT('[Code::Blocks] Project removed: {0}', removed.title));
}

/**
 * 保存工程：把内存模型写回 .cbp（对齐 CB Project → Save project）。
 * 平时编辑即落盘，此命令是显式保存入口与兜底。
 */
async function saveProjectToDisk(filename: string): Promise<void> {
  const project = openProjects.find((p) => normPath(p.filename) === normPath(filename));
  if (!project) return;
  try {
    writeCbpAndRemember(project.filename, serializeProject(project));
    projectTreeProvider?.setProjects(openProjects);
    outputChannel.info(logT('[Code::Blocks] Project saved: {0}', project.title));
    vscode.window.showInformationMessage(i18n.t('Project saved: {0}', path.basename(project.filename)));
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to save the project: {0}', (err as Error).message));
  }
}

/** 从工程移除多个文件（对齐 CB Project → Remove files...，磁盘文件保留） */
async function removeFilesFromProject(project: Project): Promise<void> {
  const files = project.files ?? [];
  if (!files.length) {
    vscode.window.showInformationMessage(i18n.t('This project has no files to remove.'));
    return;
  }
  const picks = await vscode.window.showQuickPick(
    files.map((f) => ({ label: f.relativeFilename })),
    {
      canPickMany: true,
      placeHolder: i18n.t('Select the files to remove from the project (the files on disk are kept)'),
    },
  );
  if (!picks || !picks.length) return;
  const confirm = await vscode.window.showWarningMessage(
    i18n.t('Remove {0} file(s) from project "{1}"? (the files on disk are kept)', picks.length, project.title),
    { modal: true },
    i18n.t('Remove'),
  );
  if (confirm !== i18n.t('Remove')) return;

  const failed: string[] = [];
  for (const pick of picks) {
    try {
      removeUnitFromCbp(project.filename, pick.label);
    } catch {
      failed.push(pick.label);
    }
  }
  const removed = picks.length - failed.length;
  if (removed > 0) {
    outputChannel.info(logT('[Code::Blocks] {0} file(s) removed from the project: {1}', removed, project.title));
    await reloadProjectFromDisk(project.filename);
  }
  if (failed.length) {
    vscode.window.showErrorMessage(i18n.t('Failed to remove the file: {0}', failed.join(', ')));
  }
}

/** 从项目移除文件（保留磁盘文件，写回 .cbp 删除对应 <Unit> 节点） */
async function removeFileFromProject(project: Project, file: ProjectFile): Promise<void> {
  const confirm = await vscode.window.showWarningMessage(
    i18n.t('Remove file "{1}" from project "{0}"? (the file on disk is kept)', path.basename(path.dirname(project.filename)), path.basename(file.relativeFilename)),
    { modal: true },
    i18n.t('Remove'),
  );
  if (confirm !== i18n.t('Remove')) return;

  try {
    removeUnitFromCbp(project.filename, file.relativeFilename);
    outputChannel.info(logT('[Code::Blocks] File removed from the project: {0}', file.relativeFilename));
    // 重新解析项目刷新树
    const idx = openProjects.findIndex((p) => p.filename === project.filename);
    if (idx !== -1) openProjects.splice(idx, 1);
    const wasActive = activeProject?.filename === project.filename;
    await openProject(project.filename);
    if (wasActive) {
      activeProject = openProjects.find((p) => p.filename === project.filename);
      projectTreeProvider?.setActiveProject(activeProject);
      updateTargetStatusBar();
      updateCompilerStatusBar();
    }
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to remove the file: {0}', (err as Error).message));
  }
}

/** 切换文件 compile/link 选项（写回 .cbp） */
async function toggleFileOption(project: Project, file: ProjectFile, opt: 'compile' | 'link', enable: boolean): Promise<void> {
  try {
    setUnitOptionInCbp(project.filename, file.relativeFilename, opt, enable);
    // 就地更新模型 + 单节点刷新；不再整工程重解析（大工程右键切换明显更快）
    if (opt === 'compile') file.compile = enable;
    else file.link = enable;
    projectTreeProvider?.refreshFile(project, file);
    const name = opt === 'compile' ? i18n.t('Compile') : i18n.t('Link');
    outputChannel.info(logT('[Code::Blocks] File {0} {1} = {2}', file.relativeFilename, name, enable));
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to toggle the {0} option: {1}', opt === 'compile' ? i18n.t('Compile') : i18n.t('Link'), (err as Error).message));
  }
}

/** 编辑文件自定义构建命令（右键快捷入口；留空则删除，写回 .cbp <Option buildCommand>） */
async function editFileBuildCommand(project: Project, file: ProjectFile): Promise<void> {
  const cmp = project.compilerId;
  const current = file.customBuildCommands[cmp];
  const value = await vscode.window.showInputBox({
    title: i18n.t('Custom build command: {0}', file.relativeFilename),
    prompt: i18n.t('Default compiler "{0}"; leave empty to remove the custom build command of this file', cmp),
    value: current?.command ?? '',
    placeHolder: i18n.t('For example: make -f custom.mk'),
    ignoreFocusOut: true,
  });
  if (value === undefined) return; // 用户取消

  // 对齐工程属性面板：trim 后为空则删除，否则启用该编译器的自定义命令
  const cmd = value.trim();
  if (cmd) {
    file.customBuildCommands[cmp] = { command: cmd, use: true };
  } else {
    delete file.customBuildCommands[cmp];
  }

  try {
    const xml = serializeProject(project);
    writeCbpAndRemember(project.filename, xml);
    outputChannel.info(logT('[Code::Blocks] Custom build command updated: {0}', file.relativeFilename));
    // 重新解析项目刷新树
    const idx = openProjects.findIndex((p) => p.filename === project.filename);
    if (idx !== -1) openProjects.splice(idx, 1);
    const wasActive = activeProject?.filename === project.filename;
    await openProject(project.filename);
    if (wasActive) {
      activeProject = openProjects.find((p) => p.filename === project.filename);
      projectTreeProvider?.setActiveProject(activeProject);
      updateTargetStatusBar();
      updateCompilerStatusBar();
    }
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to update the custom build command: {0}', (err as Error).message));
  }
}

/** 从 .cbp 删除指定文件的 <Unit> 节点（结构扫描器精确定位） */
function removeUnitFromCbp(cbpPath: string, relativeFilename: string): void {
  const src = readProjectText(cbpPath);
  const result = removeUnitFromCbpText(src.text, relativeFilename);
  if (!result.removed) throw new Error(i18n.t('File "{0}" not found in the .cbp', relativeFilename));
  writeProjectText(cbpPath, result.text, src);
}

/** 设置 .cbp 中指定文件的 <Option compile/link> 值（无则新增；启用 = 删除 = 缺省） */
function setUnitOptionInCbp(cbpPath: string, relativeFilename: string, opt: 'compile' | 'link', enable: boolean): void {
  const src = readProjectText(cbpPath);
  if (findUnitTags(src.text, relativeFilename).length === 0) {
    throw new Error(i18n.t('File "{0}" not found in the .cbp', relativeFilename));
  }
  const result = setUnitOptionInCbpText(src.text, relativeFilename, opt, enable);
  if (result.changed) writeProjectText(cbpPath, result.text, src);
}

/** 添加文件到项目（参考 Code::Blocks cbProject::AddFile） */
async function addFilesToProject(filename: string): Promise<void> {
  const project = openProjects.find((p) => p.filename === filename);
  if (!project) {
    vscode.window.showWarningMessage(i18n.t('Project not found'));
    return;
  }

  const uris = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectMany: true,
    canSelectFolders: false,
    openLabel: i18n.t('Add Files'),
    filters: {
      [i18n.t('Source files')]: ['c', 'cpp', 'cc', 'cxx', 'h', 'hpp', 'hh', 'rc', 's', 'S'],
      [i18n.t('All files')]: ['*'],
    },
  });
  if (!uris || uris.length === 0) return;

  const basePath = project.basePath;
  const existing = new Set(project.files.map((f) => f.relativeFilename));
  const addedUnits: string[] = [];
  const addedCount = { value: 0 };

  for (const uri of uris) {
    const abs = uri.fsPath;
    // 计算相对项目根的 Unix 路径（对应 Code::Blocks 的 relativeFilename，可能含 ../）
    const rel = path.relative(basePath, abs).replace(/\\/g, '/');
    if (!rel) continue;
    if (existing.has(rel)) {
      continue; // 已存在，跳过
    }
    existing.add(rel);

    // 按扩展名决定 compilerVar（对应 Code::Blocks 的 C_EXT/RESOURCE_EXT/CPP）
    const ext = path.extname(abs).toLowerCase();
    const unit = buildUnitXmlForTargets(rel, ext, null);
    addedUnits.push(unit);
    addedCount.value++;
  }

  if (addedUnits.length === 0) {
    vscode.window.showInformationMessage(i18n.t('No new files to add (they may already exist)'));
    return;
  }

  // 写回 .cbp：在 </Project> 之前插入 <Unit> 节点
  try {
    writeUnitsToCbp(project.filename, addedUnits);
    outputChannel.info(logT('[Code::Blocks] Added to {0}: {1} file(s)', path.basename(project.filename), addedCount.value));
    // 重新解析项目以刷新树（移除旧的再重新打开）
    const idx = openProjects.findIndex((p) => p.filename === project.filename);
    if (idx !== -1) openProjects.splice(idx, 1);
    const wasActive = activeProject?.filename === project.filename;
    await openProject(project.filename);
    if (wasActive) {
      activeProject = openProjects.find((p) => p.filename === project.filename);
      projectTreeProvider?.setActiveProject(activeProject);
      updateTargetStatusBar();
      updateCompilerStatusBar();
    }
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to add files: {0}', (err as Error).message));
  }
}

/**
 * P3 重命名文件（对齐 ProjectManagerUI::OnTreeItemRename，projectmanagerui.cpp:2852-2916）：
 *   1. 拒绝自动生成文件（`pf->AutoGeneratedBy()` 时 CB 直接报错）；
 *   2. 构建进行中 / 只读文件拒绝；
 *   3. 编辑器已打开该文件时先保存并关闭（Windows 上占用会让 rename 失败）；
 *   4. 磁盘改名（大小写仅变体允许；失败回退两段式改名）；
 *   5. `.cbp` 文本手术：仅该 `<Unit filename>` 改新值（保留全部子 `<Option>`）；
 *   6. 其它已打开工程引用同一绝对路径 → 仅提示（对齐 CB：只改当前工程）；
 *   7. 重解析刷新 + 打开新文件。
 */
async function renameProjectFile(project: Project, file: ProjectFile): Promise<void> {
  if (file.autoGeneratedBy) {
    vscode.window.showErrorMessage(
      i18n.t('Cannot rename an auto-generated file: {0} (generated by {1})', file.relativeFilename, file.autoGeneratedBy),
    );
    return;
  }
  if (buildInProgress) {
    vscode.window.showWarningMessage(i18n.t('A build is in progress — stop it or wait for it to finish before renaming files'));
    return;
  }

  const abs = file.absolutePath;
  if (!fs.existsSync(abs)) {
    vscode.window.showErrorMessage(i18n.t('File does not exist, cannot rename: {0}', abs));
    return;
  }
  try {
    fs.accessSync(abs, fs.constants.W_OK);
  } catch {
    vscode.window.showErrorMessage(i18n.t('File is read-only, cannot rename: {0}', abs));
    return;
  }

  const oldName = path.basename(abs);
  const input = await vscode.window.showInputBox({
    prompt: i18n.t('Rename {0} (file name only, the directory is unchanged)', file.relativeFilename),
    value: oldName,
    validateInput: (v) => {
      const name = v.trim();
      if (!name) return i18n.t('Name cannot be empty');
      if (name === oldName) return i18n.t('Name is unchanged');
      if (/[\\/:*?"<>|]/.test(name)) return i18n.t('Name cannot contain the characters \\ / : * ? " < > |');
      if (name === '.' || name === '..') return i18n.t('Invalid name');
      return undefined;
    },
  });
  if (input === undefined) return;
  const newName = input.trim();
  if (newName === oldName) return;

  const dir = path.dirname(abs);
  const newAbs = path.join(dir, newName);
  const caseOnly = newAbs.toLowerCase() === abs.toLowerCase();
  if (!caseOnly && fs.existsSync(newAbs)) {
    vscode.window.showErrorMessage(i18n.t('The target file already exists: {0}', newAbs));
    return;
  }

  // 3. 编辑器占用：保存并关闭（否则 Windows 上可能 EPERM/EBUSY）
  const docs = vscode.workspace.textDocuments.filter(
    (d) => d.uri.scheme === 'file' && normPath(d.uri.fsPath).toLowerCase() === normPath(abs).toLowerCase(),
  );
  if (docs.length) {
    const confirm = await vscode.window.showWarningMessage(
      i18n.t('This file is open in an editor; save and close it before renaming. Continue?'),
      { modal: true },
      i18n.t('Continue'),
    );
    if (confirm !== i18n.t('Continue')) return;
    for (const doc of docs) {
      try {
        if (doc.isDirty) await doc.save();
      } catch {
        vscode.window.showErrorMessage(i18n.t('Save failed, rename aborted: {0}', doc.fileName));
        return;
      }
    }
    // 按 Tab 精确关闭（找不到同 uri 标签页时退化为关闭活动编辑器）
    const tabs = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter(
        (t) =>
          t.input instanceof vscode.TabInputText &&
          normPath(t.input.uri.fsPath).toLowerCase() === normPath(abs).toLowerCase(),
      );
    if (tabs.length) {
      await vscode.window.tabGroups.close(tabs);
    }
  }

  // 4. 磁盘改名（大小写仅变体或占用失败 → 两段式）
  try {
    fs.renameSync(abs, newAbs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (caseOnly || code === 'EPERM' || code === 'EBUSY') {
      const tmpAbs = path.join(dir, `.${oldName}.cb-rename-${process.pid}`);
      try {
        fs.renameSync(abs, tmpAbs);
        fs.renameSync(tmpAbs, newAbs);
      } catch (err2) {
        try {
          fs.renameSync(tmpAbs, abs);
        } catch {
          // 回滚也失败：保留现场，错误信息已足够定位
        }
        vscode.window.showErrorMessage(i18n.t('Rename failed: {0}', (err2 as Error).message));
        return;
      }
    } else {
      vscode.window.showErrorMessage(i18n.t('Rename failed: {0}', (err as Error).message));
      return;
    }
  }

  // 5. `.cbp` 文本手术（保留全部子节点与格式）
  const oldRel = file.relativeFilename;
  const relDir = path.relative(project.basePath, dir).replace(/\\/g, '/');
  const newRel = relDir && !relDir.startsWith('..') ? `${relDir}/${newName}` : newName;
  let cbpUpdated = false;
  try {
    const src = readProjectText(project.filename);
    const { text, replaced } = renameUnitInCbpText(src.text, oldRel, newRel);
    if (replaced) {
      writeProjectText(project.filename, text, src);
      cbpUpdated = true;
      outputChannel.info(logT('[Code::Blocks] File renamed: {0} → {1}', oldRel, newRel));
    }
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Renamed on disk but updating the project reference failed: {0} (fix the .cbp manually)', (err as Error).message));
  }
  if (!cbpUpdated) {
    vscode.window.showWarningMessage(i18n.t('Could not update the reference "{0}" in the .cbp (the file was renamed on disk)', oldRel));
  }

  // 6. 其它已打开工程引用同一文件 → 仅提示（对齐 CB 不自动修改）
  const others = openProjects.filter(
    (p) =>
      p.filename !== project.filename &&
      p.files.some((f) => normPath(f.absolutePath).toLowerCase() === normPath(abs).toLowerCase()),
  );
  if (others.length) {
    vscode.window.setStatusBarMessage(
      i18n.t('Note: {0} other opened project(s) reference this file (they still point to the old path and need manual fixing)', others.length),
      6000,
    );
  }

  // 7. 重解析刷新 + 打开新文件
  const idx = openProjects.findIndex((p) => p.filename === project.filename);
  if (idx !== -1) openProjects.splice(idx, 1);
  const wasActive = activeProject?.filename === project.filename;
  await openProject(project.filename);
  if (wasActive) {
    activeProject = openProjects.find((p) => p.filename === project.filename);
    projectTreeProvider?.setActiveProject(activeProject);
    updateTargetStatusBar();
    updateCompilerStatusBar();
  }
  await vscode.window.showTextDocument(vscode.Uri.file(newAbs), { preview: false });
}

/**
 * 递归添加目录下所有源文件到项目（对齐 ProjectManagerUI::OnAddFilesToProjectRecursively，projectmanagerui.cpp:1625-1712）。
 * 流程：选目录 → 递归枚举（过滤 SCM/obj/bin/*.cbp）→ 多选确认 → 多目标时选归属目标 → 写入 .cbp。
 */
async function addFilesRecursivelyToProject(filename: string): Promise<void> {
  const project = openProjects.find((p) => p.filename === filename);
  if (!project) {
    vscode.window.showWarningMessage(i18n.t('Project not found'));
    return;
  }

  const uris = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: i18n.t('Add this directory recursively'),
    defaultUri: vscode.Uri.file(project.basePath),
  });
  if (!uris || uris.length === 0) return;
  const rootDir = uris[0].fsPath;

  // 递归枚举 + 转成相对项目根的路径（保护性差异：限制在工程目录子树内）
  const existing = new Set(project.files.map((f) => f.relativeFilename));
  const rels: { rel: string; abs: string }[] = [];
  for (const r of enumerateRecursiveSourceFiles(rootDir)) {
    const abs = path.join(rootDir, r);
    const rel = path.relative(project.basePath, abs).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (existing.has(rel)) continue;
    rels.push({ rel, abs });
  }
  if (rels.length === 0) {
    vscode.window.showInformationMessage(i18n.t('No source files to add in that directory (they may all be in the project already)'));
    return;
  }

  // 多选确认（默认全选，对齐 MultiSelectDlg）
  const picked = await vscode.window.showQuickPick(
    rels.map(({ rel }) => ({ label: path.basename(rel), description: rel, picked: true })),
    {
      canPickMany: true,
      matchOnDescription: true,
      placeHolder: i18n.t('Recursively add {0} file(s) to {1} (all selected by default)', rels.length, path.basename(project.filename)),
    },
  );
  if (!picked || picked.length === 0) return;
  const chosen = picked.map((p) => p.description!).filter(Boolean);

  // 归属目标：仅当多于一个构建目标时询问（对齐 CB：prj->GetBuildTargetsCount() != 1 才弹目标选择）
  let subset: string[] | null = null;
  if (project.buildTargets.length > 1) {
    const ALL = i18n.t('All build targets (default)');
    const tPick = await vscode.window.showQuickPick([ALL, ...project.buildTargets.map((t) => t.title)], {
      placeHolder: i18n.t('Which build target should the newly added files belong to?'),
    });
    if (tPick === undefined) return;
    if (tPick !== ALL) subset = [tPick];
  }

  const units = chosen.map((rel) => buildUnitXmlForTargets(rel, path.extname(rel).toLowerCase(), subset));
  try {
    writeUnitsToCbp(project.filename, units);
    outputChannel.info(
      logT('[Code::Blocks] Recursively added to {0}: {1} file(s)', path.basename(project.filename), units.length) +
        (subset ? logT('(Targets: {0})', subset[0]) : ''),
    );
    // 重新解析项目以刷新树（与「添加文件」一致：移除旧的再重新打开）
    const idx = openProjects.findIndex((p) => p.filename === project.filename);
    if (idx !== -1) openProjects.splice(idx, 1);
    const wasActive = activeProject?.filename === project.filename;
    await openProject(project.filename);
    if (wasActive) {
      activeProject = openProjects.find((p) => p.filename === project.filename);
      projectTreeProvider?.setActiveProject(activeProject);
      updateTargetStatusBar();
      updateCompilerStatusBar();
    }
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to add files recursively: {0}', (err as Error).message));
  }
}

/** 查找文件候选条目 */
interface FindFileEntry {
  label: string;
  description: string;
  kind: 'file' | 'cbp';
  project?: Project;
  file?: ProjectFile;
  filename?: string;
}

/**
 * 查找文件（对齐 ProjectManagerUI::OnFindFile，projectmanagerui.cpp:2560-2690）：
 *   - 作用域 = 选中节点（项目 / 文件夹 / 虚拟文件夹 / 文件分组）内的全部文件；命令面板 = 活动工程，多工程时列出全部
 *   - 工作区场景额外列出工作区内的 *.cbp 条目（选中即打开工程，对齐 CB 的 fileNameMap 解析）
 *   - 行为 = 在工程树中定位并选中（对齐 CB 的树定位）；codeblocks.ui.findFileOpen 打开时同时打开文件
 *     （对齐 CB 的 "Open file" 复选框，配置 /find_file_open 默认 false）
 */
async function findFileCommand(node?: any): Promise<void> {
  const entries: FindFileEntry[] = [];

  if (node?.project) {
    const project: Project = node.project;
    const files = projectTreeProvider ? projectTreeProvider.filesUnder(node) : [...project.files];
    for (const f of files) {
      entries.push({
        label: path.basename(f.relativeFilename),
        description: `${path.basename(path.dirname(project.filename))} / ${f.relativeFilename}`,
        kind: 'file',
        project,
        file: f,
      });
    }
  } else {
    for (const p of openProjects) {
      for (const f of p.files) {
        entries.push({
          label: path.basename(f.relativeFilename),
          description: `${path.basename(path.dirname(p.filename))} / ${f.relativeFilename}`,
          kind: 'file',
          project: p,
          file: f,
        });
      }
    }
    // 工作区内的 .cbp（未打开的项目）：选中即打开工程
    try {
      const cbps = await vscode.workspace.findFiles('**/*.cbp', '**/{obj,bin,node_modules,.git,.objs,.deps}/**', 500);
      for (const uri of cbps) {
        if (openProjects.some((p) => normPath(p.filename) === normPath(uri.fsPath))) continue;
        entries.push({
          label: path.basename(uri.fsPath),
          description: i18n.t('Project file: {0}', vscode.workspace.asRelativePath(uri)),
          kind: 'cbp',
          filename: uri.fsPath,
        });
      }
    } catch {
      // 未打开工作区：忽略
    }
  }

  if (entries.length === 0) {
    vscode.window.showInformationMessage(i18n.t('No files to search'));
    return;
  }

  const pick = await vscode.window.showQuickPick(
    entries.map((e) => ({ label: e.label, description: e.description, entry: e })),
    {
      placeHolder: i18n.t('Find file ({0} in scope)', entries.length),
      matchOnDescription: true,
    },
  );
  if (!pick) return;

  const chosen = (pick as any).entry as FindFileEntry;
  if (chosen.kind === 'cbp' && chosen.filename) {
    await vscode.commands.executeCommand('codeblocks.openProject', vscode.Uri.file(chosen.filename));
    return;
  }
  if (!chosen.project || !chosen.file) return;

  // 对齐 CB：默认仅在树中定位；勾选「Open file」时额外打开（设置 ui.findFileOpen）
  const openAfter = vscode.workspace.getConfiguration('codeblocks').get<boolean>('ui.findFileOpen', false);
  if (projectTreeProvider && projectTreeView) {
    const treeNode = projectTreeProvider.findFileNode(chosen.project, chosen.file);
    try {
      await projectTreeView.reveal(treeNode as any, { select: true, focus: true, expand: true });
    } catch {
      // 视图/树不可用时退化为打开文件
      await vscode.window.showTextDocument(vscode.Uri.file(chosen.file.absolutePath), { preview: false });
      return;
    }
  }
  if (openAfter) {
    await vscode.window.showTextDocument(vscode.Uri.file(chosen.file.absolutePath), { preview: false });
  }
}

/** 在 <Project> 内插入 <Unit>（优先 <Extensions> 之前；保留原文件格式与原编码） */
function writeUnitsToCbp(cbpPath: string, units: string[]): void {
  const src = readProjectText(cbpPath);
  const next = insertUnitsIntoProjectText(src.text, units);
  if (next === src.text) {
    if (!/<Project\b/.test(src.text)) throw new Error(i18n.t('Cannot find the </Project> node'));
    return;
  }
  writeProjectText(cbpPath, next, src);
}

/** P6：编译器实例结果缓存（键 = id + masterPath + compilerPrograms；配置变化自动换键重建）。
 *  全仓 getCompiler 调用点已核查为只读使用（无外部字段写入），可安全共享实例。 */
const compilerResultCache = new BoundedMap<string, Compiler>(24);

/** 查询编译器版本字符串 —— 已移入 src/compiler/compilerVersion.ts（模块级缓存，避免重复同步 spawn） */
function getCompiler(compilerId?: string): Compiler {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  const id = compilerId ?? cfg.get<string>('compilerId', 'gcc');
  const masterPath = cfg.get<string>('masterPath', '');
  // D-20：程序路径按「实际使用的家族」解析（旧扁平形态只属于写入时的全局 compilerId）
  const programs = resolveProgramsForCompiler(
    cfg.get<unknown>('compilerPrograms', {}),
    id,
    cfg.get<string>('compilerId', 'gcc'),
  );
  // P6：缓存命中直接返回（不再重复读取/解析编译器 XML，含 extends 链）
  const cacheKey = buildCompilerCacheKey(id, masterPath, programs, languageFlagsSignature(id));
  const cached = compilerResultCache.get(cacheKey);
  if (cached) return cached;
  const built = buildCompilerInstance(id, masterPath, cfg);
  compilerResultCache.set(cacheKey, built);
  return built;
}

/** 构建编译器实例（无缓存路径；getCompiler 的内部实现，逻辑与原函数一致） */
function buildCompilerInstance(
  id: string,
  masterPath: string,
  cfg: vscode.WorkspaceConfiguration,
): Compiler {
  // 实现已下沉到 compiler/compilerFactory.ts（CLI/MCP 共用同一装配逻辑）；
  // 仅 C / 仅 C++ 参数（用户覆盖优先，否则用 XML <Sort> 基线）通过 languageFlags 注入。
  return buildCompilerInstanceCore(id, masterPath, cfg, {
    loader: compilerLoader,
    codeBlocksConfig,
    languageFlags: readLanguageFlags,
  });
}

/** 可选编译器列表（资源 options_<id>.xml + default.conf 用户编译器 + 当前设置），供 Build options → Selected compiler */
function listCompilers(): Array<{ id: string; name: string }> {
  const out = new Map<string, string>();
  const add = (id: string, name?: string): void => {
    const key = (id || '').trim();
    if (!key) return;
    if (!out.has(key)) out.set(key, (name || '').trim() || codeBlocksConfig?.find(key)?.name || key);
  };
  if (compilerResourcesDir && fs.existsSync(compilerResourcesDir)) {
    for (const file of fs.readdirSync(compilerResourcesDir)) {
      const m = /^options_(.+)\.xml$/i.exec(file);
      // options_common_*.xml 是 <Common name="..."> 引入的片段，不是可选编译器
      if (m && !/^common(_|$)/i.test(m[1])) add(m[1], compilerLoader?.metadataFor(m[1])?.name);
    }
  }
  for (const cfg of codeBlocksConfig?.listUserCompilers() ?? []) add(cfg.id, cfg.name);
  add(vscode.workspace.getConfiguration('codeblocks').get<string>('compilerId', 'gcc'));
  return [...out.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** compilerRegistry 纯模块的宿主依赖（X1：空 ID 缺省链与注册判定） */function compilerRegistryDeps(): CompilerRegistryDeps {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  return {
    configuredId: () => cfg.get<string>('compilerId', 'gcc'),
    isRegistered: (id) => !!codeBlocksConfig?.find(id),
    hasResourceFile: (name) => !!compilerResourcesDir && fs.existsSync(path.join(compilerResourcesDir, name)),
  };
}

/**
 * 构建用目标编译器解析器 —— 对齐 CompilerFactory::GetCompiler(target->GetCompilerID())：
 * 编译器 ID 未注册（无 options_<id>.xml、非用户自定义编译器、非当前配置编译器）时返回 undefined，
 * 由 BuildEngine 报「invalid compiler」并跳过该目标（对齐 PreprocessJob CompilerValid + PrintInvalidCompiler）。
 * UI 路径（状态栏/面板）仍用 getCompiler（未注册时回退 GCC 模板）。
 *
 * X1：空 ID（工程/目标均无 `<Option compiler>`）按 CB 加载器缺省处理（projectloader.cpp:396 字面 "gcc"）
 * ——不再误判为无效编译器；'gcc' 未注册时回退设置 codeblocks.compilerId（见 compilerRegistry 纯模块）。
 */
function resolveTargetCompiler(compilerId: string): Compiler | undefined {
  const deps = compilerRegistryDeps();
  const id = findRegisteredCompilerId(resolveEffectiveCompilerId(compilerId, deps), deps);
  return id ? getCompiler(id) : undefined;
}

/** 编译器探测结果跨会话缓存（globalState；TTL 24h 或 masterPath 变化失效） */
const DETECT_CACHE_KEY = 'codeblocks.detectedCompilersCache';
const DETECT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

interface DetectCacheEntry {
  masterPath: string;
  at: number;
  list: DetectedCompiler[];
}

function loadDetectCache(): DetectCacheEntry | undefined {
  try {
    const raw = extContext?.globalState.get<DetectCacheEntry>(DETECT_CACHE_KEY);
    if (!raw || !Array.isArray(raw.list)) return undefined;
    if (Date.now() - (raw.at ?? 0) > DETECT_CACHE_TTL_MS) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

function saveDetectCache(masterPath: string, list: DetectedCompiler[]): void {
  try {
    void extContext?.globalState.update(DETECT_CACHE_KEY, { masterPath, at: Date.now(), list });
  } catch { /* 非关键 */ }
}

// ---------------- R4：编译缓存（ccache / sccache）检测、提示与安装引导 ----------------

/** 提示去抖标记（globalState；修改两项编译缓存设置时会自动重置） */
const CC_FLAG_MISSING = 'codeblocks.compilerCache.missingPrompted';
const CC_FLAG_NOT_FOUND = 'codeblocks.compilerCache.notFoundPrompted';
const CC_FLAG_DONT_ASK = 'codeblocks.compilerCache.dontAsk';

function ccPromptFlags(): CompilerCachePromptFlags {
  return {
    notFoundShown: extContext?.globalState.get<boolean>(CC_FLAG_NOT_FOUND) === true,
    missingShown: extContext?.globalState.get<boolean>(CC_FLAG_MISSING) === true,
    dontAsk: extContext?.globalState.get<boolean>(CC_FLAG_DONT_ASK) === true,
  };
}

/** 设置变化时重置提示标记（「不再提示」一并复位：新状态可再次提示） */
async function resetCompilerCachePromptFlags(): Promise<void> {
  try {
    await extContext?.globalState.update(CC_FLAG_MISSING, false);
    await extContext?.globalState.update(CC_FLAG_NOT_FOUND, false);
    await extContext?.globalState.update(CC_FLAG_DONT_ASK, false);
  } catch { /* 非关键 */ }
}

function ccCurrentConfig(): { kind: CompilerCacheKind; explicit: string } {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  return {
    kind: normalizeCompilerCacheKind(cfg.get<string>('build.compilerCache', 'none')),
    explicit: cfg.get<string>('build.compilerCachePath', '') || '',
  };
}

let ccDetectionCache: CompilerCacheDetection | undefined;

/** 检测 ccache/sccache（显式路径只对选中工具生效；结果会话缓存，force/设置变化/安装动作后重探） */
async function detectCompilerCacheTools(force = false): Promise<CompilerCacheDetection> {
  if (ccDetectionCache && !force) return ccDetectionCache;
  const { kind, explicit } = ccCurrentConfig();
  const det: CompilerCacheDetection = {};
  for (const tool of ['ccache', 'sccache'] as const) {
    const p = resolveCompilerCachePath(tool, kind === tool ? explicit : '');
    if (!p) continue;
    det[tool] = { path: p, version: await queryToolVersion(p) };
  }
  ccDetectionCache = det;
  return det;
}

async function hasWinget(): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  return new Promise((resolve) => {
    try {
      execFile('winget', ['--version'], { timeout: 3000, windowsHide: true }, (err) => resolve(!err));
    } catch {
      resolve(false);
    }
  });
}

/**
 * R4 提示矩阵（「启用询问」为每次激活弹出，其余一次性；manual=true 绕过标记——用户显式重新检测）：
 * 未启用未检测到 → 安装提示；未启用检测到 → 询问启用；已启用未找到 → 失效提示（构建仍静默回退）
 */
async function checkCompilerCachePrompt(manual = false): Promise<void> {
  try {
    const { kind, explicit } = ccCurrentConfig();
    const det = await detectCompilerCacheTools(manual);
    // 检测结果输出（版本号 + 路径）：激活 / 设置变化 / 重检后写入输出通道，便于核对生效状态
    for (const t of ['ccache', 'sccache'] as const) {
      const info = det[t];
      if (!info) continue;
      outputChannel?.info(
        logT('[Code::Blocks] Compiler cache: detected {0} {1} → {2} ({3})', t, info.version ?? logT('(version unknown)'), info.path, kind === t ? logT('Enabled') : logT('Disabled')),
      );
    }
    const action = decideCompilerCachePrompt(kind, det, ccPromptFlags(), manual);
    if (action.kind === 'install-hint') {
      await extContext?.globalState.update(CC_FLAG_NOT_FOUND, true);
      const pick = await vscode.window.showInformationMessage(
        i18n.t('No ccache / sccache (compiler cache) detected. Enabling it speeds up repeated builds significantly (branch switches and post-Clean rebuilds benefit the most).'),
        i18n.t('How to install'), i18n.t('Don\'t show again'),
      );
      if (pick === i18n.t('How to install')) await installCompilerCacheGuide();
      else if (pick === i18n.t('Don\'t show again')) await extContext?.globalState.update(CC_FLAG_DONT_ASK, true);
      return;
    }
    if (action.kind === 'enable') {
      const labels = action.tools.map((t) => {
        const v = det[t]?.version;
        return i18n.t('Enable {0}{1}', t, v ? i18n.t('(v{0})', v) : '');
      });
      const describe = (t: CompilerCacheTool): string => {
        const v = det[t]?.version;
        return v ? `${t} ${v}` : t;
      };
      const pick = await vscode.window.showInformationMessage(
        i18n.t('Compiler cache tool(s) detected: {0}. Enable? (only standard compile commands get the cache program prefixed; link/script/custom commands are unaffected)', action.tools.map(describe).join(' / ')),
        ...labels, i18n.t('Don\'t show again'),
      );
      if (pick === i18n.t('Don\'t show again')) {
        await extContext?.globalState.update(CC_FLAG_DONT_ASK, true);
        return;
      }
      const idx = labels.indexOf(pick ?? '');
      if (idx >= 0) {
        const tool = action.tools[idx];
        const cfg = vscode.workspace.getConfiguration('codeblocks');
        // 已有工作区/文件夹级覆盖时写到对应作用域（写 Global 会被覆盖 → 提示「已启用」但实际不生效）
        const inspect = cfg.inspect<string>('build.compilerCache');
        const target = inspect?.workspaceFolderValue !== undefined
          ? vscode.ConfigurationTarget.WorkspaceFolder
          : inspect?.workspaceValue !== undefined
            ? vscode.ConfigurationTarget.Workspace
            : vscode.ConfigurationTarget.Global;
        await cfg.update('build.compilerCache', tool, target);
        clearCompilerCacheResolveCache();
        vscode.window.showInformationMessage(
          i18n.t('Compiler cache {0} ({1}) is enabled; {2} will be prefixed to subsequent standard compile commands.', tool, det[tool]?.path ?? '', tool),
        );
      }
      return;
    }
    if (action.kind === 'missing') {
      await extContext?.globalState.update(CC_FLAG_MISSING, true);
      const pick = await vscode.window.showWarningMessage(
        i18n.t('Compiler cache {0} is enabled, but no executable was found{1}. The build will fall back to the original compiler.', action.tool, explicit ? i18n.t('(compilerCachePath = {0} is invalid)', explicit) : ''),
        i18n.t('Installation guide'), i18n.t('Set the path again'), i18n.t('Don\'t show again'),
      );
      if (pick === i18n.t('Installation guide')) await installCompilerCacheGuide();
      else if (pick === i18n.t('Set the path again')) {
        await vscode.commands.executeCommand('workbench.action.openSettings', 'codeblocks.build.compilerCachePath');
      } else if (pick === i18n.t('Don\'t show again')) await extContext?.globalState.update(CC_FLAG_DONT_ASK, true);
      return;
    }
  } catch { /* 非关键：检测失败不影响扩展功能 */ }
}

/** 引导安装（QuickPick → 复制命令 / 终端执行 / 打开下载页 / 重新检测；不静默安装） */
async function installCompilerCacheGuide(): Promise<void> {
  const pick = await vscode.window.showQuickPick(
    [
      { label: 'ccache', description: i18n.t('{0} · ccache.dev (works with GCC/Clang and embedded toolchains alike)', COMPILER_CACHE_INSTALL.ccache.license) },
      { label: 'sccache', description: i18n.t('{0} · Mozilla (local disk cache; cloud back ends are also supported)', COMPILER_CACHE_INSTALL.sccache.license) },
    ],
    { placeHolder: i18n.t('Select the compiler cache tool to install (the extension only guides you, it never installs silently)'), ignoreFocusOut: true },
  );
  if (!pick) return;
  const tool = pick.label as CompilerCacheTool;
  const wingetAvailable = await hasWinget();
  const items = buildInstallGuideItems(tool, wingetAvailable).map((it) => ({
    label: it.label, description: it.description, action: it.action,
  }));
  const sel = await vscode.window.showQuickPick(items, {
    placeHolder: i18n.t('Install {0} (if winget is unavailable, install manually from the official download page)', tool),
    ignoreFocusOut: true,
  });
  if (!sel) return;
  const info = COMPILER_CACHE_INSTALL[tool];
  if (sel.action === 'winget-copy') {
    await vscode.env.clipboard.writeText(info.wingetCommand);
    vscode.window.createTerminal('Compiler Cache Install').show();
    vscode.window.showInformationMessage(i18n.t('Install command copied — paste it into a terminal: {0}', info.wingetCommand));
  } else if (sel.action === 'winget-run') {
    const confirm = await vscode.window.showWarningMessage(
      i18n.t('The winget install will run in the terminal (a UAC elevation prompt may appear): {0}', info.wingetCommand),
      { modal: true }, i18n.t('Continue'),
    );
    if (confirm !== i18n.t('Continue')) return;
    const term = vscode.window.createTerminal('Compiler Cache Install');
    term.show();
    term.sendText(info.wingetCommand);
    vscode.window.showInformationMessage(i18n.t('Installation started; when it finishes, run this command again and choose "Re-detect and enable".'));
  } else if (sel.action === 'open-download') {
    await vscode.env.openExternal(vscode.Uri.parse(info.downloadUrl));
    vscode.window.showInformationMessage(i18n.t('The official download page has been opened; after installing, run this command again and choose "Re-detect and enable".'));
  } else if (sel.action === 'redetect') {
    clearCompilerCacheResolveCache();
    ccDetectionCache = undefined;
    await checkCompilerCachePrompt(true);
    return;
  }
  // 安装动作收尾：附加一次「重新检测」（含 winget 安装完成后的启用路径）
  const again = await vscode.window.showInformationMessage(i18n.t('Once installed you can re-detect and enable it right away.'), i18n.t('Re-detect'));
  if (again === i18n.t('Re-detect')) {
    clearCompilerCacheResolveCache();
    ccDetectionCache = undefined;
    await checkCompilerCachePrompt(true);
  }
}

async function detectCompilers(): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  const masterPath = cfg.get<string>('masterPath', '');

  interface CompilerPick extends vscode.QuickPickItem { compiler?: DetectedCompiler; }
  const toItems = (list: DetectedCompiler[]): CompilerPick[] =>
    list.map((d) => ({
      label: d.name,
      description: d.version ?? d.masterPath,
      detail: d.cCompilerPath,
      compiler: d,
    }));

  // 跨会话缓存预填（masterPath 一致且未过期）
  const cached = loadDetectCache();
  const initial = cached && cached.masterPath === masterPath ? cached.list : [];

  // 立即弹窗（缓存预填 + busy 进度条），后台异步并行探测，完成后刷新列表
  const qp = vscode.window.createQuickPick<CompilerPick>();
  qp.placeholder = initial.length ? i18n.t('Select the compiler to use (re-detecting in the background…)') : i18n.t('Detecting compilers…');
  qp.busy = true;
  qp.items = toItems(initial);

  let chosen: CompilerPick | undefined;
  const done = new Promise<void>((resolve) => {
    qp.onDidAccept(() => {
      chosen = qp.selectedItems[0];
      qp.hide();
    });
    qp.onDidHide(() => resolve());
  });
  qp.show();

  // 让出主线程，先渲染弹窗，再开始探测
  await new Promise((r) => setImmediate(r));
  let detected: DetectedCompiler[] | undefined;
  try {
    detected = await detectAllCompilersAsync(masterPath);
  } catch {
    detected = undefined;
  }

  if (detected) {
    saveDetectCache(masterPath, detected);
    if (!chosen) {
      qp.busy = false;
      qp.placeholder = i18n.t('Select the compiler to use');
      qp.items = toItems(detected);
      if (detected.length === 0) {
        qp.hide();
        vscode.window.showWarningMessage(i18n.t('No usable compiler detected (GCC/Clang/MSVC/RISC-V)'));
      }
    }
  } else if (!chosen) {
    qp.busy = false;
    qp.placeholder = initial.length ? i18n.t('Select the compiler to use (detection failed; showing cached results)') : i18n.t('Compiler detection failed');
    if (initial.length === 0) {
      qp.hide();
      vscode.window.showWarningMessage(i18n.t('Compiler detection failed (see the Code::Blocks output for details)'));
    }
  }

  await done;
  qp.dispose();

  const picked = chosen?.compiler;
  if (picked) {
    // D-20：写入前先取当前全局 compilerId —— 旧扁平形态会被归入该 id（它正是被写入时的拥有者）
    const prevCompilerId = cfg.get<string>('compilerId', 'gcc');
    await cfg.update('compilerId', picked.id, vscode.ConfigurationTarget.Global);
    if (picked.masterPath) {
      await cfg.update('masterPath', picked.masterPath, vscode.ConfigurationTarget.Global);
    }
    // 交叉编译器：按 compiler id 分组持久化完整程序路径；标准编译器：删除该 id 的条目（回退到 PATH 查找）
    const nextPrograms = setProgramsForCompiler(
      cfg.get<unknown>('compilerPrograms', {}),
      picked.id,
      picked.programs,
      prevCompilerId,
    );
    await cfg.update('compilerPrograms', nextPrograms, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(i18n.t('Compiler selected: {0}', picked.name));
    updateCompilerStatusBar();
  }
}

async function showCodeStats(): Promise<void> {
  const project = requireProject();
  if (!project) return;

  const files = project.files
    .map((f) => f.absolutePath)
    .filter((p) => isSourceFile(p));

  if (files.length === 0) {
    vscode.window.showWarningMessage(i18n.t('The project has no source files to count'));
    return;
  }

  const { perFile, aggregate } = countFiles(files);

  outputChannel.clear();
  outputChannel.info(logT('=== Code Statistics ==='));
  outputChannel.info(logT('Files: {0}', aggregate.files));
  outputChannel.info(logT('Total lines: {0}', aggregate.total));
  outputChannel.info(logT('Code lines: {0}', aggregate.code));
  outputChannel.info(logT('Comment lines: {0}', aggregate.comment));
  outputChannel.info(logT('Blank lines:   {0}', aggregate.blank));
  outputChannel.info('');
  outputChannel.info(logT('--- Per-file details ---'));
  for (const s of perFile) {
    outputChannel.info(
      logT('{0}\ttotal {1} code {2} comment {3} blank {4}', s.filename, s.total, s.code, s.comment, s.blank),
    );
  }
  outputChannel.show(true);
}

async function showTodoList(): Promise<void> {
  const project = requireProject();
  if (!project) return;

  const files = project.files.map((f) => f.absolutePath);
  // R12：关键字可由设置自定义（codeblocks.todo.keywords）
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  const keywords = (cfg.get<string[]>('todo.keywords', TODO_KEYWORDS_DEFAULT) ?? []).map((k) => String(k).trim()).filter(Boolean);
  const effectiveKeywords = keywords.length ? keywords : TODO_KEYWORDS_DEFAULT;
  const todos = scanTodos(files, {
    startStrings: effectiveKeywords,
    allowedTypes: effectiveKeywords,
    asmHashComment: cfg.get<boolean>('editor.asmHashComment', false),
  });

  if (todos.length === 0) {
    vscode.window.showInformationMessage(i18n.t('No TODO/FIXME/NOTE markers in the project'));
    return;
  }

  outputChannel.clear();
  outputChannel.info(logT('=== TODO List ({0} item(s)) ===', todos.length));
  for (const t of todos) {
    const loc = `${path.basename(t.filename)}:${t.line}`;
    const user = t.user ? ` [${t.user}]` : '';
    outputChannel.info(`${t.type}${user} ${loc}: ${t.text}`);
  }
  outputChannel.show(true);
}

/**
 * R10：书签存储与装饰（对齐 CB Edit → Bookmarks）——
 * workspaceState 持久化；概览尺标装饰；行漂移时按保存的文本在 ±50 行内回找。
 */
let bmStore: vscode.Memento | undefined;
let bookmarks: Bookmark[] = [];
const bookmarkDecoration = vscode.window.createTextEditorDecorationType({
  overviewRulerColor: new vscode.ThemeColor('editorGutter.addedBackground'),
  overviewRulerLane: vscode.OverviewRulerLane.Right,
});
/** 已实际设置过书签装饰的文档（WeakSet）——无书签文件在文本变更热路径上零开销早退（P1） */
const bookmarkDecoratedDocs = new WeakSet<vscode.TextDocument>();

async function persistBookmarks(): Promise<void> {
  if (bmStore) await bmStore.update('codeblocks.bookmarks', bookmarks);
}

/**
 * 用当前编辑器的书签刷新概览尺装饰。
 * 性能约定（P1 热路径）：每次文本变更（含按键）都会走本函数——
 * 1) 该文件无书签时直接早退（仅当此前设置过装饰才清理一次，跳过 setDecorations 调用）；
 * 2) 行漂移定位按需读取书签行 ±50 行窗口（locateBookmarkLineInDocument），不再整文档 getText()+split。
 */
function refreshBookmarkDecorations(editor?: vscode.TextEditor): void {
  const ed = editor ?? vscode.window.activeTextEditor;
  if (!ed) return;
  const file = ed.document.uri.fsPath;
  const mine = bookmarks.filter((b) => b.file.toLowerCase() === file.toLowerCase());
  if (!mine.length) {
    if (bookmarkDecoratedDocs.has(ed.document)) {
      ed.setDecorations(bookmarkDecoration, []);
      bookmarkDecoratedDocs.delete(ed.document);
    }
    return;
  }
  const ranges = mine.map((b) => {
    const ln = locateBookmarkLineInDocument(b, ed.document) - 1;
    return new vscode.Range(Math.max(0, ln), 0, Math.max(0, ln), 0);
  });
  ed.setDecorations(bookmarkDecoration, ranges);
  bookmarkDecoratedDocs.add(ed.document);
}

/** 切换当前行书签（已存在则移除） */
async function bookmarkToggle(): Promise<void> {
  const ed = vscode.window.activeTextEditor;
  if (!ed) return;
  const pos = ed.selection.active;
  const text = ed.document.lineAt(pos.line).text;
  const r = toggleBookmark(bookmarks, ed.document.uri.fsPath, pos.line + 1, text);
  bookmarks = r.list;
  await persistBookmarks();
  refreshBookmarkDecorations(ed);
  outputChannel.info(logT('[Code::Blocks] {0} bookmark: {1}:{2}', r.added ? logT('Added') : logT('Removed'), path.basename(ed.document.uri.fsPath), pos.line + 1));
}

/** 跳到上/下一个书签（跨文件按文件→行排序；回绕） */
async function bookmarkGoto(dir: 1 | -1): Promise<void> {
  const ed = vscode.window.activeTextEditor;
  const file = ed?.document.uri.fsPath ?? '';
  const line = ed ? ed.selection.active.line + 1 : 1;
  const bm = dir > 0 ? nextBookmark(bookmarks, file, line) : prevBookmark(bookmarks, file, line);
  if (!bm) {
    vscode.window.showInformationMessage(i18n.t('No bookmarks'));
    return;
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(bm.file));
  const editor = await vscode.window.showTextDocument(doc);
  const ln = Math.max(0, locateBookmarkLineInDocument(bm, doc) - 1);
  const pos = new vscode.Position(ln, 0);
  editor.selection = new vscode.Selection(pos, pos);
  editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
  refreshBookmarkDecorations(editor);
}

/** R11：打开光标处 #include 指向的文件（当前文件目录 → 目标 include 搜索目录） */
async function openIncludeFileCmd(): Promise<void> {
  const ed = vscode.window.activeTextEditor;
  if (!ed) {
    vscode.window.showInformationMessage(i18n.t('Open a file first'));
    return;
  }
  const directive = parseIncludeDirective(ed.document.lineAt(ed.selection.active.line).text);
  if (!directive) {
    vscode.window.showWarningMessage(i18n.t('The current line is not an #include directive'));
    return;
  }
  const fromDir = path.dirname(ed.document.uri.fsPath);
  const dirs: string[] = [];
  const projectFiles: { relativeFilename: string; absolutePath?: string }[] = [];
  const project = activeProject;
  if (project) {
    const target = project.buildTargets.find((t) => t.title === getSelectedTarget(project)) ?? project.buildTargets[0];
    const compiler = getCompiler(target?.compilerId || project.compilerId);
    const vars = {
      ...envVarMap(project.envVars, target?.envVars),
      ...cbBuiltinVars(project.basePath, target?.outputFilename ?? '', target?.title ?? '', target?.objectOutput ?? '', project.title, project.filename, compiler.masterPath),
    };
    if (target) {
      const gen = new CommandGenerator(project, compiler);
      for (const d of gen.orderedIncludeDirs(target)) {
        if (!d) continue;
        if (d === '.') { dirs.push(project.basePath); continue; }
        const expanded = replaceCbMacros(d, { vars, customVars: project.customVariables ?? {}, basePath: project.basePath });
        if (!expanded) continue;
        dirs.push(path.isAbsolute(expanded) ? expanded : path.join(project.basePath, expanded));
      }
    }
    // CB 的 Open include file 会追加工件自身路径；尖括号形式再并入编译器系统头目录
    projectFiles.push(...project.files.map((f) => ({ relativeFilename: f.relativeFilename, absolutePath: f.absolutePath })));
    if (!directive.quoted) {
      const cPath = resolveCompilerProgram(compiler.programs.C, compiler.masterPath);
      const cppPath = resolveCompilerProgram(compiler.programs.CPP, compiler.masterPath);
      for (const d of queryCompilerSystemIncludes(cPath, cppPath)) dirs.push(d);
    }
  }
  let hit = resolveIncludePath(directive, fromDir, dirs, fs.existsSync);
  if (!hit) hit = findProjectIncludeFile(projectFiles, project?.basePath ?? fromDir, directive.name);
  if (!hit) {
    vscode.window.showWarningMessage(i18n.t('Include file not found: {0} (searched {1} directories)', directive.name, (directive.quoted ? 1 : 0) + dirs.length));
    return;
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(hit));
  await vscode.window.showTextDocument(doc);
}

/** R12：在当前行下方插入 TODO 注释（对齐 CB todo 插件 Add Todo item；类型来自 codeblocks.todo.keywords） */
async function addTodoItemCmd(): Promise<void> {
  const ed = vscode.window.activeTextEditor;
  if (!ed) return;
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  const keywords = (cfg.get<string[]>('todo.keywords', TODO_KEYWORDS_DEFAULT) ?? []).map((k) => String(k).trim()).filter(Boolean);
  const list = keywords.length ? keywords : TODO_KEYWORDS_DEFAULT;
  const type = await vscode.window.showQuickPick(list, { placeHolder: i18n.t('TODO type (configurable via codeblocks.todo.keywords)') });
  if (!type) return;
  const userInput = await vscode.window.showInputBox({ prompt: i18n.t('User name (optional)'), value: process.env.USERNAME ?? process.env.USER ?? '' });
  if (userInput === undefined) return;
  const text = await vscode.window.showInputBox({ prompt: i18n.t('TODO text') });
  if (text === undefined) return;
  const pos = ed.selection.active;
  const line = ed.document.lineAt(pos.line);
  const indent = (/^\s*/.exec(line.text) ?? [''])[0];
  const comment = `// ${type}${userInput.trim() ? `(${userInput.trim()})` : ''}: ${text.trim()}`;
  await ed.edit((eb) => {
    eb.insert(new vscode.Position(pos.line, line.text.length), '\n' + indent + comment);
  });
  const newPos = new vscode.Position(pos.line + 1, indent.length + comment.length);
  ed.selection = new vscode.Selection(newPos, newPos);
  outputChannel.info(logT('[Code::Blocks] TODO inserted: {0}:{1}', path.basename(ed.document.uri.fsPath), pos.line + 2));
}

/** 更新底部状态栏的构建目标显示 */
function updateTargetStatusBar(): void {
  if (!targetStatusBar) return;
  if (activeProject) {
    const t = getSelectedTarget(activeProject);
    targetStatusBar.text = t ? `$(symbol-method) Target: ${t}` : '$(symbol-method) Target: —';
    targetStatusBar.show();
  } else {
    targetStatusBar.hide();
  }
}

/** 获取当前编译器友好显示名（优先用户自定义编译器名，回退 ID） */
function currentCompilerName(): string {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  const id = cfg.get<string>('compilerId', 'gcc');
  const masterPath = cfg.get<string>('masterPath', '');

  // 优先：按 ID 查找（default.conf 的 user_sets，连字符/下划线变体互相映射）
  let userCfg = codeBlocksConfig?.find(id);
  // 探测到的 RISC-V 统一 id="riscv" 找不到时，按 masterPath 区分同系列不同版本
  if (!userCfg && masterPath) {
    userCfg = codeBlocksConfig?.findByMasterPath(masterPath);
  }

  if (userCfg) {
    // 用户自定义编译器：优先 NAME；若 NAME 缺少「-Vx」版本后缀，
    // 从 masterPath 末尾目录名（如工具链的版本子目录）提取，以区分同系列不同版本
    const name = userCfg.name || userCfg.id;
    const refPath = userCfg.masterPath || masterPath;
    if (refPath && !/-v\d/i.test(name)) {
      const ver = path.basename(refPath).trim();
      const m = ver.match(/-v(\d+)/i);
      if (m) {
        return `${name}-V${m[1]}`;
      }
    }
    return name;
  }

  // 兜底：从 masterPath 末段提取版本名（版本目录常含 rv32/riscv 或 -vN 形态）
  if (masterPath) {
    const ver = path.basename(masterPath).trim();
    if (/rv32|riscv/i.test(ver) || /v\d/i.test(ver)) {
      return ver;
    }
  }
  return id;
}

/** 更新底部状态栏的编译器显示 */
function updateCompilerStatusBar(): void {
  if (!compilerStatusBar) return;
  if (openProjects.length > 0) {
    compilerStatusBar.text = `$(tools) Compiler: ${currentCompilerName()}`;
    compilerStatusBar.show();
  } else {
    compilerStatusBar.hide();
  }
}

/** Build 项悬停就地菜单（空闲态：四项构建命令链接） */
function buildStatusHoverTooltip(): vscode.MarkdownString {
  const md = new vscode.MarkdownString(undefined, true);
  md.isTrusted = true;
  const l = (icon: string, label: string, command: string): string => `[${icon} ${i18n.t(label)}](command:${command})`;
  md.value = [
    i18n.t('**Build menu**'),
    [l('$(package)', 'Build', 'codeblocks.build'), l('$(sync)', 'Rebuild', 'codeblocks.rebuild')].join('　'),
    [l('$(multiple-windows)', 'Build Workspace', 'codeblocks.buildWorkspace'), l('$(multiple-windows)', 'Rebuild Workspace', 'codeblocks.rebuildWorkspace')].join('　'),
    i18n.t('Click to open the build menu (while building, click = stop the build)'),
  ].join('\n\n');
  return md;
}

/** Build 项悬停菜单（构建中：停止构建链接 + 实时秒数） */
function buildStopHoverTooltip(seconds: number): vscode.MarkdownString {
  const md = new vscode.MarkdownString(undefined, true);
  md.isTrusted = true;
  md.value = i18n.t('**Building ({0}s)**\n\n[$(debug-stop) Stop Build](command:codeblocks.build.stop)', seconds);
  return md;
}

/** Project 标题栏可配置按钮清单（与 package.json view/title 的 codeblocks.tb.* 上下文键对应） */
const PROJECT_TOOLBAR_ITEMS = [
  'newProject', 'openProject', 'build', 'rebuild', 'clean', 'run', 'debug',
  'buildWorkspace', 'rebuildWorkspace', 'cleanWorkspace',
  'compilerOptions', 'projectProperties', 'codeStats',
];
/** 默认常驻按钮（与设置默认值一致） */
const PROJECT_TOOLBAR_DEFAULT = ['buildWorkspace', 'rebuildWorkspace', 'cleanWorkspace'];

/** 依据设置刷新 Project 标题栏按钮上下文键（选中=标题栏显示；未选中=⋯ 溢出菜单） */
function applyProjectToolbarContext(): void {
  const cfg = vscode.workspace.getConfiguration('codeblocks').get<string[]>('ui.projectToolbar', PROJECT_TOOLBAR_DEFAULT) ?? PROJECT_TOOLBAR_DEFAULT;
  const enabled = new Set(cfg.map((s) => String(s).replace(/^codeblocks\./, '')));
  for (const name of PROJECT_TOOLBAR_ITEMS) {
    void vscode.commands.executeCommand('setContext', `codeblocks.tb.${name}`, enabled.has(name));
  }
}

/** 统一刷新底部状态栏所有按钮的可见性与文本（无工程时仅显示 Code::Blocks 入口） */
function refreshStatusBars(): void {
  updateTargetStatusBar();
  updateCompilerStatusBar();
  if (buildStatusBar) {
    if (openProjects.length > 0) buildStatusBar.show();
    else buildStatusBar.hide();
  }
  updateCbpStatusBar();
}

/** 返回当前活动工程选中的构建目标标题；未选中时默认第一个（构建/运行/调试的兜底入口） */
async function selectTarget(): Promise<string | undefined> {
  const project = requireProject();
  if (!project) return undefined;
  // 目标列表排除不支持当前平台的目标（对齐 UpdateProjectTargets）
  const titles = [
    ...project.buildTargets.filter((t) => supportsCurrentPlatform(t.platforms)).map((t) => t.title),
    ...project.virtualTargets.map((v) => v.title),
  ];
  if (titles.length === 0) {
    vscode.window.showWarningMessage(i18n.t('The project has no build targets'));
    return undefined;
  }
  // 该工程已记忆且目标仍存在则直接返回，不弹窗
  const remembered = getSelectedTarget(project);
  if (remembered && titles.includes(remembered)) {
    return remembered;
  }
  // 未记忆：默认选中第一个目标，不弹窗
  setSelectedTarget(project, titles[0]);
  updateTargetStatusBar();
  return titles[0];
}

/** 强制弹出选择框切换指定工程的构建目标 */
async function promptSelectTargetForProject(project: Project): Promise<void> {
  const titles = [
    ...project.buildTargets.filter((t) => supportsCurrentPlatform(t.platforms)).map((t) => t.title),
    ...project.virtualTargets.map((v) => v.title),
  ];
  if (titles.length === 0) {
    vscode.window.showWarningMessage(i18n.t('The project has no build targets'));
    return;
  }
  const current = getSelectedTarget(project);
  const picked = await vscode.window.showQuickPick(
    titles.map((t) => ({ label: t, description: t === current ? i18n.t('Current') : undefined })),
    { placeHolder: i18n.t('Select the build target: {0}', project.title) },
  );
  if (picked) {
    setSelectedTarget(project, picked.label);
    updateTargetStatusBar();
    vscode.window.showInformationMessage(i18n.t('Build target switched to: {0}', picked.label));
  }
}

/** 强制弹出选择框切换构建目标（点击状态栏项 / 菜单「选择目标」时调用） */
async function promptSelectTarget(): Promise<void> {
  const project = requireProject();
  if (!project) return;
  await promptSelectTargetForProject(project);
}

/** 按 .workspace 依赖拓扑排序构建顺序（依赖先；无依赖保持原顺序；环则跳过避免死循环） */
function topologicalBuildOrder(projects: Project[]): Project[] {
  if (!Object.keys(workspaceDeps).length) return [...projects];
  const byName = new Map(projects.map((p) => [p.filename, p]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const result: Project[] = [];
  const visit = (p: Project): void => {
    const key = p.filename;
    if (visited.has(key) || visiting.has(key)) return;
    visiting.add(key);
    for (const depAbs of workspaceDeps[key] ?? []) {
      const dep = byName.get(depAbs);
      if (dep) visit(dep);
    }
    visiting.delete(key);
    visited.add(key);
    result.push(p);
  };
  for (const p of projects) visit(p);
  return result;
}

/** Rebuild 确认对话框 —— 对齐 Code::Blocks 的 "Rebuild project?" 确认（删除对象文件 + 全量编译） */
async function confirmRebuild(): Promise<boolean> {
  const choice = await vscode.window.showWarningMessage(
    i18n.t('Rebuild will delete all object files and recompile everything from scratch. Continue?'),
    { modal: true },
    i18n.t('Rebuild'),
  );
  return choice === i18n.t('Rebuild');
}

/**
 * 构建前停止调试会话 —— 对齐 StopRunningDebugger（compilergcc.cpp:879-905）：
 * 调试器运行中 → 模态询问；确认则停止并继续，否则记录 Aborting (re-)build. 并中止构建。
 */
async function stopDebuggerIfRunning(interactive = true): Promise<boolean> {
  const session = vscode.debug.activeDebugSession;
  if (!session) return true;
  if (!interactive) {
    // agent 调用：无需确认，直接停止（否则模态框会卡住工具调用）
    outputChannel.info('[Code::Blocks] Stopping debugger (agent build)...');
    await vscode.debug.stopDebugging(session);
    return true;
  }
  const choice = await vscode.window.showWarningMessage(
    i18n.t('The debugger must be stopped to do a (re-)build.\nDo you want to stop the debugger now?'),
    { modal: true },
    i18n.t('Stop Debugging and Build'),
  );
  if (choice !== i18n.t('Stop Debugging and Build')) {
    outputChannel.info(logT('[Code::Blocks] Aborting (re-)build.'));
    return false;
  }
  outputChannel.info(logT('[Code::Blocks] Stopping debugger...'));
  await vscode.debug.stopDebugging(session);
  return true;
}

/** 失败静默模式（codeblocks.ui.quietFailure：构建失败不弹 toast；实时读取，与 logLang 的 quietSuccess 对称） */
function quietFailure(): boolean {
  return vscode.workspace.getConfiguration('codeblocks').get<boolean>('ui.quietFailure', false) === true;
}

/** 首个错误自动跳转开关（codeblocks.ui.buildLogFocusFirstError，默认 true 对齐 CB auto_focus_build_errors） */
function focusFirstErrorOnBuildEnd(): boolean {
  return vscode.workspace.getConfiguration('codeblocks').get<boolean>('ui.buildLogFocusFirstError', true) === true;
}

/**
 * 构建结果汇报：
 * - 默认（增强模式）：中文 + Emoji 通知
 * - codeblocks.log.english：英文文案
 * - codeblocks.build.plainCbLog：CB 风格 `=== Build finished: N error(s), N warning(s) (x minute(s), y second(s)) ===`，无 Emoji 通知
 * - codeblocks.ui.quietFailure（第六轮 F1b）：失败不弹 toast（成功侧对应 quietSuccess）
 */
function reportBuildResult(success: boolean, cancelled: boolean, buildStartMs: number, errorCount: number, warningCount: number): void {
  if (cancelled) {
    const en = 'Build cancelled (user interrupted)';
    outputChannel.warn(buildLogPrefs().plain ? en : msg(logT('[Code::Blocks] ⚠️ Build cancelled (interrupted by the user)'), en));
    vscode.window.showWarningMessage(buildLogPrefs().plain ? en : msg(i18n.t('⚠️ Build cancelled'), en));
    return;
  }
  if (buildLogPrefs().plain) {
    const secs = Math.round((Date.now() - buildStartMs) / 1000);
    const line = `=== Build ${success ? 'finished' : 'failed'}: ${errorCount} error(s), ${warningCount} warning(s) (${Math.floor(secs / 60)} minute(s), ${secs % 60} second(s)) ===`;
    if (success) outputChannel.info(line);
    else outputChannel.error(line);
    return;
  }
  if (success) {
    outputChannel.info(logT('[Code::Blocks] Build finished'));
    // quietSuccess 模式：不弹 toast，仅日志 + 状态栏徽标
    if (!quietSuccess()) {
      vscode.window.showInformationMessage(msg(i18n.t('✅ Build succeeded · {0} error(s) · {1} warning(s)', errorCount, warningCount), `Build finished: ${errorCount} error(s), ${warningCount} warning(s)`));
    }
  } else {
    outputChannel.error(logT('[Code::Blocks] Build failed'));
    // 第六轮 F1b：quietFailure 时不弹错误 toast（仅日志 + Build Log/状态栏徽标）
    if (!quietFailure()) {
      vscode.window.showErrorMessage(msg(i18n.t('❌ Build failed · {0} error(s) · {1} warning(s)', errorCount, warningCount), `Build failed: ${errorCount} error(s), ${warningCount} warning(s)`));
    }
  }
}

/**
 * 构建互斥：必须在任何 `await` 之前**同步**置位（D-15）。
 * 原实现在多个 `await`（停调试器 / Rebuild 确认 / 保存）之后才置位 `buildInProgress`，
 * 同一 tick 内连续两次构建命令会双双通过检查 ⇒ 并发双跑（写同一 obj/exe，且 currentBuildCancel 被后者覆盖）。
 */
function claimBuildMutex(): boolean {
  if (buildInProgress || buildPreflightInProgress) {
    vscode.window.showWarningMessage(i18n.t('A build is already running — wait for it to finish or stop it first'));
    return false;
  }
  buildInProgress = true;
  return true;
}

/** 构建前是否已有构建或构建前交互占用（入口预检用） */
function buildBusy(): boolean {
  return buildInProgress || buildPreflightInProgress;
}

/**
 * 构建前交互：停调试器 + Rebuild 确认。
 *
 * 必须在 `claimBuildMutex()` **之前**执行：确认框/停调试器对话框期间若已置 `buildInProgress`，
 * 状态栏会显示“Building…”，而 `currentBuildCancel` 尚未创建，Stop 只能提示“没有进行中的构建”。
 * 单独用 `buildPreflightInProgress` 占位，既能阻止并发入口，又不会污染构建状态栏。
 */
async function runBuildPreflight(rebuild: boolean, interactive: boolean): Promise<boolean> {
  if (buildPreflightInProgress) {
    vscode.window.showWarningMessage(i18n.t('A build is already running — wait for it to finish or stop it first'));
    return false;
  }
  buildPreflightInProgress = true;
  try {
    if (!(await stopDebuggerIfRunning(interactive))) return false;
    if (rebuild && interactive && !(await confirmRebuild())) return false;
    return true;
  } finally {
    buildPreflightInProgress = false;
  }
}

/**
 * Problems 面板诊断发布器（构建作用域生命期：起于构建开始，止于构建结束含取消/异常）。
 *
 * 为什么需要它：原实现「每条诊断一次 `diagnosticCollection.set`」——`set` 会把整个数组
 * 拷贝并跨进程提交给渲染进程，N 条诊断 = O(N²) 拷贝 + N 次 IPC。
 * 实测（4000 条 / 20 文件）：set 调用 4000 次、累计提交 40.2 万个元素；按文件归集后 20 次、4000 个元素。
 */
let buildDiagnosticPublisher: DiagnosticPublisher<vscode.Uri, vscode.Diagnostic> | undefined;

/** 诊断文件存在性缓存（每次构建清空；避免大量警告重复 stat 同一路径） */
let diagFileExistsCache = new Map<string, boolean>();

/**
 * 诊断位置是否真的可跳转：不是工具伪文件/构建产物（`ld.exe`、`.o`、残留 `:(section)`），
 * 且是磁盘上的普通文件。不可导航的诊断只保留消息，避免树里出现「点了没反应」的节点。
 */
function isNavigableDiagnosticTarget(file: string | undefined): file is string {
  if (!file || !isNavigableDiagnosticFile(file)) return false;
  const cached = diagFileExistsCache.get(file);
  if (cached !== undefined) return cached;
  let ok = false;
  try {
    ok = fs.statSync(file).isFile();
  } catch {
    ok = false;
  }
  diagFileExistsCache.set(file, ok);
  return ok;
}

/** 构建开始：创建发布器（节流 200ms） */
function beginBuildDiagnostics(): void {
  endBuildDiagnostics();
  diagFileExistsCache = new Map();
  buildDiagnosticPublisher = new DiagnosticPublisher<vscode.Uri, vscode.Diagnostic>(
    diagnosticCollection,
    (uri) => uri.toString(),
  );
}

/** 构建结束（成功/失败/取消/异常）：最终发布一次并释放定时器 */
function endBuildDiagnostics(): void {
  buildDiagnosticPublisher?.finish();
  buildDiagnosticPublisher = undefined;
}

/** 归集一条构建诊断（由发布器节流发布；无发布器时回退为立即发布，保证行为不丢） */
function publishBuildDiagnostic(uri: vscode.Uri, diag: vscode.Diagnostic): void {
  if (!buildDiagnosticPublisher) {
    const diags = diagnosticCollection.get(uri) ?? [];
    diagnosticCollection.set(uri, [...diags, diag]);
    return;
  }
  buildDiagnosticPublisher.add(uri, diag);
}

/** 主 Build —— 对齐 CB OnBuild：仅活动项目；多工程且无活动项目时询问（AskForActiveProject:1080） */
async function build(rebuild: boolean): Promise<boolean> {
  // 构建互斥：进行中/构建前交互中时忽略新的构建命令（防止双开构建进程打架）
  if (buildBusy()) {
    vscode.window.showWarningMessage(i18n.t('A build is already running — wait for it to finish or stop it first'));
    return false;
  }
  if (openProjects.length === 0) {
    vscode.window.showWarningMessage(i18n.t('Open a Code::Blocks project (.cbp) first'));
    return false;
  }

  // 构建前先把产物目录排除出监视/搜索：否则构建中写出的几十个目标文件
  // 会让 VS Code 反复全工作区枚举（实测 rg 峰值 281），磁盘/CPU 被监视器抢光
  await autoExcludeBuildOutputs();

  let project = activeProject && openProjects.includes(activeProject)
    ? activeProject
    : openProjects.length === 1 ? openProjects[0] : undefined;
  if (!project) {
    // 对齐 AskForActiveProject：多工程且无活动项目 → 询问选择
    const title = await vscode.window.showQuickPick(openProjects.map((p) => p.title), {
      placeHolder: i18n.t('Select the project to build (set as the active project)'),
    });
    project = openProjects.find((p) => p.title === title);
    if (!project) return false;
    setActiveProject(project, { persist: true });
  }
  return await buildSingleProject(project.filename, rebuild);
}

/** Build Workspace —— 对齐 CB OnBuildWorkspace：全部工程选中目标，依赖拓扑排序 */
async function buildWorkspace(rebuild: boolean, clearLog = true): Promise<boolean> {
  // 构建互斥：进行中/构建前交互中时忽略新的构建命令；真正的互斥占位仍在 preflight 之后
  if (buildBusy()) {
    vscode.window.showWarningMessage(i18n.t('A build is already running — wait for it to finish or stop it first'));
    return false;
  }
  if (openProjects.length === 0) {
    vscode.window.showWarningMessage(i18n.t('Open a Code::Blocks project (.cbp) first'));
    return false;
  }
  if (!(await runBuildPreflight(rebuild, true))) return false;
  if (!claimBuildMutex()) return false;
  try {
    return await buildWorkspaceLocked(rebuild, clearLog);
  } finally {
    buildInProgress = false;
    currentBuildCancel = undefined;
    // 构建期间被推迟的 clangd 重启（活动工程切换触发 DB 重建）在构建结束后补执行
    flushPendingClangdRestart();
  }
}

/** Build Workspace 主体（互斥与构建前交互已由 buildWorkspace 处理） */
async function buildWorkspaceLocked(rebuild: boolean, clearLog: boolean): Promise<boolean> {
  if (openProjects.length === 0) {
    vscode.window.showWarningMessage(i18n.t('Open a Code::Blocks project (.cbp) first'));
    return false;
  }

  // 构建前自动保存工作区未保存文件
  await saveAllBeforeBuild();

  // 与主 Build 一致：先排除产物目录，避免构建写文件触发全工作区枚举
  await autoExcludeBuildOutputs();

  if (clearLog) {
    diagnosticCollection.clear();
    outputChannel.clear();
  }
  outputChannel.show(true);
  outputChannel.info(logT('[Code::Blocks] Starting build{0}... ({1} project(s))', rebuild ? logT(' (rebuild)') : '', openProjects.length));

  // Problems 诊断发布器：整个工作区构建（多项目、含取消/异常）期间归集 + 节流发布
  beginBuildDiagnostics();

  const buildStartMs = Date.now();
  currentBuildProjects.length = 0;
  currentBuildExtraProjects.length = 0;
  buildDiagnosticsBudget.errorCount = 0;
  buildDiagnosticsBudget.truncated = false;

  const total = openProjects.length;
  let done = 0;
  let allOk = true;
  let cancelled = false;
  try {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: i18n.t('Code::Blocks {0} in progress...', rebuild ? i18n.t('Rebuild') : i18n.t('Build')), cancellable: true },
      async (progress, token) => {
        // 取消源：通知 ❌ 按钮与「停止构建」命令共用；取消后引擎强杀所有活动子进程
        const cancelSource = new BuildCancelSource();
        currentBuildCancel = cancelSource;
        token.onCancellationRequested(() => cancelSource.cancel());
        try {
          // 工作区构建：每个工程构建它自己的活动目标（对齐 CodeBlocks Build Workspace 语义）
          // 依赖排序：依赖工程先构建（.workspace 的 <Depends>，DFS 拓扑排序）
          for (const project of topologicalBuildOrder(openProjects)) {
            // 项目级平台过滤（对齐 compilergcc.cpp:2724：项目不支持当前平台 → 整个跳过）
            if (!supportsCurrentPlatform(project.platforms)) {
              outputChannel.warn(logT('[Code::Blocks] Project "{0}" does not support the current platform, skipped', project.title));
              done++;
              progress.report({ increment: 100 / total });
              continue;
            }
            // 默认目标跳过不支持平台的目标（对齐 GetFirstValidBuildTargetName）
            const targetTitle = getSelectedTarget(project) ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title;
            if (!targetTitle) {
              outputChannel.warn(logT('[Code::Blocks] Project "{0}" has no build targets, skipped', project.title));
              done++;
              progress.report({ increment: 100 / total });
              continue;
            }
            progress.report({ message: `${done + 1}/${total} ${project.title}` });
            const ok = await buildOneProject(project, targetTitle, rebuild, cancelSource);
            done++;
            progress.report({ increment: 100 / total });
            if (cancelSource.isCancelled()) {
              cancelled = true;
              allOk = false;
              break;
            }
            if (!ok) {
              allOk = false;
              break;
            }
          }
        } finally {
          currentBuildCancel = undefined;
        }
      },
    );
  } catch (e) {
    // 用户取消时 withProgress 会以 CancellationError 拒绝（任务已由各检查点快速收尾）
    if (e instanceof vscode.CancellationError) {
      cancelled = true;
      allOk = false;
    } else {
      throw e;
    }
  } finally {
    // 构建结束（成功/失败/取消/异常）：Problems 诊断最终发布一次并释放节流定时器
    endBuildDiagnostics();
  }

  const { errorCount, warningCount } = buildResultStats();
  reportBuildResult(allOk && !cancelled, cancelled, buildStartMs, errorCount, warningCount);
  // 输出顺序调整：汇总块在「构建成功/失败」行之后输出（构建输出的最末尾）
  printBuildSummaryBlocks();
  await finishBuildSummary(allOk && !cancelled, buildStartMs);
  saveHtmlBuildLog(buildStartMs, 'workspace');

  return allOk && !cancelled;
}

/** `buildSingleProject` 的调用方选项（UI 命令不传 = 全部默认） */
interface BuildSingleProjectOptions {
  /** false = agent 调用：跳过模态确认 */
  interactive?: boolean;
  /** 调用方自建取消源（agent 超时用；必须在任何 await 之前就存在，否则超时可能空转） */
  cancelSource?: BuildCancelSource;
  /** 覆盖构建目标（agent 显式 target：构建它，而不是「当前选中」目标） */
  targetOverride?: string;
  /** 本次构建产出的项目摘要（含 makefile / 早退分支；agent 用它合成返回摘要） */
  onSummary?: (summary: BuildLogProject) => void;
}

/** 构建单个项目（右键菜单的 Build/Rebuild 与主 Build 命令使用，对齐 CB 单活动项目 Build） */
async function buildSingleProject(filename: string, rebuild: boolean, opts: BuildSingleProjectOptions = {}): Promise<boolean> {
  const interactive = opts.interactive !== false;
  if (buildBusy()) {
    vscode.window.showWarningMessage(i18n.t('A build is already running — wait for it to finish or stop it first'));
    return false;
  }
  // 先校验工程存在：避免为无效节点先弹停调试器/Rebuild 确认
  if (!openProjects.some((p) => p.filename === filename)) {
    vscode.window.showWarningMessage(i18n.t('Project not found'));
    return false;
  }
  if (!(await runBuildPreflight(rebuild, interactive))) return false;
  // 预检通过后再抢占真正的构建互斥；两步之间若被其它构建插入，claim 会拒绝
  if (!claimBuildMutex()) return false;
  try {
    return await buildSingleProjectLocked(filename, rebuild, opts);
  } finally {
    buildInProgress = false;
    currentBuildCancel = undefined;
    flushPendingClangdRestart();
  }
}

/** 构建单个项目主体（互斥与构建前交互已由 buildSingleProject 处理） */
async function buildSingleProjectLocked(filename: string, rebuild: boolean, opts: BuildSingleProjectOptions = {}): Promise<boolean> {
  const interactive = opts.interactive !== false;
  // 超时可能在构建真正开始前就触发（前序步骤都要 await）：每个检查点都提前收尾
  if (opts.cancelSource?.isCancelled()) return false;

  const project = openProjects.find((p) => p.filename === filename);
  if (!project) {
    vscode.window.showWarningMessage(i18n.t('Project not found'));
    return false;
  }
  // 单工程编译时，活动工程也切换为该工程（状态栏 / 后续构建 / clangd 随之更新）；
  // agent 构建不持久化活动工程（不因一次工具调用改写用户的工作区状态）
  setActiveProject(project, { persist: interactive });
  await saveAllBeforeBuild();
  if (opts.cancelSource?.isCancelled()) return false;
  // 右键「Build/Rebuild」不经过主 Build 命令：这里同样要先排除产物目录，
  // 否则单工程构建写出的 .o/.objs 仍会触发 VS Code 的全工作区枚举（rg 风暴）。
  // agent 调用（interactive=false）必须静默：该函数在新增排除项后会 await 一条通知，
  // 无人点击时永远不 resolve ⇒ 工具调用与 timeoutMs 都会失效。
  await autoExcludeBuildOutputs({ notify: interactive });
  if (opts.cancelSource?.isCancelled()) return false;

  // 项目级平台过滤（对齐 compilergcc.cpp:2724）
  if (!supportsCurrentPlatform(project.platforms)) {
    outputChannel.warn(logT('[Code::Blocks] Project "{0}" does not support the current platform, skipped', project.title));
    vscode.window.showWarningMessage(i18n.t('Project "{0}" does not support the current platform', project.title));
    return false;
  }

  const targetTitle = opts.targetOverride
    ?? getSelectedTarget(project)
    ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title;
  if (!targetTitle) {
    vscode.window.showWarningMessage(i18n.t('The project has no build targets'));
    return false;
  }

  diagnosticCollection.clear();
  outputChannel.clear();
  outputChannel.show(true);
  outputChannel.info(logT('[Code::Blocks] Starting build{0}... (single project)', rebuild ? logT(' (rebuild)') : ''));

  // Problems 诊断发布器：整个构建（含取消/异常）期间归集 + 节流发布，结束统一收尾
  beginBuildDiagnostics();

  const buildStartMs = Date.now();
  currentBuildProjects.length = 0;
  currentBuildExtraProjects.length = 0;
  buildDiagnosticsBudget.errorCount = 0;
  buildDiagnosticsBudget.truncated = false;

  let ok = false;
  let cancelled = false;
  try {
    ok = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: i18n.t('Code::Blocks {0} in progress...', rebuild ? i18n.t('Rebuild') : i18n.t('Build')), cancellable: true },
      async (progress, token) => {
        const cancelSource = opts.cancelSource ?? new BuildCancelSource();
        currentBuildCancel = cancelSource;
        token.onCancellationRequested(() => cancelSource.cancel());
        try {
          progress.report({ message: project.title });
          return await buildOneProject(project, targetTitle, rebuild, cancelSource, opts.onSummary);
        } finally {
          // D-16：「停止构建」命令走 cancelSource.cancel()，不会抛 CancellationError ⇒ 必须从取消源判定，
          // 否则 cancelled 恒为 false，取消会被上报成「❌ 构建失败 · 0 错误 · 0 警告」（与通道里的「构建已取消」矛盾）
          if (cancelSource.isCancelled()) cancelled = true;
          currentBuildCancel = undefined;
        }
      },
    );
  } catch (e) {
    if (e instanceof vscode.CancellationError) {
      cancelled = true;
      ok = false;
    } else {
      throw e;
    }
  } finally {
    // 构建结束（成功/失败/取消/异常）：Problems 诊断最终发布一次并释放节流定时器
    endBuildDiagnostics();
  }

  const { errorCount, warningCount } = buildResultStats();
  reportBuildResult(ok && !cancelled, cancelled, buildStartMs, errorCount, warningCount);
  // 输出顺序调整：汇总块在「构建成功/失败」行之后输出（构建输出的最末尾）
  printBuildSummaryBlocks();
  await finishBuildSummary(ok && !cancelled, buildStartMs);
  saveHtmlBuildLog(buildStartMs, 'project', project);
  return ok && !cancelled;
}

/** 单文件编译（对齐 Code::Blocks Build file：CompileFile，只编译不链接） */
async function buildSingleFile(project: Project, file: ProjectFile): Promise<void> {
  // 构建互斥：置位必须先于任何 await（D-15）
  if (!claimBuildMutex()) return;
  try {
    await buildSingleFileLocked(project, file);
  } finally {
    buildInProgress = false;
    currentBuildCancel = undefined;
    flushPendingClangdRestart();
  }
}

/** 单文件编译主体（互斥已由 buildSingleFile 占有） */
async function buildSingleFileLocked(project: Project, file: ProjectFile): Promise<void> {
  if (project.filename !== activeProject?.filename) {
    setActiveProject(project, { persist: true });
  }
  await saveAllBeforeBuild();
  // 单文件编译同样会写对象/响应文件：先排除产物目录，避免触发监视器全量枚举
  await autoExcludeBuildOutputs();

  // 项目级平台过滤（对齐 compilergcc.cpp:2724）
  if (!supportsCurrentPlatform(project.platforms)) {
    outputChannel.warn(logT('[Code::Blocks] Project "{0}" does not support the current platform, skipped', project.title));
    return;
  }
  const targetTitle = getSelectedTarget(project) ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title;
  if (!targetTitle) {
    vscode.window.showWarningMessage(i18n.t('The project has no build targets'));
    return;
  }
  const target = project.buildTargets.find((t) => t.title === targetTitle);
  if (!target) return;

  // Makefile 项目：单文件编译走 <MakeCommands><CompileFile>（对齐 CB GetMakeCommandFor）
  if (project.makefileIsCustom) {
    const cmd = getMakeCommand(project, target, 'compileFile', (id) => getCompiler(id));
    if (!cmd) {
      vscode.window.showInformationMessage(
        i18n.t('This project uses a custom Makefile but has no CompileFile command; configure it in Build options or use Build'),
      );
      return;
    }
    outputChannel.clear();
    outputChannel.show(true);
    await runMakeBuild(project, cmd);
    return;
  }

  const compiler = getCompiler(target.compilerId || project.compilerId);

  // 输出清理核查 C：单文件编译开头清空输出（与整目标构建一致）
  outputChannel.clear();
  outputChannel.show(true);
  // Problems 诊断发布器：单文件编译期间归集 + 节流发布，结束统一收尾
  beginBuildDiagnostics();
  const engine = new BuildEngine(project, compiler, outputChannel, (id) => resolveTargetCompiler(id));
  const cancelSource = new BuildCancelSource();
  currentBuildCancel = cancelSource;
  let ok = false;
  let cancelled = false;
  try {
    ok = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: i18n.t('Code::Blocks compiling file {0}...', file.relativeFilename), cancellable: true },
      async (_progress, token) => {
        token.onCancellationRequested(() => cancelSource.cancel());
        return engine.compileFile(targetTitle, file.relativeFilename, {
          rebuild: false,
          cancel: cancelSource,
          onLine: (line, severity) => {
            if (severity === 'error') outputChannel.error(line);
            else if (severity === 'warning') outputChannel.warn(line);
            else outputChannel.info(line);
          },
          onDiagnostic: (diag, fileUri) => {
            // clangd 接管诊断时，Problems 面板由 clangd 产出（对齐整目标构建）
            if (clangdDiagnosticsEnabled) return;
            // 不可导航的伪文件（ld.exe / 带段名路径 / 构建产物）回退到工程根，避免 Problems 指向不存在的文件
            const target = fileUri && isNavigableDiagnosticTarget(fileUri.fsPath) ? fileUri : vscode.Uri.file(project.basePath);
            publishBuildDiagnostic(target, diag);
          },
        });
      },
    );
  } catch (e) {
    if (e instanceof vscode.CancellationError) {
      cancelled = true;
      ok = false;
    } else {
      throw e;
    }
  } finally {
    // D-16：取消走 cancelSource.cancel()，不抛 CancellationError ⇒ 必须从取消源判定（否则取消被报成失败）
    if (cancelSource.isCancelled()) cancelled = true;
    currentBuildCancel = undefined;
    // 单文件编译结束（成功/失败/取消/异常）：Problems 诊断最终发布一次并释放节流定时器
    endBuildDiagnostics();
  }

  if (cancelled) {
    outputChannel.warn(buildLogPrefs().plain ? 'Compile cancelled (user interrupted)' : logT('[Code::Blocks] ⚠️ Single-file compile cancelled (interrupted by the user)'));
  } else if (ok) {
    outputChannel.info(logT('[Code::Blocks] Compile finished: {0}', file.relativeFilename));
  } else {
    outputChannel.error(logT('[Code::Blocks] Compile failed: {0}', file.relativeFilename));
  }
}

/** 单文件清理（对齐 Code::Blocks Clean file：删除对象文件，needDependencies 时连带依赖文件） */
async function cleanSingleFile(project: Project, file: ProjectFile): Promise<void> {
  if (buildInProgress) {
    vscode.window.showWarningMessage(i18n.t('A build is already running — wait for it to finish or stop it first'));
    return;
  }
  const targetTitle = getSelectedTarget(project) ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title;
  if (!targetTitle) {
    vscode.window.showWarningMessage(i18n.t('The project has no build targets'));
    return;
  }
  const target = project.buildTargets.find((t) => t.title === targetTitle);
  if (!target) return;
  const compiler = getCompiler(target.compilerId || project.compilerId);
  // 输出清理核查 C：单文件清理开头清空输出（与整目标清理一致）
  outputChannel.clear();
  outputChannel.show(true);
  new BuildEngine(project, compiler, outputChannel, (id) => resolveTargetCompiler(id)).cleanFile(targetTitle, file.relativeFilename);
}

/**
 * 构建单个项目的一个目标（被 build / buildSingleProject 复用）；支持虚拟目标展开。
 * 内核已下沉到 `build/buildProject.ts`（UI / CLI / MCP 共用同一份实现），这里只做宿主侧接线：
 * 编译器解析、诊断发布（含可导航判定与 maxReportedErrors 截断计数）、自动版本号、输出通道与取消源。
 * 构建互斥（buildInProgress / currentBuildCancel）与诊断发布器生命期仍由调用方维护。
 */
async function buildOneProject(
  project: Project,
  targetTitle: string,
  rebuild: boolean,
  cancel?: BuildCancelHandle,
  onSummary?: (summary: BuildLogProject) => void,
): Promise<boolean> {
  const result = await buildProjectTarget(project, targetTitle, rebuild, {
    output: outputChannel,
    getCompiler: (id) => getCompiler(id),
    resolveCompiler: (id) => resolveTargetCompiler(id),
    budget: buildDiagnosticsBudget,
    maxErrors: vscode.workspace.getConfiguration('codeblocks').get<number>('maxReportedErrors', 50),
    // clangd 接管 Build Log 诊断时不收集（对齐 buildLogUsesClangdDiagnostics）
    collectDiagnostics: !(clangdDiagnosticsEnabled && buildLogUsesClangdDiagnostics()),
    onDiagnostic: (diag, fileUri) => {
      // clangd 接管诊断时，Problems 面板由 clangd 产出，构建引擎不再写入（避免重复）
      if (clangdDiagnosticsEnabled) return;
      // 按具体文件 URI 分组挂到 Problems 面板；工具伪文件/不存在的路径回退到项目根（避免点了没反应）
      const uri = fileUri as vscode.Uri | undefined;
      publishBuildDiagnostic(
        uri && isNavigableDiagnosticTarget(uri.fsPath) ? uri : vscode.Uri.file(project.basePath),
        diag as vscode.Diagnostic,
      );
    },
    // makefile 项目：make 期间把输出通道拉到前台（构建互斥已由调用方置位）
    onMakeStart: () => outputChannel.show(true),
    // 自动版本号（main 行为）：构建前生成 version.h，成功且未取消后递增 BUILDS_COUNT
    prepareBuild: () => prepareAutoVersioningBuild(project, (line) => outputChannel.info(line)),
    finishBuild: (token) => completeAutoVersioningBuild(project, token as string | undefined, (line) => outputChannel.info(line)),
    cancel,
  });

  if (result.reportToUi) currentBuildProjects.push(result.summary);
  // makefile 模式不写 Build Log 视图，但仍记录到本次构建摘要（build_status 可见）
  if (!result.reportToUi && project.makefileIsCustom) currentBuildExtraProjects.push(result.summary);
  // 本次构建的产出摘要（agent 构建用它，避免读到上一次构建的全局摘要）
  onSummary?.(result.summary);
  if (!result.ok && !result.summary.cancelled) {
    outputChannel.error(logT('[Code::Blocks] Project "{0}" compile failed', project.title));
  }
  return result.ok;
}

/**
 * 输出构建完成汇总块（Emoji 风格；plainCbLog 模式跳过，对齐 CB 纯日志）——
 * 输出顺序调整：统一在「构建成功/失败」行之后输出（构建输出的最末尾）。
 * 数据源 = currentBuildProjects（buildOneProject 推送），工作区构建逐项目按序输出。
 */
function printBuildSummaryBlocks(): void {
  if (buildLogPrefs().plain) return;
  for (const p of currentBuildProjects) {
    const doneSym = p.cancelled ? '⚠️' : p.success ? '✅' : '❌';
    const errCount = p.diagnostics.filter((d) => d.severity === 'error').length;
    const warnCount = p.diagnostics.filter((d) => d.severity === 'warning').length;
    outputChannel.info('━━━━━━━━━━  Build Log  ━━━━━━━━━━');
    outputChannel.info(`${doneSym} ${p.cancelled ? logT('Build cancelled') : logT('Build finished')}: ${p.projectTitle ?? p.projectName} (${p.targetName})`);
    outputChannel.info(logT('🔨 Compiled {0} · ⏭️ skipped {1} · ❌ failed {2}', p.compiledCount, p.skippedCount, p.failedCount));
    if (!p.linkSkipped) {
      outputChannel.info(logT('{0} Link {1}{2}', p.linkSuccess ? '🔗' : '❌', p.linkSuccess ? logT('Succeeded') : logT('Failed'), p.outputFilename ? ` → ${p.outputFilename}` : ''));
    }
    outputChannel.info(logT('🐞 {0} errors · ⚠️ {1} warnings', errCount, warnCount));
    outputChannel.info(logT('⏱️ Took {0}s', (p.durationMs / 1000).toFixed(1)));
    // 最慢 Top 3（定位慢文件）
    const top = [...(p.topTimings ?? [])].sort((a, b) => b.ms - a.ms).slice(0, 3);
    if (top.length) {
      outputChannel.info(logT('🐢 Slowest: {0}', top.map((t) => `${t.file} (${(t.ms / 1000).toFixed(1)}s)`).join(' · ')));
    }
    // 编译完成时间（构建结束时刻；startTime + durationMs 与「用时」保持一致）
    const endMs = p.startTime !== undefined ? p.startTime + p.durationMs : Date.now();
    outputChannel.info(logT('🕒 Compile time: {0}', formatDateTime(endMs)));
    outputChannel.info('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  }
}

/** 时间格式 YYYY-MM-DD HH:MM:SS（汇总块「编译时间」行用） */
function formatDateTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Build Log 是否使用 clangd 诊断（否则用构建引擎完整诊断） */
function buildLogUsesClangdDiagnostics(): boolean {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  return cfg.get<string>('clangd.buildLogDiagnostics', 'build') === 'clangd';
}

/** 从 VS Code 收集 clangd 发布的诊断（只对打开过/正在分析的文件有效） */
function collectClangdDiagnostics(files: string[]): BuildLogDiagnostic[] {
  const out: BuildLogDiagnostic[] = [];
  for (const f of files) {
    // 只取 clangd 来源（source = clang / clang-tidy / clangd）：getDiagnostics 会返回该文件的**所有**
    // 诊断提供者（cpptools、其它 linter、以及本扩展的 Code::Blocks 构建诊断），不过滤会混进 Build Log。
    // 该文件没有 clangd 来源时保留全部（clangd 尚未分析 / 老版本未设置 source），避免 Build Log 变空。
    const diags = preferClangdSource(vscode.languages.getDiagnostics(vscode.Uri.file(f)));
    for (const d of diags) {
      const sev = d.severity === vscode.DiagnosticSeverity.Error
        ? 'error'
        : d.severity === vscode.DiagnosticSeverity.Warning ? 'warning' : undefined;
      if (!sev) continue;
      out.push({
        severity: sev,
        message: d.message,
        file: f,
        line: d.range.start.line + 1,
        column: d.range.start.character + 1,
      });
    }
  }
  return out;
}

/** 统计本次构建的错误 / 警告数（供通知与 Build Log 树视图共用） */
function buildResultStats(): { errorCount: number; warningCount: number } {
  const errorCount = currentBuildProjects.reduce((n, p) => n + p.diagnostics.filter((d) => d.severity === 'error').length, 0);
  const warningCount = currentBuildProjects.reduce((n, p) => n + p.diagnostics.filter((d) => d.severity === 'warning').length, 0);
  return { errorCount, warningCount };
}

/** 头文件保护风格（设置 editor.headerGuardStyle；缺省 ifndef） */
function headerGuardStyle(): 'ifndef' | 'pragma-once' {
  return vscode.workspace.getConfiguration('codeblocks').get<string>('editor.headerGuardStyle', 'ifndef') === 'pragma-once'
    ? 'pragma-once'
    : 'ifndef';
}

/** 「最近工程」列表上限（设置 ui.recentProjectsLimit，0 = 不记录；越界钳制 0–50） */
function recentProjectsLimit(): number {
  const raw = vscode.workspace.getConfiguration('codeblocks').get<number>('ui.recentProjectsLimit', 8);
  return Number.isFinite(raw) ? Math.max(0, Math.min(50, raw)) : 8;
}

/** 记录最近打开工程（globalState，上限可配（ui.recentProjectsLimit），E1） */
function recordRecentProject(filename: string): void {
  try {
    const limit = recentProjectsLimit();
    if (limit === 0) return;
    const list = extContext?.globalState.get<string[]>('codeblocks.recentProjects', []) ?? [];
    const next = [filename, ...list.filter((f) => f !== filename)].slice(0, limit);
    void extContext?.globalState.update('codeblocks.recentProjects', next);
  } catch { /* 非关键 */ }
}

/** 菜单动态区数据（最近工程 + 工作区拓扑构建顺序 + 可用状态，E1/E2）——供状态栏菜单按需拉取 */
function getMenuDynamicData(): MenuDynamicData {
  const activeFile = activeProject?.filename;
  try {
    const recents = (extContext?.globalState.get<string[]>('codeblocks.recentProjects', []) ?? [])
      .filter((f) => fs.existsSync(f))
      .slice(0, recentProjectsLimit());
    return {
      recents: recents.map((f) => ({ label: path.basename(f), file: f, active: normPath(f) === normPath(activeFile ?? '') })),
      order: topologicalBuildOrder(openProjects).map((p, i) => ({
        label: `${i + 1}. ${path.basename(path.dirname(p.filename)) || p.title}`,
        file: p.filename,
        active: normPath(p.filename) === normPath(activeFile ?? ''),
      })),
      hasProjects: openProjects.length > 0,
      hasWorkspace: !!openedWorkspaceFile && fs.existsSync(openedWorkspaceFile),
      hasDebugSession: !!vscode.debug.activeDebugSession,
      categorize: vscode.workspace.getConfiguration('codeblocks').get<boolean>('projectTree.categorize', true),
      tools: parseToolsSetting(vscode.workspace.getConfiguration('codeblocks').get('tools')).map((t, i) => ({ label: t.name, index: i })),
    };
  } catch {
    return {
      recents: [],
      order: [],
      hasProjects: openProjects.length > 0,
      hasWorkspace: false,
      hasDebugSession: !!vscode.debug.activeDebugSession,
      categorize: true,
      tools: [],
    };
  }
}

/** 活动编辑器文件路径（仅 file scheme；无可用编辑器返回 undefined） */
function activeEditorFsPath(): string | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme !== 'file') return undefined;
  return editor.document.uri.fsPath;
}

/**
 * 插入头文件保护宏（D1，对齐 headerguard 插件）：
 * 顶部 `#ifndef/#define`、底部 `#endif`；已有保护（#pragma once / #ifndef）不处理。
 */
async function insertHeaderGuardInActiveEditor(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme !== 'file') {
    vscode.window.showInformationMessage(i18n.t('Open a file first'));
    return;
  }
  const doc = editor.document;
  if (!/\.(h|hh|hpp|hxx)$/i.test(doc.uri.fsPath)) {
    vscode.window.showWarningMessage(i18n.t('Header guard is only available for header files (.h / .hh / .hpp / .hxx)'));
    return;
  }
  const text = doc.getText();
  const updated = applyHeaderGuard(doc.uri.fsPath, text, headerGuardStyle());
  if (updated === null) {
    vscode.window.showInformationMessage(i18n.t('A header guard already exists (#pragma once / #ifndef)'));
    return;
  }
  const edit = new vscode.WorkspaceEdit();
  edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(text.length)), updated);
  await vscode.workspace.applyEdit(edit);
}

/**
 * 新建文件自动插入头文件保护（设置 codeblocks.editor.autoHeaderGuard，默认关）：
 * 仅对新建的空头文件（.h/.hh/.hpp/.hxx）生效，已有保护/非空文件跳过。
 */
async function autoInsertHeaderGuards(files: readonly vscode.Uri[]): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  if (!cfg.get<boolean>('editor.autoHeaderGuard', false)) return;
  for (const uri of files) {
    if (uri.scheme !== 'file' || !/\.(h|hh|hpp|hxx)$/i.test(uri.fsPath)) continue;
    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      const text = doc.getText();
      if (text.trim()) continue; // 仅空文件
      const updated = applyHeaderGuard(uri.fsPath, text, headerGuardStyle());
      if (updated === null) continue;
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(text.length)), updated);
      await vscode.workspace.applyEdit(edit);
    } catch { /* 非关键：单个文件失败不影响其他文件 */ }
  }
}

/** Tidy 注释块（D3，对齐 tidycmt 插件）：整理当前选中的块注释（对齐 / 空格规范 / 超宽换行） */
async function tidyCommentsInActiveEditor(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme !== 'file') {
    vscode.window.showInformationMessage(i18n.t('Open a file first'));
    return;
  }
  const sel = editor.selection;
  if (sel.isEmpty) {
    vscode.window.showInformationMessage(i18n.t('Select the block comment (multi-line) to tidy, then run Tidy Comments'));
    return;
  }
  const selected = editor.document.getText(sel);
  const rawWidth = vscode.workspace.getConfiguration('codeblocks').get<number>('editor.tidyCommentWidth', 80);
  const width = Number.isFinite(rawWidth) ? Math.max(20, Math.min(200, rawWidth)) : 80;
  const updated = tidyCommentBlock(selected, width);
  if (updated === selected) {
    vscode.window.setStatusBarMessage(i18n.t('The comment is already tidy — no changes'), 2500);
    return;
  }
  await editor.edit((b) => b.replace(sel, updated));
}

/**
 * 头文件/源文件互换（D4，对齐 Code::Blocks 的 Swap header/source）：
 * 同目录同名主干（大小写不敏感）优先，其次活动工程文件列表。
 */
async function swapHeaderSource(): Promise<void> {
  const cur = activeEditorFsPath();
  if (!cur) {
    vscode.window.showInformationMessage(i18n.t('Open a C/C++ source or header file first'));
    return;
  }
  const extMap: Record<string, string[]> = {
    '.c': ['.h'],
    '.h': ['.c', '.cpp', '.cc', '.cxx'],
    '.cpp': ['.h', '.hpp'],
    '.cc': ['.h', '.hpp'],
    '.cxx': ['.h', '.hpp'],
    '.hpp': ['.cpp', '.cc', '.cxx'],
    '.hxx': ['.cpp', '.cc', '.cxx'],
    '.inl': ['.cpp', '.c'],
  };
  const ext = path.extname(cur).toLowerCase();
  const targets = extMap[ext];
  if (!targets) {
    vscode.window.showInformationMessage(i18n.t('Unsupported file type: {0}', ext || i18n.t('(no extension)')));
    return;
  }
  const dir = path.dirname(cur);
  const stem = path.basename(cur, path.extname(cur)).toLowerCase();
  const targetSet = new Set(targets.map((t) => t.toLowerCase()));

  // 1) 同目录同名主干（含大小写不敏感扫描）
  let found: string | undefined;
  try {
    const entries = await fs.promises.readdir(dir);
    for (const e of entries) {
      const eExt = path.extname(e).toLowerCase();
      if (!targetSet.has(eExt)) continue;
      if (path.basename(e, path.extname(e)).toLowerCase() === stem) { found = path.join(dir, e); break; }
    }
  } catch { /* 目录读取失败：回退工程文件列表 */ }

  // 2) 活动工程文件列表
  if (!found && activeProject) {
    for (const f of activeProject.files) {
      const abs = f.absolutePath || path.join(activeProject.basePath || path.dirname(activeProject.filename), f.relativeFilename);
      const eExt = path.extname(abs).toLowerCase();
      if (!targetSet.has(eExt)) continue;
      if (path.basename(abs, path.extname(abs)).toLowerCase() === stem) { found = abs; break; }
    }
  }
  if (!found) {
    vscode.window.showInformationMessage(i18n.t('No {1} file named "{0}" found', path.basename(cur), targets.join(' / ')));
    return;
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(found));
  await vscode.window.showTextDocument(doc, { preview: false });
}

/** 自定义工具输出通道（按需创建） */
let toolsOutputChannel: vscode.LogOutputChannel | undefined;
function getToolsOutputChannel(): vscode.LogOutputChannel {
  if (!toolsOutputChannel) {
    toolsOutputChannel = vscode.window.createOutputChannel('Code::Blocks Tools', { log: true });
    extContext?.subscriptions.push(toolsOutputChannel);
  }
  return toolsOutputChannel;
}

/** 终端模式参数引号（含空白/元字符时加双引号，内部双引号翻倍） */
function quoteToolArg(arg: string): string {
  return /[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}

/**
 * 运行用户自定义工具（E1，对齐 Code::Blocks Tools → Configure tools…）：
 * 输出模式 output（专用输出通道）/ terminal（集成终端）/ silent（无输出）。
 */
async function runConfiguredTool(index: number): Promise<void> {
  const tools = parseToolsSetting(vscode.workspace.getConfiguration('codeblocks').get('tools'));
  const tool = tools[index];
  if (!tool) {
    vscode.window.showWarningMessage(i18n.t('Custom tool not found (Settings → codeblocks.tools)'));
    return;
  }
  const file = activeEditorFsPath();
  const project = activeProject;
  const projDir = project ? (project.basePath || path.dirname(project.filename)) : undefined;
  const target = project
    ? project.buildTargets.find((t) => t.title === getSelectedTarget(project))
      ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))
    : undefined;
  const ctx: ToolContext = {
    file,
    fileDir: file ? path.dirname(file) : undefined,
    projectDir: projDir,
    projectName: project?.title,
    workspaceFolder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    vars: project && target
      ? { ...envVarMap(project.envVars, target.envVars), ...cbBuiltinVars(project.basePath, target.outputFilename, target.title, target.objectOutput, project.title, project.filename, getCompiler(target.compilerId)?.masterPath ?? '') }
      : undefined,
    customVars: project?.customVariables,
  };
  const inv = buildToolInvocation(tool, ctx);
  const cwd = inv.cwd || projDir || (file ? path.dirname(file) : undefined) || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const env = { ...process.env, ...(tool.env ?? {}) };

  if (tool.output === 'terminal') {
    // UI 核查 N2（方案 C）：同名终端先弃后建，避免连续运行堆积同名标签
    const term = createRunTerminal(`CB Tool: ${tool.name}`, { cwd, env: tool.env });
    term.sendText([inv.command, ...inv.args.map(quoteToolArg)].join(' '));
    term.show(true);
    return;
  }
  if (tool.output === 'silent') {
    try {
      spawn(inv.command, inv.args, { cwd, env, stdio: 'ignore' })
        .on('error', () => { /* 静默模式：忽略启动错误 */ });
    } catch { /* 忽略 */ }
    return;
  }
  // output：专用输出通道（选中即运行，输出带工具名与退出码；输出清理核查 C：运行前清空，只保留本次输出）
  const channel = getToolsOutputChannel();
  channel.clear();
  channel.show(true);
  channel.appendLine(`\n[${tool.name}] > ${[inv.command, ...inv.args].join(' ')}${cwd ? `   (cwd: ${cwd})` : ''}`);
  try {
    const child = spawn(inv.command, inv.args, { cwd, env });
    // 逐行解码（UTF-8 严格优先 → GBK 回退），与构建输出同一口径：
    // 直接 Buffer.toString() 会把 GBK 工具输出与跨块多字节字符解成乱码。
    const outDec = new OutputLineDecoder();
    const errDec = new OutputLineDecoder();
    const append = (text: string): void => { if (text) channel.append(text); };
    child.stdout?.on('data', (d: Buffer) => append(outDec.push(d).text));
    child.stderr?.on('data', (d: Buffer) => append(errDec.push(d).text));
    child.on('error', (err) => channel.appendLine(logT('[{0}] Failed to start: {1}', tool.name, err.message)));
    child.on('close', (code) => {
      append(outDec.flush().text);
      append(errDec.flush().text);
      channel.appendLine(logT('[{0}] Exit code {1}', tool.name, code ?? '?'));
    });
  } catch (err) {
    channel.appendLine(logT('[{0}] Failed to start: {1}', tool.name, String(err)));
  }
}

/** 编译器命令查看（B3）：编译器命令模板 + 活动工程展开预览（虚拟文档） */
async function showCompilerCommandsDocument(): Promise<void> {
  const project = activeProject;
  const compilerId = project?.compilerId || vscode.workspace.getConfiguration('codeblocks').get<string>('compilerId', 'gcc');
  const compiler = getCompiler(compilerId);
  if (!compiler) {
    vscode.window.showWarningMessage(i18n.t('Compiler definition not found: {0}', compilerId));
    return;
  }
  const L: string[] = [];
  L.push(i18n.t('# Compiler command template — {0}', compiler.name || compiler.id));
  L.push('');
  L.push(`- ID: \`${compiler.id}\``);
  L.push(i18n.t('- Root directory: {0}', compiler.masterPath || i18n.t('Not set (probed from PATH)')));
  const progLines = Object.entries(compiler.programs ?? {})
    .filter(([, v]) => !!v)
    .map(([k, v]) => `  - ${k}: \`${v}\``);
  if (progLines.length) {
    L.push(i18n.t('- Program:'));
    L.push(...progLines);
  }
  L.push('');
  compiler.commands.forEach((tpls, idx) => {
    if (!tpls || !tpls.length) return;
    for (const tpl of tpls) {
      L.push(`## ${CommandType[idx] ?? 'CommandType ' + idx}`);
      L.push('```');
      L.push(tpl.command);
      L.push('```');
      const meta: string[] = [];
      if (tpl.extensions?.length) meta.push(i18n.t('Applicable extensions: ') + tpl.extensions.join(', '));
      if (tpl.generatedFiles?.length) meta.push(i18n.t('Generated files: ') + tpl.generatedFiles.join(', '));
      if (meta.length) L.push(meta.join(i18n.t(' | ')));
      L.push('');
    }
  });
  if (project) {
    const title = getSelectedTarget(project) ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title;
    try {
      const engine = new BuildEngine(project, compiler, outputChannel);
      const data = engine.collectMakefileData(title);
      const dt = data.find((t) => t.targetTitle === title) ?? data[0];
      if (dt) {
        L.push(i18n.t('## Expand preview ({0} / {1})', project.title, dt.targetTitle));
        L.push('');
        L.push('```');
        for (const c of dt.compile) L.push(c.command);
        if (dt.link) L.push(dt.link.command);
        L.push('```');
        L.push('');
      }
    } catch (err) {
      L.push(i18n.t(' (failed to expand the preview: {0})', (err as Error).message));
    }
  }
  const doc = await vscode.workspace.openTextDocument({ content: L.join('\n'), language: 'markdown' });
  await vscode.window.showTextDocument(doc, { preview: false });
}

/** Makefile 导出（B4）：展开命令 → 可独立构建的 Makefile（保存对话框选路径） */
async function exportProjectMakefile(): Promise<void> {
  const project = requireProject();
  if (!project) return;
  const targetTitle = getSelectedTarget(project) ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title;
  const compiler = getCompiler(project.compilerId || vscode.workspace.getConfiguration('codeblocks').get<string>('compilerId', 'gcc'));
  if (!compiler) {
    vscode.window.showWarningMessage(i18n.t('Compiler definition not found: {0}', project.compilerId));
    return;
  }
  let data: ReturnType<BuildEngine['collectMakefileData']>;
  try {
    data = new BuildEngine(project, compiler, outputChannel).collectMakefileData(targetTitle);
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to collect Makefile data: {0}', (err as Error).message));
    return;
  }
  if (!data.length || data.every((t) => !t.compile.length && !t.link)) {
    vscode.window.showWarningMessage(i18n.t('No compile/link commands to export (check the target type / platform support)'));
    return;
  }
  const content = generateMakefile({
    projectTitle: project.title,
    projectFile: path.basename(project.filename),
    basePath: project.basePath,
    generatedAt: new Date().toISOString(),
    targets: data,
  });
  const uri = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(path.join(project.basePath, 'Makefile.cb')),
    filters: { Makefile: ['cb', 'mk', 'makefile'], 'All files': ['*'] },
    title: i18n.t('Export Makefile'),
  });
  if (!uri) return;
  try {
    writeFileAtomicSync(uri.fsPath, content, 'utf-8');
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Write failed: {0}', (err as Error).message));
    return;
  }
  outputChannel.info(logT('[Code::Blocks] Makefile exported: {0} ({1} compile command(s))', uri.fsPath, data.reduce((n, t) => n + t.compile.length, 0)));
  const pick = await vscode.window.showInformationMessage(
    i18n.t('Makefile exported: {0}', uri.fsPath),
    i18n.t('Open file'),
  );
  if (pick === i18n.t('Open file')) {
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc, { preview: false });
  }
}

/** 工作区依赖编辑（C1）：勾选依赖工程（依赖先构建），写入 .workspace 的 <Depends>（含环路检测） */
async function editWorkspaceDependencies(projectFilenameArg?: unknown): Promise<void> {
  const wsFile = openedWorkspaceFile;
  if (!wsFile || !fs.existsSync(wsFile)) {
    vscode.window.showWarningMessage(i18n.t('No .workspace is open in this session (dependency editing requires an open .workspace)'));
    return;
  }
  const requested = String(projectFilenameArg ?? '').trim();
  const project = requested
    ? openProjects.find((p) => normPath(p.filename) === normPath(requested))
    : requireProject();
  if (!project) return;
  let ws: Workspace;
  try {
    ws = new WorkspaceParser().parse(wsFile);
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to parse the .workspace: {0}', (err as Error).message));
    return;
  }
  const normAbs = (p: string): string => path.resolve(p).replace(/\\/g, '/').toLowerCase();
  const targetRel = ws.projectPaths.find((rel) => normAbs(path.join(ws.basePath, rel)) === normAbs(project.filename));
  if (!targetRel) {
    vscode.window.showWarningMessage(i18n.t('Project "{0}" is not part of that .workspace: {1}', project.title, path.basename(wsFile)));
    return;
  }
  const currentDeps = new Set((ws.dependencies[targetRel] ?? []).map((d) => normAbs(path.join(ws.basePath, d))));
  const candidates = ws.projectPaths.filter((rel) => normAbs(path.join(ws.basePath, rel)) !== normAbs(project.filename));
  if (!candidates.length) {
    vscode.window.showInformationMessage(i18n.t('That .workspace contains no other projects'));
    return;
  }
  type DepItem = vscode.QuickPickItem & { rel: string; cycle: boolean };
  const items: DepItem[] = candidates.map((rel) => {
    const isCurrent = currentDeps.has(normAbs(path.join(ws.basePath, rel)));
    const cycle = !isCurrent && wouldCreateCycle(ws.dependencies, targetRel, rel);
    return {
      label: path.basename(path.dirname(rel)) || rel,
      description: `${rel}${cycle ? i18n.t('  ⛔ Would create a circular dependency') : ''}`,
      picked: isCurrent,
      rel,
      cycle,
    };
  });
  const sel = await vscode.window.showQuickPick(items, {
    canPickMany: true,
    placeHolder: i18n.t('Select the projects that "{0}" depends on (dependencies build first; checked = current dependency)', project.title),
  });
  if (!sel) return;
  const pickedCycle = sel.filter((s) => s.cycle);
  if (pickedCycle.length) {
    vscode.window.showWarningMessage(i18n.t('Ignored a selection that would create a circular dependency: {0}', pickedCycle.map((s) => s.rel).join(', ')));
  }
  const newDeps = sel.filter((s) => !s.cycle).map((s) => s.rel);
  const src = readProjectText(wsFile);
  const updated = setProjectDependencies(src.text, targetRel, newDeps);
  if (updated === null) {
    vscode.window.showErrorMessage(i18n.t('Project node not found in {0}: {1}', path.basename(wsFile), targetRel));
    return;
  }
  if (updated !== src.text) {
    try {
      writeProjectText(wsFile, updated, src);
    } catch (err) {
      vscode.window.showErrorMessage(i18n.t('Failed to write the .workspace: {0}', (err as Error).message));
      return;
    }
    outputChannel.info(logT('[Code::Blocks] Workspace dependencies updated: {0} → [{1}]', targetRel, newDeps.join(', ')));
  }
  // 重新加载依赖映射（构建拓扑排序立即生效；不重开工程）
  try {
    const ws2 = new WorkspaceParser().parse(wsFile);
    const depsAbs: Record<string, string[]> = {};
    for (const [proj, deps] of Object.entries(ws2.dependencies)) {
      depsAbs[path.join(ws2.basePath, proj)] = deps.map((d) => path.join(ws2.basePath, d));
    }
    workspaceDeps = depsAbs;
  } catch { /* 非关键 */ }
  analysisTreeProvider?.refresh();
}

/** 工程导入（C5）：Dev-C++（.dev）/ VC6（.dsp）/ VS2010+（.vcxproj）→ 新建 .cbp 并可立即打开 */
async function importExternalProject(): Promise<void> {
  const sel = await vscode.window.showOpenDialog({
    canSelectMany: false,
    filters: { [i18n.t('Project files')]: ['dev', 'dsp', 'vcxproj'], [i18n.t('All files')]: ['*'] },
    title: i18n.t('Import Project (Dev-C++ / VC6 / VS2010+)'),
  });
  if (!sel?.length) return;
  const src = sel[0].fsPath;
  const ext = path.extname(src).toLowerCase();
  let text: string;
  try {
    text = decodeText(fs.readFileSync(src));
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Read failed: {0}', (err as Error).message));
    return;
  }
  const fallback = path.basename(src, path.extname(src));
  let imp;
  try {
    imp = ext === '.vcxproj'
      ? importVcxproj(text, fallback)
      : ext === '.dsp'
        ? importDspProject(text, fallback)
        : importDevProject(text, fallback);
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Parse failed ({0}): {1}', path.basename(src), (err as Error).message));
    return;
  }
  const compilerId = vscode.workspace.getConfiguration('codeblocks').get<string>('compilerId', 'gcc');
  const { project, cbpPath, skipped } = buildProjectFromImport(src, imp, compilerId);
  if (fs.existsSync(cbpPath)) {
    vscode.window.showWarningMessage(i18n.t('The target project already exists, import cancelled: {0}', cbpPath));
    return;
  }
  try {
    writeFileAtomicSync(cbpPath, serializeProject(project), 'utf-8');
  } catch (err) {
    vscode.window.showErrorMessage(i18n.t('Failed to write the .cbp: {0}', (err as Error).message));
    return;
  }
  outputChannel.info(logT('[Code::Blocks] Imported the project {0} → {1} ({2} file(s){3})', path.basename(src), cbpPath, project.files.length, skipped.length ? logT(', skipped {0} file(s) outside the project', skipped.length) : ''));
  const detail = skipped.length ? i18n.t(' ({0} file(s) outside the project directory skipped)', skipped.length) : '';
  const pick = await vscode.window.showInformationMessage(
    i18n.t('Imported {0} file(s) → {1}{2}', project.files.length, path.basename(cbpPath), detail),
    i18n.t('Open Project'),
  );
  if (pick === i18n.t('Open Project')) {
    await openProject(cbpPath);
  }
}

/** 打开 Code::Blocks default.conf —— 全局编译器设置/全局变量的手工编辑入口（评估结论 A：扩展只读取，不写回） */
async function openDefaultConf(): Promise<void> {
  const confPath = codeBlocksConfig?.location() ?? new CodeBlocksConfig().location();
  if (!confPath || !fs.existsSync(confPath)) {
    vscode.window.showWarningMessage(
      i18n.t('Code::Blocks default.conf not found{0}', confPath ? i18n.t(':{0}', confPath) : i18n.t('(searched %APPDATA%/CodeBlocks and ~/.codeblocks)')),
    );
    return;
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(confPath));
  await vscode.window.showTextDocument(doc, { preview: false });
  outputChannel.info(logT('[Code::Blocks] Opened default.conf: {0} (saving takes effect immediately for the extension; Code::Blocks itself must be restarted)', confPath));
}

/** 构建目标类型显示名 */
function targetTypeLabel(tt: TargetType): string {
  switch (tt) {
    case TargetType.Executable: return 'Executable';
    case TargetType.ConsoleOnly: return 'Console';
    case TargetType.StaticLib: return 'Static library';
    case TargetType.DynamicLib: return 'Dynamic library';
    case TargetType.CommandsOnly: return 'Commands only';
    case TargetType.Native: return 'Native';
    default: return 'Executable';
  }
}

/** 平台位掩码显示名（0x01 Mac / 0x02 Unix / 0x04 Windows / 0xff All；0 视为全部） */
function platformsLabelOf(platforms: number): string {
  if (!platforms || platforms === PLATFORM_ALL) return i18n.t('All');
  const parts: string[] = [];
  if (platforms & 0x04) parts.push('Windows');
  if (platforms & 0x02) parts.push('Unix');
  if (platforms & 0x01) parts.push('Mac');
  return parts.length ? parts.join(' / ') : i18n.t('All');
}

/** 在 .cbp 中定位属性对应的配置行（按候选文本顺序搜索首个匹配并高亮） */
async function locateInCbp(filename: string, candidates: string[]): Promise<void> {
  try {
    const doc = await vscode.workspace.openTextDocument(filename);
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    const text = doc.getText();
    for (const candidate of candidates) {
      if (!candidate) continue;
      const idx = text.indexOf(candidate);
      if (idx >= 0) {
        const start = doc.positionAt(idx);
        const end = doc.positionAt(idx + candidate.length);
        editor.selection = new vscode.Selection(start, end);
        editor.revealRange(new vscode.Range(start, end), vscode.TextEditorRevealType.InCenter);
        return;
      }
    }
    vscode.window.showInformationMessage(i18n.t('No matching configuration line found in the .cbp (the file has been opened)'));
  } catch { /* 打开失败忽略 */ }
}

/** 汇总工程分析数据（各工程 .cbp 重要属性；供 AnalysisTreeProvider 懒计算） */
function computeAnalysisData(): AnalysisData {
  const projects: AnalysisProjectInfo[] = [];
  try {
    for (const p of openProjects) {
      projects.push({
        filename: p.filename,
        title: p.title,
        dirName: path.basename(path.dirname(p.filename)),
        compilerId: p.compilerId,
        basePath: p.basePath,
        pchMode: p.pchMode,
        pchLabel: p.pchMode === 2 ? i18n.t('Generate PCH') : p.pchMode === 1 ? i18n.t('Use PCH') : i18n.t('Off'),
        objectNamingLabel: p.extendedObjNames ? i18n.t('Extension (e.g. .cpp.o)') : i18n.t('Default'),
        platformsLabel: platformsLabelOf(p.platforms),
        fileCount: p.files.length,
        compileCount: p.files.filter((f) => f.compile).length,
        linkCount: p.files.filter((f) => f.link).length,
        autoGeneratedCount: p.files.filter((f) => !!f.autoGeneratedBy).length,
        virtualFolderCount: p.virtualFolders.length,
        customCommandFileCount: p.files.filter((f) => Object.keys(f.customBuildCommands ?? {}).length > 0).length,
        virtualTargets: p.virtualTargets.map((v) => ({ title: v.title, targets: v.targets })),
        targets: p.buildTargets.map((t) => ({
          title: t.title,
          typeValue: t.targetType,
          typeLabel: targetTypeLabel(t.targetType),
          compilerId: t.compilerId,
          outputFilename: t.outputFilename,
          objectOutput: t.objectOutput,
          platformsLabel: platformsLabelOf(t.platforms),
          compilerOptionCount: t.compilerOptions.length,
          linkerOptionCount: t.linkerOptions.length,
          linkLibCount: t.linkLibs.length,
          includeDirCount: t.includeDirs.length,
          preBuildCount: t.commandsBeforeBuild.length,
          postBuildCount: t.commandsAfterBuild.length,
          externalDepsCount: t.externalDeps.length,
          sampleCompilerOption: t.compilerOptions[0],
          sampleLinkerOption: t.linkerOptions[0],
          sampleLinkLib: t.linkLibs[0],
          sampleIncludeDir: t.includeDirs[0],
          samplePreBuild: t.commandsBeforeBuild[0],
          sampleExternalDep: t.externalDeps[0],
        })),
        cmd: {
          preBuild: p.commandsBeforeBuild.length,
          postBuild: p.commandsAfterBuild.length,
          scriptCount: p.buildScripts.length,
          makefileCustom: p.makefileIsCustom,
          makefile: p.makefile,
          executionDir: p.executionDir,
        },
        dirs: { include: p.includeDirs, lib: p.libDirs, resource: p.resourceIncludeDirs },
        customVariables: Object.entries(p.customVariables ?? {}).map(([name, value]) => ({ name, value })),
        envVarCount: (p.envVars ?? []).length,
        notes: p.notes ?? '',
        sampleFileName: p.files[0]?.relativeFilename,
        sampleScript: p.buildScripts[0],
      });
    }
  } catch { /* 部分失败返回已收集数据 */ }
  return { generatedAt: Date.now(), projects, lastBuild: lastBuildMeta };
}

/** 构建结束：汇总所有项目摘要，写入 Build Log 树视图 */
async function finishBuildSummary(allOk: boolean, buildStartMs: number): Promise<void> {
  if (!buildLogTreeProvider) return;

  // clangd 接管诊断且配置为 clangd 来源时，用 clangd 的诊断填充 Build Log
  if (clangdDiagnosticsEnabled && buildLogUsesClangdDiagnostics()) {
    for (const p of currentBuildProjects) {
      p.diagnostics = collectClangdDiagnostics(p.files ?? []);
    }
  }

  const { errorCount, warningCount } = buildResultStats();
  // 记录最近构建摘要（供工程分析视图）
  lastBuildMeta = {
    ok: allOk,
    durationMs: Date.now() - buildStartMs,
    compiled: currentBuildProjects.reduce((n, p) => n + p.compiledCount, 0),
    skipped: currentBuildProjects.reduce((n, p) => n + p.skippedCount, 0),
    failed: currentBuildProjects.reduce((n, p) => n + p.failedCount, 0),
    errors: errorCount,
    warnings: warningCount,
  };
  analysisTreeProvider?.refresh();
  buildLogTreeProvider.setSummary({
    success: allOk,
    durationMs: Date.now() - buildStartMs,
    startTime: buildStartMs,
    // Build Log 视图只渲染 currentBuildProjects；makefile 摘要另行保存，仅用于 build_status 查询
    projects: [...currentBuildProjects],
    errorCount,
    warningCount,
    truncated: buildDiagnosticsBudget.truncated,
  });
  lastBuildExtraProjects = [...currentBuildExtraProjects];
  // 达到上限时提示（CodeBlocks "More errors follow but not being shown"）
  if (buildDiagnosticsBudget.truncated) {
    outputChannel.warn(logT('[Code::Blocks] Error limit reached; further errors are no longer shown (adjust codeblocks.maxReportedErrors in the settings)'));
  }
  // 第六轮 F1：按设置决定是否自动聚焦（对齐 CB message_manager：默认仅错误时动作，成功/取消不动作；
  // 构建开始时的 outputChannel.show(true) 与 CB PrintBanner 一致，保持无条件）
  // 面板聚焦是异步命令：先捕获其 Promise，跳转前 await —— 否则面板激活与编辑器打开竞争焦点，
  // 用户看到的就是"构建失败但没跳到错误处"。
  let focusDone: Thenable<unknown> | undefined;
  maybeAutoFocusBuildLog(
    normalizeBuildLogAutoFocusMode(vscode.workspace.getConfiguration('codeblocks').get<string>('ui.buildLogAutoFocus')),
    errorCount,
    warningCount,
    () => { focusDone = vscode.commands.executeCommand('codeblocks.buildLog.focus'); },
  );
  // 第六轮 F1（auto_focus_build_errors，默认 true）：存在错误时跳转到第一个错误（独立开关）
  if (errorCount > 0 && focusFirstErrorOnBuildEnd()) {
    if (focusDone) await focusDone;
    const first = await buildLogTreeProvider.gotoFirstError();
    outputChannel.info(first
      ? logT('[Code::Blocks] Jumped to the first error: {0}:{1}:{2}', first.file ?? '', first.line ?? 1, first.column ?? 1)
      : logT('[Code::Blocks] The first error has no navigable source location (linker/general error) — see the Build Log view'));
  }
}

/**
 * HTML 构建日志保存（对齐 CB SaveBuildLog/InitBuildLog）：
 *  - 开关 `codeblocks.build.saveHtmlLog`（默认 false，对齐 default.conf /save_html_build_log；
 *    CB 未启用时 SaveBuildLog 直接返回，compilergcc.cpp:3900-3903）；
 *  - 文件名 `<工程文件名>_build_log.html`（工作区构建 `<工作区文件名>_build_log.html`，
 *    对齐 InitBuildLog:3866-3893）；无 .workspace 文件时回退活动工程（保护性差异）；
 *  - 子开关 `codeblocks.build.saveHtmlLogFullCommandLine`（默认 false，对齐 /save_html_build_log/full_command_line；
 *    开启后正文在诊断表前追加命令行块，对齐 compilergcc.cpp:1330-1338）；
 *  - 失败非致命（对齐 CB 文件打开失败直接返回）。
 */
function saveHtmlBuildLog(buildStartMs: number, scope: 'project' | 'workspace', project?: Project): void {
  if (!vscode.workspace.getConfiguration('codeblocks').get<boolean>('build.saveHtmlLog', false)) return;
  // 第六轮 F8：full_command_line 子开关（仅在上面的主开关开启后才会到达此处）
  const fullCommandLine = vscode.workspace.getConfiguration('codeblocks').get<boolean>('build.saveHtmlLogFullCommandLine', false);

  let dir: string | undefined;
  let base: string | undefined;
  let name: string | undefined;
  if (scope === 'workspace' && openedWorkspaceFile) {
    dir = path.dirname(openedWorkspaceFile);
    base = buildLogBaseName(openedWorkspaceFile);
    name = base;
  } else {
    const p = project ?? activeProject ?? openProjects[0];
    if (p) {
      dir = p.basePath;
      base = buildLogBaseName(p.filename);
      name = p.title || base;
    }
  }
  if (!dir || !base || !name) return;

  try {
    const html = renderHtmlBuildLog({
      title: `${name} build log`,
      startMs: buildStartMs,
      endMs: Date.now(),
      fullCommandLine,
      projects: currentBuildProjects.map((p) => ({
        projectName: p.projectName,
        targetName: p.targetName,
        diagnostics: p.diagnostics,
        commands: p.commands ?? [],
      })),
    });
    const file = path.join(dir, `${base}_build_log.html`);
    writeFileAtomicSync(file, html, 'utf-8');
    outputChannel.info(logT('[Code::Blocks] Build log saved as: file:///{0}', file.replace(/\\/g, '/')));
  } catch { /* 非致命：日志导出失败不影响构建 */ }
}

/** Dist Clean（仅自定义 Makefile 项目；对齐 CB MakeCommands.DistClean） */
async function distClean(): Promise<void> {
  const project = requireProject();
  if (!project) return;
  if (!project.makefileIsCustom) {
    vscode.window.showInformationMessage(i18n.t('Dist Clean is only available for projects with a custom Makefile'));
    return;
  }
  const targetTitle = getSelectedTarget(project) ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title;
  const target = project.buildTargets.find((t) => t.title === targetTitle);
  const cmd = getMakeCommand(project, target, 'distClean', (id) => getCompiler(id));
  if (!cmd) {
    vscode.window.showWarningMessage(i18n.t('No DistClean command is configured in the project Make commands'));
    return;
  }
  if (!claimBuildMutex()) return;
  try {
    outputChannel.clear();
    outputChannel.show(true);
    await runMakeBuild(project, cmd);
  } finally {
    buildInProgress = false;
    currentBuildCancel = undefined;
    flushPendingClangdRestart();
  }
}

async function clean(): Promise<void> {
  const project = requireProject();
  if (!project) return;
  // 对齐 OnClean:3385-3397：清理前确认
  if (!(await confirmClean(i18n.t('Clean target/project')))) return;
  // 对齐 DoBuild:2897：清理前须先停止调试会话
  if (!(await stopDebuggerIfRunning())) {
    return;
  }
  // 清理前自动保存
  await saveAllBeforeBuild();
  // 清理会批量删除产物，同样会触发 VS Code 全工作区枚举 —— 先排除产物目录
  await autoExcludeBuildOutputs();
  // 输出清理核查 C：清理开头清空输出（对齐 CB OnClean 语义）
  outputChannel.clear();
  outputChannel.show(true);
  // 对齐 OnClean → Clean("") → GetTargetString：只清理选中目标（虚拟目标展开组）
  const targetTitle = getSelectedTarget(project) ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title;
  if (!targetTitle) {
    vscode.window.showWarningMessage(i18n.t('The project has no build targets'));
    return;
  }
  await cleanTargets(project, targetTitle);
  outputChannel.info(logT('[Code::Blocks] Clean complete'));
}

/** Clean 确认对话框 —— 对齐 OnClean/OnCleanAll 的 AnnoyingDialog */
async function confirmClean(scope: string): Promise<boolean> {
  const choice = await vscode.window.showWarningMessage(
    i18n.t('{0} will delete all related object files; the next build will compile them from scratch.\nContinue with the clean?', scope),
    { modal: true },
    i18n.t('Clean now'),
  );
  return choice === i18n.t('Clean now');
}

/** 清理选中目标（虚拟目标展开组逐个 cleanTarget）——对齐 ExpandTargets + bsTargetClean */
async function cleanTargets(project: Project, targetTitle: string, cancelSource?: BuildCancelSource): Promise<BuildProjectResult> {
  const cancel = cancelSource ?? new BuildCancelSource();
  currentBuildCancel = cancel;
  try {
    // 实现已下沉到 build/buildProject.ts（与 CLI/MCP 同一份），这里只注入宿主能力
    return await cleanProjectTarget(project, targetTitle, {
      output: outputChannel,
      getCompiler: (id) => getCompiler(id),
      resolveCompiler: (id) => resolveTargetCompiler(id),
      budget: buildDiagnosticsBudget,
      maxErrors: vscode.workspace.getConfiguration('codeblocks').get<number>('maxReportedErrors', 50),
      collectDiagnostics: false,
      cancel,
    });
  } finally {
    currentBuildCancel = undefined;
    // make clean 也可能推迟了 clangd 重启（buildInProgress 期间会自动 no-op）
    flushPendingClangdRestart();
  }
}

/**
 * makefile 项目模式：执行 make 命令（工作目录 = GetExecutionDir 语义：execution_dir 或项目根；退出码按 statusSuccess 判定）
 * spawn/解码/退出码判定由 build/buildProject.ts 的 runMakeBuildCommand 统一实现。
 */
async function runMakeBuild(project: Project, command: string): Promise<boolean> {
  const cancelSource = new BuildCancelSource();
  currentBuildCancel = cancelSource;
  buildInProgress = true;
  try {
    return await runMakeBuildCommand(project, command, {
      output: outputChannel,
      getCompiler: (id) => getCompiler(id),
      cancel: cancelSource,
    });
  } finally {
    buildInProgress = false;
    currentBuildCancel = undefined;
    flushPendingClangdRestart();
  }
}

/** Clean Workspace —— 对齐 OnCleanAll → CleanWorkspace：全部已打开工程各自的选中目标，依赖拓扑排序 */
async function cleanWorkspace(): Promise<void> {
  if (openProjects.length === 0) {
    vscode.window.showWarningMessage(i18n.t('Open a Code::Blocks project (.cbp) first'));
    return;
  }
  if (!(await confirmClean(i18n.t('Clean All Opened Projects')))) return;
  if (!(await stopDebuggerIfRunning())) {
    return;
  }
  await saveAllBeforeBuild();
  await autoExcludeBuildOutputs();
  outputChannel.show(true);
  for (const project of topologicalBuildOrder(openProjects)) {
    if (!supportsCurrentPlatform(project.platforms)) {
      outputChannel.warn(logT('[Code::Blocks] Project "{0}" does not support the current platform, skipped', project.title));
      continue;
    }
    const targetTitle = getSelectedTarget(project) ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title;
    if (!targetTitle) {
      outputChannel.warn(logT('[Code::Blocks] Project "{0}" has no build targets, skipped', project.title));
      continue;
    }
    await cleanTargets(project, targetTitle);
  }
  outputChannel.info(logT('[Code::Blocks] Clean complete'));
}

/**
 * Rebuild Workspace —— 对齐 OnRebuildAll → RebuildWorkspace（compilergcc.cpp:3009-3019）：
 * 确认对话框 → cbClearBackticksCache → clean 遍（DoWorkspaceBuild true,false）+ build 遍（DoWorkspaceBuild false,true,clearLog=false）。
 * rebuild_seperately 配置未移植：扩展固定走「先全清后全建」两遍式（= CB 默认 false 分支）。
 */
async function rebuildWorkspace(): Promise<void> {
  if (openProjects.length === 0) {
    vscode.window.showWarningMessage(i18n.t('Open a Code::Blocks project (.cbp) first'));
    return;
  }
  if (buildInProgress) {
    vscode.window.showWarningMessage(i18n.t('A build is already running — wait for it to finish or stop it first'));
    return;
  }
  const choice = await vscode.window.showWarningMessage(
    i18n.t('Rebuild All will delete all object files of the opened projects and recompile everything from scratch.\nContinue?'),
    { modal: true },
    i18n.t('Rebuild All'),
  );
  if (choice !== i18n.t('Rebuild All')) return;
  if (!(await stopDebuggerIfRunning())) return;
  await saveAllBeforeBuild();
  // Rebuild All 的 clean 遍会批量删除、build 遍会批量写入产物：先排除产物目录
  await autoExcludeBuildOutputs();
  clearBackticksCache();
  outputChannel.clear();
  outputChannel.show(true);
  // rebuild_seperately（default.conf /compiler/rebuild_seperately，RebuildWorkspace:3012-3014）：
  // true → 单遍交错（DoWorkspaceBuild true,true，每工程 clean+build）；false → 两遍（默认分支）
  if (codeBlocksConfig?.rebuildSeperately() === true) {
    buildInProgress = true;
    const cancelSource = new BuildCancelSource();
    currentBuildCancel = cancelSource;
    try {
      for (const project of topologicalBuildOrder(openProjects)) {
        if (!supportsCurrentPlatform(project.platforms)) {
          outputChannel.warn(logT('[Code::Blocks] Project "{0}" does not support the current platform, skipped', project.title));
          continue;
        }
        const targetTitle = getSelectedTarget(project) ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title;
        if (!targetTitle) {
          outputChannel.warn(logT('[Code::Blocks] Project "{0}" has no build targets, skipped', project.title));
          continue;
        }
        await cleanTargets(project, targetTitle);
        await buildOneProject(project, targetTitle, false, cancelSource);
      }
    } finally {
      buildInProgress = false;
      currentBuildCancel = undefined;
      flushPendingClangdRestart();
    }
    return;
  }
  // clean 遍：对齐 DoWorkspaceBuild(target, true, false)——依赖拓扑顺序清理全部工程选中目标
  for (const project of topologicalBuildOrder(openProjects)) {
    if (!supportsCurrentPlatform(project.platforms)) {
      outputChannel.warn(logT('[Code::Blocks] Project "{0}" does not support the current platform, skipped', project.title));
      continue;
    }
    const targetTitle = getSelectedTarget(project) ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title;
    if (!targetTitle) {
      outputChannel.warn(logT('[Code::Blocks] Project "{0}" has no build targets, skipped', project.title));
      continue;
    }
    await cleanTargets(project, targetTitle);
  }
  outputChannel.info(logT('[Code::Blocks] Clean complete'));
  // build 遍：对齐 DoWorkspaceBuild(target, false, true, false)——clearLog=false 保留 clean 遍日志
  await buildWorkspace(false, false);
}

/**
 * 运行工作目录 —— 对齐 CB Run() 的 m_CdRun = target->GetWorkingDir()（compilergcc.cpp:2020-2025 + compiletargetbase.cpp:190-201）：
 * working_dir 非空 → 环境变量展开（CB ReplaceEnvVars）→ 相对路径按项目根解析；
 * 为空且目标类型为控制台/可执行/动态库 → 输出文件所在目录；其余目标类型 → 项目根。
 *
 * 实现已下沉到 api/runService.ts（CLI/MCP `codeblocks_run` 共用），这里保持既有调用点签名。
 */
function runWorkingDir(project: Project, target: BuildTarget, vars: Record<string, string>): string {
  return resolveRunWorkingDir(project, target, vars);
}

/**
 * 无项目单文件编译（默认路径）—— 对齐 CB CompileFileWithoutProject
 * （compilergcc.cpp:3174-3191：默认编译器 + 控制台模板 + 编译后询问运行）。
 *
 * 用扩展自管进程 + `OutputLineDecoder` 逐行解码（UTF-8 优先、GBK 回退），
 * 解决任务终端固定 UTF-8 导致中文 Windows 下 GCC 输出乱码的问题。
 */
async function compileFileWithoutProject(): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  if (useTaskTerminalForNoProjectCompile()) {
    await compileFileWithoutProjectViaTask();
    return;
  }

  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage(i18n.t('No file is open'));
    return;
  }
  const filePath = editor.document.uri.fsPath;
  const ext = path.extname(filePath).toLowerCase();
  if (!['.c', '.cpp', '.cc', '.cxx'].includes(ext)) {
    vscode.window.showWarningMessage(i18n.t('Only C/C++ sources (.c/.cpp/.cc/.cxx) can be built'));
    return;
  }
  const compiler = getCompiler(cfg.get<string>('compilerId', 'gcc'));
  const prog = ext === '.c' ? compiler.programs.C : compiler.programs.CPP;
  if (!prog) {
    vscode.window.showErrorMessage(i18n.t('The default compiler is unavailable — detect or configure a compiler first'));
    return;
  }
  await saveAllBeforeBuild();
  const cc = compiler.masterPath ? path.join(compiler.masterPath, 'bin', prog) : prog;
  const plan = buildNoProjectCompilePlan(filePath, cc);
  const controller = new AbortController();
  outputChannel.info(logT('[Code::Blocks] Compile file without project: {0} {1}', plan.program, plan.args.join(' ')));
  outputChannel.show(true);

  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: i18n.t('Compiling {0} (without project)', path.basename(filePath)),
      cancellable: true,
    },
    async (_progress, token) => {
      token.onCancellationRequested(() => controller.abort());
      try {
        return await runNoProjectCompile(
          plan,
          (line, stream) => {
            if (stream === 'stderr') outputChannel.error(line);
            else outputChannel.appendLine(line);
          },
          controller.signal,
        );
      } catch (err) {
        outputChannel.error(logT('[Code::Blocks] Failed to start the compiler: {0}', (err as Error).message));
        return { code: -1, signal: null, cancelled: false };
      }
    },
  );

  if (result.cancelled) {
    vscode.window.setStatusBarMessage(i18n.t('Compile cancelled'), 3000);
    return;
  }
  if (result.code !== 0) {
    vscode.window.showErrorMessage(i18n.t('Compile failed (exit code {0}) — see the Code::Blocks output for details', result.code ?? '?'));
    return;
  }

  // 编译成功后询问运行（对齐 CB GetCompileSingleFileCommand 流程）
  const pick = await vscode.window.showInformationMessage(
    i18n.t('Build succeeded — run the produced executable?'),
    i18n.t('Run'),
  );
  if (pick === i18n.t('Run')) {
    const t = createRunTerminal('Run (no project)', { cwd: plan.cwd });
    t.show();
    t.sendText(`"${plan.output}"`);
  }
}

/**
 * 旧路径：用 VS Code 任务系统执行（ShellExecution + $gcc 问题匹配器，集成终端展示）。
 * 受 `codeblocks.noProjectCompile.useTaskTerminal` 控制，保留用于回退。
 */
async function compileFileWithoutProjectViaTask(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage(i18n.t('No file is open'));
    return;
  }
  const filePath = editor.document.uri.fsPath;
  const ext = path.extname(filePath).toLowerCase();
  if (!['.c', '.cpp', '.cc', '.cxx'].includes(ext)) {
    vscode.window.showWarningMessage(i18n.t('Only C/C++ sources (.c/.cpp/.cc/.cxx) can be built'));
    return;
  }
  // 对齐 CB：切换默认编译器（SwitchCompiler(GetDefaultCompilerID)）
  const compiler = getCompiler(vscode.workspace.getConfiguration('codeblocks').get<string>('compilerId', 'gcc'));
  const prog = ext === '.c' ? compiler.programs.C : compiler.programs.CPP;
  if (!prog) {
    vscode.window.showErrorMessage(i18n.t('The default compiler is unavailable — detect or configure a compiler first'));
    return;
  }
  await saveAllBeforeBuild();
  const fileDir = path.dirname(filePath);
  const base = path.basename(filePath, ext);
  const outName = process.platform === 'win32' ? `${base}.exe` : base;
  const cc = compiler.masterPath ? path.join(compiler.masterPath, 'bin', prog) : prog;
  const cmd = `"${cc}" -g -Wall "${filePath}" -o "${path.join(fileDir, outName)}"`;
  const exec = new vscode.ShellExecution(cmd, { cwd: fileDir });
  const task = new vscode.Task(
    { type: 'shell' },
    vscode.TaskScope.Workspace,
    'Compile File (Without Project)',
    'codeblocks',
    exec,
    ['$gcc'],
  );
  task.group = vscode.TaskGroup.Build;
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, clear: true, panel: vscode.TaskPanelKind.Shared };
  // 编译成功后询问运行（对齐 CB GetCompileSingleFileCommand 流程）
  const onEnd = vscode.tasks.onDidEndTaskProcess((e) => {
    if (e.execution.task !== task) return;
    onEnd.dispose();
    if (e.exitCode === 0) {
      vscode.window.showInformationMessage(i18n.t('Build succeeded — run the produced executable?'), i18n.t('Run')).then((pick) => {
        if (pick === i18n.t('Run')) {
          // UI 核查 N2（方案 C）：同名终端先弃后建，避免连续运行堆积同名标签
          const t = createRunTerminal('Run (no project)', { cwd: fileDir });
          t.show();
          t.sendText(`"${path.join(fileDir, outName)}"`);
        }
      });
    }
  });
  await vscode.tasks.executeTask(task);
}

/** 收集工程/目标链接的静态库（绝对路径；去重） */
function collectProjectLibraries(project: Project, target: BuildTarget | undefined): string[] {
  const libDirs = [...(project.libDirs ?? []), ...(target?.libDirs ?? [])]
    .map((d) => path.resolve(project.basePath, d));
  const names = [...(project.linkLibs ?? []), ...(target?.linkLibs ?? [])];
  const out = new Set<string>();
  for (const name of names) {
    const direct = path.isAbsolute(name) ? name : path.resolve(project.basePath, name);
    if (/\.(a|lib)$/i.test(direct) && fs.existsSync(direct)) { out.add(direct); continue; }
    const base = path.basename(name);
    for (const dir of libDirs) {
      for (const candidate of [path.join(dir, `lib${base}.a`), path.join(dir, `${base}.lib`), path.join(dir, base)]) {
        if (fs.existsSync(candidate)) { out.add(candidate); break; }
      }
    }
  }
  // 工程没有显式链接库时，退化为 libDirs 下的全部 .a/.lib
  if (!out.size) {
    for (const dir of libDirs) {
      try {
        for (const f of fs.readdirSync(dir)) {
          if (/\.(a|lib)$/i.test(f)) out.add(path.join(dir, f));
        }
      } catch { /* 目录不存在/无权限 */ }
    }
  }
  return [...out];
}

/** Tools → Find Symbol in Libraries…（对齐 CB SymTab 的跨库符号搜索） */
async function findSymbolInLibraries(): Promise<void> {
  const project = requireProject();
  if (!project) return;
  const target = project.buildTargets.find((t) => t.title === getSelectedTarget(project))
    ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms));
  let libraries = collectProjectLibraries(project, target);
  if (!libraries.length) {
    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectMany: true,
      canSelectFolders: false,
      openLabel: i18n.t('Select libraries'),
      filters: { [i18n.t('Static libraries')]: ['a', 'lib'], [i18n.t('All files')]: ['*'] },
    });
    if (!uris?.length) {
      vscode.window.showWarningMessage(i18n.t('No link libraries found in the active project'));
      return;
    }
    libraries = uris.map((u) => u.fsPath);
  }

  const query = await vscode.window.showInputBox({
    prompt: i18n.t('Symbol name filter (leave empty to list all symbols)'),
    placeHolder: 'main',
  });
  if (query === undefined) return;

  const compiler = getCompiler(target?.compilerId || project.compilerId);
  const nmCandidate = compiler.masterPath
    ? path.join(compiler.masterPath, 'bin', process.platform === 'win32' ? 'nm.exe' : 'nm')
    : (process.platform === 'win32' ? 'nm.exe' : 'nm');
  const nm = fs.existsSync(nmCandidate) ? nmCandidate : (process.platform === 'win32' ? 'nm.exe' : 'nm');

  const rows: SymbolRow[] = [];
  const failures: string[] = [];
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: i18n.t('Searching {0} library(ies)…', libraries.length), cancellable: false },
    async (progress) => {
      for (let i = 0; i < libraries.length; i++) {
        const lib = libraries[i];
        progress.report({ message: path.basename(lib), increment: 100 / libraries.length });
        try {
          const r = await runCapture(nm, ['-C', '-A', lib], { timeoutMs: 60_000 });
          if (r.code === 0) rows.push(...parseNmOutput(r.stdout, lib));
          else failures.push(`${path.basename(lib)} (exit ${r.code ?? '?'})`);
        } catch (err) {
          failures.push(`${path.basename(lib)} (${(err as Error).message})`);
        }
      }
    },
  );

  if (failures.length) {
    outputChannel.warn(logT('[Code::Blocks] SymTab: failed to read {0} library(ies): {1}', failures.length, failures.join(', ')));
  }
  const filtered = filterSymbols(rows, query);
  if (!filtered.length) {
    vscode.window.showInformationMessage(i18n.t('No matching symbols found ({0} symbol(s) scanned)', rows.length));
    return;
  }
  const items = filtered.slice(0, 2000).map((r) => ({
    label: r.name,
    description: `${r.type}${r.address ? ` · ${r.address}` : ''}`,
    detail: r.library,
    symbol: r,
  }));
  const pick = await vscode.window.showQuickPick(items, {
    title: i18n.t('Symbols in libraries ({0} match(es))', filtered.length),
    placeHolder: i18n.t('Select a symbol to copy its name'),
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!pick) return;
  await vscode.env.clipboard.writeText(pick.symbol.name);
  vscode.window.setStatusBarMessage(i18n.t('Symbol copied: {0}', pick.symbol.name), 3000);
}

async function run(): Promise<void> {
  const project = requireProject();
  if (!project) return;

  // 运行前自动保存
  await saveAllBeforeBuild();

  // 对齐 CB OnRun：默认活动目标（m_LastTargetName），仅无选中目标时弹选择器
  const selectedTitle = getSelectedTarget(project)
    ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title
    ?? await selectTarget();
  const target = project.buildTargets.find((t) => t.title === selectedTitle);
  if (!target) return;

  // 运行前编译器校验（对齐 CompilerGCC::Run:1963-1986）：非 CommandsOnly / 非 "null" 编译器目标需 CompilerValid；
  // 无效 → PrintInvalidCompiler(finalMessage="Run aborted...")（:1981）并中止，不启动程序（exe 存在性检查在更后，同 CB 顺序）
  const runCompilerId = target.compilerId || project.compilerId;
  if (target.targetType !== TargetType.CommandsOnly && runCompilerId !== 'null') {
    const runCompiler = resolveTargetCompiler(runCompilerId);
    if (runCompiler === undefined || !isCompilerUsable(runCompiler)) {
      outputChannel.show(true); // 保护性：确保报错可见（CB 对无效编译器不弹面板/不打印 run banner）
      outputChannel.error(renderInvalidCompilerMessage(`${project.title} - ${target.title}`, runCompiler ? runCompiler.name : (runCompilerId || null)));
      if (runCompiler) {
        const tried = renderTriedCompilerPaths(triedCompilerPaths(runCompiler));
        if (tried) outputChannel.error(tried);
      }
      outputChannel.error(logT('Run aborted...'));
      return;
    }
  }

  // 执行参数宏展开（对齐 GetExecutionParameters → GetFullCompilerVarsSet 全集：$(TARGET_OUTPUT_FILE) 等）
  const vars = { ...envVarMap(project.envVars, target.envVars), ...cbBuiltinVars(project.basePath, target.outputFilename, target.title, target.objectOutput, project.title, project.filename, getCompiler(target.compilerId)?.masterPath ?? '') };
  const args = target.executionParameters ? expandMacros(target.executionParameters, vars) : '';
  // 环境变量（项目级 + 目标级 <Environment><Variable name value>）
  const env: Record<string, string> = {};
  for (const ev of [...project.envVars, ...target.envVars]) env[ev.name] = ev.value;

  // 库/CommandsOnly 目标：宿主程序运行（对齐 compilergcc.cpp:2091-2126）
  const tt = target.targetType;
  if (tt === TargetType.DynamicLib || tt === TargetType.StaticLib || tt === TargetType.CommandsOnly) {
    const host = target.hostApplication
      ? replaceCbMacros(target.hostApplication, { vars, customVars: project.customVariables ?? {} })
      : '';
    if (!host) {
      vscode.window.showErrorMessage(i18n.t('You must select a host application to "run" a library...'));
      return;
    }
    // 对齐 compilergcc.cpp:2046：Run host in terminal 未勾选时直接启动，不建终端
    if (!target.runHostApplicationInTerminal) {
      try {
        const child = spawn(`"${host}" ${args}`.trim(), {
          cwd: runWorkingDir(project, target, vars),
          env: Object.keys(env).length ? { ...(process.env as Record<string, string>), ...env } : process.env,
          detached: true,
          stdio: 'ignore',
          shell: true,
          windowsHide: true,
        });
        child.on('error', (err) => vscode.window.showErrorMessage(String(err.message || err)));
        child.unref();
      } catch (err) {
        vscode.window.showErrorMessage(String((err as Error).message || err));
      }
      return;
    }
    // UI 核查 N2（方案 C）：同名终端先弃后建，避免连续运行堆积同名标签
    const terminalLib = createRunTerminal(`Run: ${target.title}`, {
      cwd: runWorkingDir(project, target, vars),
      env: Object.keys(env).length ? { ...(process.env as Record<string, string>), ...env } : undefined,
    });
    terminalLib.show();
    terminalLib.sendText(`"${host}" ${args}`.trim());
    return;
  }

  const expandedOut = replaceCbMacros(target.outputFilename, { vars, customVars: project.customVariables ?? {}, basePath: project.basePath });
  const exePath = resolveExecutablePath(project.basePath, expandedOut, process.platform, isExecutableTargetType(target.targetType));
  if (!fs.existsSync(exePath)) {
    vscode.window.showErrorMessage(i18n.t('The executable does not exist — build first ({0})', path.relative(project.basePath, exePath)));
    return;
  }
  // D-13：无扩展名的产物在 Windows 下无法被 cmd.exe/CreateProcess 启动（TCC 等「-o 不补扩展名」的工具链）
  if (requiresExecutableExtensionForLaunch(exePath, process.platform)) {
    vscode.window.showErrorMessage(i18n.t('The output has no executable extension ({0}), so Windows cannot start it; add the extension to the target output file name (e.g. .exe), or keep the target option "automatic extension"', path.basename(exePath)));
    return;
  }

  // UI 核查 N2（方案 C）：同名终端先弃后建，避免连续运行堆积同名标签
  const terminal = createRunTerminal(`Run: ${target.title}`, {
    cwd: runWorkingDir(project, target, vars),
    env: Object.keys(env).length ? { ...(process.env as Record<string, string>), ...env } : undefined,
  });
  terminal.show();
  terminal.sendText(`"${exePath}" ${args}`.trim());
}

async function debug(): Promise<void> {
  const project = requireProject();
  if (!project) return;

  // 调试前自动保存
  await saveAllBeforeBuild();

  // 对齐 CB：默认活动目标，仅无选中目标时弹选择器
  const selectedTitle = getSelectedTarget(project)
    ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms))?.title
    ?? await selectTarget();

  const derived = await deriveDebugLaunchConfig(selectedTitle);
  if ('error' in derived) {
    vscode.window.showErrorMessage(derived.error);
    return;
  }
  const started = await vscode.debug.startDebugging(undefined, derived.config);
  if (!started) {
    vscode.window.showErrorMessage(i18n.t('Failed to start debugging'));
  }
}

/**
 * 推导调试启动配置（R5）—— F8 / CB 菜单 Start、F5（无 launch.json）、创建 launch.json 三处共用：
 * 活动或指定目标 → 输出可执行文件（库 / CommandsOnly 走宿主程序）→ GDB →
 * 运行目录 / 参数 / 环境 / 源搜索目录 / 远程目标。
 * 失败返回可直接展示的错误文案（调用方决定是否弹窗）。
 */
async function deriveDebugLaunchConfig(targetTitle?: string): Promise<DerivedLaunchConfig> {
  const project = activeProject;
  if (!project) return { error: i18n.t('Open a Code::Blocks project (.cbp) first') };

  const target = project.buildTargets.find((t) => t.title === targetTitle)
    ?? project.buildTargets.find((t) => t.title === getSelectedTarget(project))
    ?? project.buildTargets.find((t) => supportsCurrentPlatform(t.platforms));
  if (!target) {
    return { error: targetTitle ? i18n.t('Build target "{0}" not found', targetTitle) : i18n.t('The project has no build targets usable on the current platform') };
  }

  // 执行参数与环境变量（对齐 GetExecutionParameters + <Environment>）
  const vars = { ...envVarMap(project.envVars, target.envVars), ...cbBuiltinVars(project.basePath, target.outputFilename, target.title, target.objectOutput, project.title, project.filename, getCompiler(target.compilerId)?.masterPath ?? '') };

  // 调试目标：库/CommandsOnly 走宿主程序（对齐 run()/CB compilergcc.cpp:2091-2126），其余走可执行输出
  let program = '';
  const tt = target.targetType;
  if (tt === TargetType.DynamicLib || tt === TargetType.StaticLib || tt === TargetType.CommandsOnly) {
    const host = target.hostApplication
      ? replaceCbMacros(target.hostApplication, { vars, customVars: project.customVariables ?? {} })
      : '';
    if (!host) return { error: i18n.t('You must select a host application to "run" a library...') };
    if (!fs.existsSync(host)) return { error: i18n.t('The host program does not exist — build first ({0})', host) };
    program = host;
  } else {
    // 输出文件名宏展开 + 真实可执行路径（Windows 无扩展名输出 → 链接器追加 .exe，需回退）
    const expandedOut = replaceCbMacros(target.outputFilename, { vars, customVars: project.customVariables ?? {}, basePath: project.basePath });
    const exePath = resolveExecutablePath(project.basePath, expandedOut, process.platform, isExecutableTargetType(target.targetType));
    if (!fs.existsSync(exePath)) {
      return { error: i18n.t('The executable does not exist — build first ({0})', path.relative(project.basePath, exePath)) };
    }
    // D-13：无扩展名产物无法启动（与 Run 同一口径，给出可操作提示而不是让 GDB 报 not in executable format）
    if (requiresExecutableExtensionForLaunch(exePath, process.platform)) {
      return { error: i18n.t('The output has no executable extension ({0}), so Windows cannot start debugging; add the extension to the target "Output filename" (e.g. .exe)', path.basename(exePath)) };
    }
    program = exePath;
  }

  // 定位 GDB（codeblocks.debug.gdbPath → masterPath/bin → PATH，第五十轮 D9）
  const gdb = await locateGdb();
  if (!gdb.path) {
    return { error: i18n.t('GDB debugger not found (tried: {0}). Set the full path in the codeblocks.debug.gdbPath setting', summarizeTried(gdb.tried)) };
  }
  const argsStr = target.executionParameters ? expandMacros(target.executionParameters, vars) : '';
  const env: Record<string, string> = {};
  for (const ev of [...project.envVars, ...target.envVars]) env[ev.name] = ev.value;

  // R3/R4：工程调试器扩展配置（源目录 search_path + 远程目标 remote_debugging）
  const searchDirs = debugSearchDirs(project, vars);
  const dc = parseProjectDebuggerConfig(project.extensions);
  const mergedRemote = mergeRemoteOptions(
    dc.remote.find((r) => !r.target),
    dc.remote.find((r) => r.target === target.title),
  );
  const remoteDebugging = mergedRemote ? expandRemoteOptions(mergedRemote, vars, project) : undefined;

  return {
    config: {
      type: 'codeblocks',
      name: `Debug: ${target.title}`,
      request: 'launch',
      program,
      cwd: runWorkingDir(project, target, vars),
      gdbPath: gdb.path,
      args: splitCommandLine(argsStr),
      environment: env,
      searchDirs,
      remoteDebugging,
    },
  };
}

/** 简单命令行分词（引号感知），供 DAP launch args 使用 */
function splitCommandLine(s: string): string[] {
  if (!s.trim()) return [];
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    out.push(m[1] ?? m[2] ?? m[3]);
  }
  return out;
}

/**
 * R3：调试器源搜索目录（对齐 debuggergdb ParseSearchDirs + AddSourceDir）：
 * 工程根 + 公共顶层目录 + `<Extensions><debugger><search_path>`（支持 $(VAR) 宏）；
 * 设置 codeblocks.debug.addOtherProjectDirs 开启时追加其它已打开工程的目录（对齐 add_other_search_dirs，默认关）。
 */
function debugSearchDirs(project: Project, vars: Record<string, string>): string[] {
  let addOthers = false;
  try {
    addOthers = vscode.workspace.getConfiguration('codeblocks').get<boolean>('debug.addOtherProjectDirs', false) === true;
  } catch { addOthers = false; }
  const dc = parseProjectDebuggerConfig(project.extensions);
  const out: string[] = [];
  const add = (p: string): void => {
    const t = String(p ?? '').trim();
    if (t && !out.includes(t)) out.push(t);
  };
  add(project.basePath);
  if (project.commonTopLevelPath && project.commonTopLevelPath !== project.basePath) add(project.commonTopLevelPath);
  for (const p of dc.searchPaths) {
    add(p.includes('$') ? replaceCbMacros(p, { vars, customVars: project.customVariables ?? {}, basePath: project.basePath }) : p);
  }
  if (addOthers) {
    for (const op of openProjects) {
      if (op.filename === project.filename) continue;
      add(op.basePath);
      if (op.commonTopLevelPath && op.commonTopLevelPath !== op.basePath) add(op.commonTopLevelPath);
    }
  }
  return out;
}

/** R4：远程调试命令的宏展开（对齐 CB Prepare 中对每条命令 ReplaceMacros） */
function expandRemoteOptions(
  rd: RemoteDebuggingOptions,
  vars: Record<string, string>,
  project: Project,
): RemoteDebuggingOptions {
  const expand = (s: string): string =>
    s ? replaceCbMacros(s, { vars, customVars: project.customVariables ?? {}, basePath: project.basePath }) : s;
  return {
    ...rd,
    additionalCmds: expand(rd.additionalCmds),
    additionalCmdsBefore: expand(rd.additionalCmdsBefore),
    additionalShellCmdsAfter: expand(rd.additionalShellCmdsAfter),
    additionalShellCmdsBefore: expand(rd.additionalShellCmdsBefore),
  };
}

/**
 * 定位 GDB 可执行文件（第五十轮 D9）：
 * 优先级 codeblocks.debug.gdbPath → masterPath/bin → PATH；返回尝试过的路径便于错误提示。
 */
async function locateGdb(): Promise<{ path?: string; tried: string[] }> {
  const cfg = vscode.workspace.getConfiguration('codeblocks');
  const tried: string[] = [];
  const found = resolveGdbPath({
    settingPath: cfg.get<string>('debug.gdbPath', ''),
    masterPath: cfg.get<string>('masterPath', ''),
    pathEnv: process.env.PATH ?? '',
    platform: process.platform,
    exists: (p) => { tried.push(p); return fs.existsSync(p); },
  });
  return { path: found, tried };
}

/** 错误提示用：截断尝试路径列表 */
function summarizeTried(tried: string[]): string {
  const head = tried.slice(0, 5).join(i18n.t(', '));
  return tried.length > 5 ? i18n.t('{0} and {1} other location(s)', head, tried.length) : head;
}

/** .ld / .xm 语法高亮的 token 颜色规则（对齐 hightlight-demo 的 Dark+ 配色；scope 后缀唯一，仅命中这两类文件） */
const LD_XM_TOKEN_RULES: { scope: string; settings: { foreground?: string; fontStyle?: string } }[] = [
  // === ld 链接脚本 ===
  { scope: 'keyword.control.directive.ld', settings: { foreground: '#C586C0' } },
  { scope: 'string.quoted.double.ld', settings: { foreground: '#CE9178' } },
  { scope: 'keyword.control.ld', settings: { foreground: '#C586C0' } },
  { scope: 'support.function.ld', settings: { foreground: '#DCDCAA' } },
  { scope: 'storage.modifier.ld', settings: { foreground: '#C586C0' } },
  { scope: 'storage.modifier.region-attr.ld', settings: { foreground: '#4EC9B0' } },
  { scope: 'support.type.ld', settings: { foreground: '#9CDCFE' } },
  { scope: 'constant.language.macro.ld', settings: { foreground: '#9CDCFE' } },
  { scope: 'variable.other.ld', settings: { foreground: '#4FC1FF' } },
  { scope: 'entity.name.function.ld', settings: { foreground: '#DCDCAA' } },
  { scope: 'entity.name.section.ld', settings: { foreground: '#B5CEA8' } },
  { scope: 'constant.numeric.hex.ld', settings: { foreground: '#B5CEA8' } },
  { scope: 'constant.numeric.decimal.ld', settings: { foreground: '#B5CEA8' } },
  { scope: 'keyword.operator.ld', settings: { foreground: '#D4D4D4' } },
  { scope: 'keyword.operator.assignment.ld', settings: { foreground: '#FF79C6' } },
  { scope: 'punctuation.separator.comma.ld', settings: { foreground: '#FF8C00' } },
  { scope: 'punctuation.terminator.statement.ld', settings: { foreground: '#FF5555' } },
  { scope: 'punctuation.separator.colon.ld', settings: { foreground: '#D4D4D4' } },
  // === xm 配置脚本 ===
  { scope: 'keyword.control.directive.xm', settings: { foreground: '#C586C0' } },
  { scope: 'keyword.control.xm', settings: { foreground: '#C586C0' } },
  { scope: 'storage.type.xm', settings: { foreground: '#4FC1FF' } },
  { scope: 'variable.other.constant.xm', settings: { foreground: '#9CDCFE' } },
  { scope: 'constant.other.mac-address.xm', settings: { foreground: '#DCDCAA' } },
  { scope: 'constant.numeric.hex.xm', settings: { foreground: '#B5CEA8' } },
  { scope: 'constant.numeric.decimal.xm', settings: { foreground: '#B5CEA8' } },
  { scope: 'keyword.operator.xm', settings: { foreground: '#D4D4D4' } },
  { scope: 'punctuation.separator.comma.xm', settings: { foreground: '#FF8C00' } },
  { scope: 'punctuation.terminator.statement.xm', settings: { foreground: '#FF5555' } },
  { scope: 'punctuation.definition.string.begin.xm', settings: { foreground: '#CE9178' } },
  { scope: 'punctuation.definition.string.end.xm', settings: { foreground: '#CE9178' } },
  { scope: 'string.quoted.double.xm', settings: { foreground: '#D4D4D4' } },
];

/** 安装/激活时自动把 .ld/.xm 的 token 颜色规则合并写入用户 settings.json（幂等，不覆盖用户其他规则） */
async function applyTokenColorCustomizations(): Promise<void> {
  const KEY = 'editor.tokenColorCustomizations';
  const cfg = vscode.workspace.getConfiguration();
  const inspect = cfg.inspect<{ textMateRules?: unknown[] }>(KEY);
  const current = (inspect?.globalValue ?? {}) as { textMateRules?: unknown[] };
  const currentRules: unknown[] = Array.isArray(current?.textMateRules) ? current.textMateRules : [];
  // 判定一条规则是否属于 ld/xm（scope 含 .ld/.xm 后缀或 source.ld/source.xm 前缀）
  const isLdXmRule = (r: unknown): boolean => {
    const s = (r as { scope?: string })?.scope ?? '';
    return /\.ld\b|\.xm\b|source\.ld|source\.xm/.test(s);
  };
  const kept = currentRules.filter((r) => !isLdXmRule(r));
  const merged = [...kept, ...LD_XM_TOKEN_RULES];
  if (JSON.stringify(merged) !== JSON.stringify(currentRules)) {
    await cfg.update(KEY, { ...current, textMateRules: merged }, vscode.ConfigurationTarget.Global);
  }
  // 清除旧版本写入的 [xm]/[ld] 括号配对关闭（已改用标准 bracket scope，无需关闭）
  for (const lang of ['xm', 'ld']) {
    const langCfg = vscode.workspace.getConfiguration(`[${lang}]`);
    if (langCfg.inspect<unknown>('editor.bracketPairColorization')?.globalValue !== undefined) {
      await langCfg.update('editor.bracketPairColorization', undefined, vscode.ConfigurationTarget.Global);
    }
  }
}

export function deactivate(): void {
  // G2：关闭/重载窗口/禁用扩展时，终止进行中的构建——与「停止构建」同一语义
  // （cancel 置位 + taskkill /T /F 杀 cmd.exe→gcc→cc1/as/ld 整棵进程树），
  // 避免扩展宿主退出后遗留孤儿编译进程/未受控的半成品产物。无构建时为空操作。
  currentBuildCancel?.cancel();
  clangdRestart.cancel();
  clangdExternalRefresh?.cancel();
  clangdExternalRefresh = undefined;
  pendingClangdExternalRefresh = false;
  recentLocalSaves.clear();
  lastFocusClangdRefreshAt = 0;
  lastSelfClangdConfigWriteAt = 0;
  if (headerMacroContextRefreshTimer) {
    clearTimeout(headerMacroContextRefreshTimer);
    headerMacroContextRefreshTimer = undefined;
  }
  macroNavigationGeneration++;
  macroNavigationIndex.clear();
  lastHeaderMacroContextFingerprint = '';
  headerMacroContextChanged = false;
  disposeClangdFileWatchers();
  inactiveRegionsWatcher?.dispose();
  inactiveRegionsWatcher = undefined;
  projectSearch?.dispose();
  projectSearch = undefined;
  // 外部修改检测的去抖计时器不属于 context.subscriptions，需要显式清掉：
  // 扩展被禁用但宿主未退出时，残留计时器会回调已失效的 vscode API。
  for (const timer of externalChangeTimers.values()) clearTimeout(timer);
  externalChangeTimers.clear();
  pendingExternalChanges.clear();
  externalChangeRunning = false;
  if (outputChannel) outputChannel.dispose();
  if (diagnosticCollection) diagnosticCollection.dispose();
  // 未到期的 clangd 重启重试：扩展停用后不得再回调（放在资源销毁之后，保持既有销毁顺序不变）
  clearClangdRestartRetry();
}
