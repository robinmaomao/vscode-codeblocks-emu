// 共享 vscode 模块 mock：在无 VS Code 宿主环境下加载 dist 产物（面板渲染、provider 单测等）。
// 用法：
//   const { installVscodeMock } = require('./vscodeMock');
//   const mock = installVscodeMock();            // 之后 require('../../dist/...') 即可
//   ...new SomePanel(...); mock.lastWebviewHtml   // 捕获面板 HTML
//   mock.restore();
// 设计要点：
//  - 显式实现常用 API（Uri/EventEmitter/Disposable/TreeItem/WebviewPanel…），未知成员用 Proxy 兜底返回空函数/空类，
//    避免 dist 在 import 阶段就因缺接口崩溃（与 test-bundle-packaging 的 B5 兜底策略一致）。
//  - WebviewPanel 工厂可自定义（captureWebviews=false 时返回通用 stub）。
const Module = require('module');

const noop = () => undefined;

class Disposable {
  dispose() {}
  static from() { return new Disposable(); }
}

class EventEmitter {
  constructor() { this.listeners = []; }
  get event() { return (listener) => { this.listeners.push(listener); return new Disposable(); }; }
  fire(value) { for (const l of [...this.listeners]) l(value); }
  dispose() { this.listeners = []; }
}

class Uri {
  constructor(scheme, fsPath) { this.scheme = scheme; this.fsPath = fsPath; this.path = String(fsPath).replace(/\\/g, '/'); }
  toString() { return `${this.scheme}:${this.path}`; }
  static file(p) { return new Uri('file', p); }
  static parse(s) { return new Uri('file', String(s).replace(/^file:\/?/, '')); }
  static joinPath(base, ...parts) {
    const sep = base.fsPath.includes('\\') ? '\\' : '/';
    return new Uri(base.scheme, [base.fsPath.replace(/[\\/]$/, ''), ...parts].join(sep));
  }
}

class TreeItem {
  constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; }
}

class ThemeIcon { constructor(id) { this.id = id; } }
class ThemeColor { constructor(id) { this.id = id; } }
const QuickPickItemKind = { Separator: -1, Default: 0 };
class MarkdownString { constructor(value) { this.value = value; } appendText(t) { this.value += t; return this; } appendMarkdown(t) { this.value += t; return this; } appendCodeblock(t, lang) { this.value += '```' + (lang || '') + '\n' + t + '\n```'; return this; } }
class ShellExecution { constructor(command, options) { this.command = command; this.options = options; } }

/** vscode.RelativePattern：base 可以是 Uri、workspace folder 或路径字符串 */
class RelativePattern {
  constructor(base, pattern) {
    this.baseUri = base && base.uri ? base.uri : base;
    this.base = base && base.uri ? base.uri.fsPath : (base && base.fsPath) || String(base ?? '');
    this.pattern = pattern;
  }
  toString() { return `${this.base}/${this.pattern}`; }
}
class Task {
  constructor(definition, scope, name, source, execution, problemMatchers) {
    Object.assign(this, { definition, scope, name, source, execution, problemMatchers });
  }
}
const TaskScope = { Global: 1, Workspace: 2, Folder: 3 };
const TaskGroup = { Build: { id: 'build' }, Test: { id: 'test' }, Clean: { id: 'clean' }, Rebuild: { id: 'rebuild' } };
const TaskRevealKind = { Always: 1, Silent: 2, Never: 3 };
const TaskPanelKind = { Shared: 1, Dedicated: 2, New: 3 };

class Position { constructor(line, character) { this.line = line; this.character = character; } }
class Range { constructor(a, b, c, d) { Object.assign(this, typeof a === 'number' ? { start: new Position(a, b), end: new Position(c, d) } : { start: a, end: b }); } }
class Location { constructor(uri, range) { this.uri = uri; this.range = range; } }
class Diagnostic {
  constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; }
}

const stubs = new Map();

/** 未显式实现的名字：返回「可 new、可调用」的兜底桩（缓存，保证同一名字恒等） */
function fallback(name) {
  if (!stubs.has(name)) {
    const fn = function (...args) { this.__args = args; };
    fn.prototype.dispose = () => undefined;
    stubs.set(name, fn);
  }
  return stubs.get(name);
}

function createVscodeMock(opts = {}) {
  const webviews = [];
  const channels = [];
  const warnings = [];
  const infos = [];
  const configStore = { ...(opts.config || {}) };
  /** `inspect()` 的显式值覆盖：`codeblocks.parallelJobs` → { globalValue, workspaceValue, workspaceFolderValue } */
  const inspectStore = { ...(opts.inspect || {}) };
  /** `update()` 调用记录（供设置迁移回归） */
  const configUpdates = [];
  const fileWatchers = [];
  /** findFiles 调用记录（含 include/exclude/maxResults），用于"事件不再触发全量扫描"回归 */
  const findFilesCalls = [];
  /** 状态栏项（createStatusBarItem 返回值，文本可变，供断言） */
  const statusBarItems = [];
  /** onDidChangeConfiguration 监听器（供 emitConfigChange 派发设置变更事件） */
  const configChangeListeners = [];
  /** vscode.extensions.onDidChange 监听器（供 emitExtensionsChange 派发安装/启用状态变化） */
  const extensionChangeListeners = [];
  /** vscode.window.onDidChangeWindowState 监听器（供 emitWindowState 派发焦点变化） */
  const windowStateListeners = [];
  /** 模拟已安装扩展：id → 扩展对象（默认空；clangd 扩展检测回归用） */
  const installedExtensions = new Map();
  /** 命令处理器注册表：commandId → 处理器数组（供测试直接调用） */
  const commandHandlers = new Map();
  /** 集成终端列表（createTerminal 记录；同名终端回收断言用） */
  const terminals = [];
  /** 已执行任务（executeTask 记录；任务化编译回归用） */
  const taskExecutions = [];
  const taskEndListeners = [];
  const debugStarts = [];

  const makeWebview = (kind, title, column, options) => {
    const msgListeners = [];
    const disposeListeners = [];
    const html = { value: '' };
    const webview = {
      options,
      asWebviewUri: (uri) => uri,
      cspSource: 'vscode-webview://mock',
      get html() { return html.value; },
      set html(v) { html.value = v; },
      postMessage: (m) => { webview.posted.push(m); return Promise.resolve(true); },
      posted: [],
      onDidReceiveMessage: (listener, thisArg) => { msgListeners.push(thisArg ? listener.bind(thisArg) : listener); return new Disposable(); },
      __emit: (m) => msgListeners.forEach((l) => l(m)),
    };
    const panel = {
      kind, title, viewColumn: column, webview,
      visible: true, active: true,
      reveal() {}, hide() {},
      dispose() {
        // 对齐真实 VS Code：onDidDispose 只触发一次（面板内部 dispose() 会再次调用 panel.dispose()，无守卫会无限递归）
        if (panel.__disposed) return;
        panel.__disposed = true;
        disposeListeners.forEach((l) => l());
      },
      onDidDispose: (listener) => { disposeListeners.push(listener); return new Disposable(); },
      onDidChangeViewState: () => new Disposable(),
      iconPath: undefined,
    };
    webviews.push(panel);
    return panel;
  };

  const vscode = {
    version: '1.102.0',
    Uri,
    Position,
    Range,
    Location,
    Diagnostic,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    TreeItem,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ThemeIcon,
    QuickPickItemKind,
    ThemeColor,
    MarkdownString,
    EventEmitter,
    Disposable,
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    // 符号/补全类别枚举（symbolTreeProvider 等按值分组，需与真实 API 数值一致）
    CompletionItemKind: {
      Text: 0, Method: 1, Function: 2, Constructor: 3, Field: 4, Variable: 5, Class: 6, Interface: 7,
      Module: 8, Property: 9, Unit: 10, Value: 11, Enum: 12, Keyword: 13, Snippet: 14, Color: 15,
      File: 16, Reference: 17, Folder: 18, EnumMember: 19, Constant: 20, Struct: 21, Event: 22,
      Operator: 23, TypeParameter: 24,
    },
    SymbolKind: {
      File: 0, Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Property: 6, Field: 7,
      Constructor: 8, Enum: 9, Interface: 10, Function: 11, Variable: 12, Constant: 13, String: 14,
      Number: 15, Boolean: 16, Array: 17, Object: 18, Key: 19, Null: 20, EnumMember: 21, Struct: 22,
      Event: 23, Operator: 24, TypeParameter: 25,
    },
    CompletionItem: class { constructor(label, kind) { this.label = label; this.kind = kind; } },
    CodeAction: class { constructor(title, kind) { this.title = title; this.kind = kind; } },
    CodeActionKind: { QuickFix: 'quickfix', Refactor: 'refactor' },
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
    EndOfLine: { LF: 1, CRLF: 2 },
    ExtensionMode: { Production: 1, Development: 2, Test: 3 },
    extensions: {
      getExtension: (id) => installedExtensions.get(id),
      all: [],
      onDidChange: (listener) => {
        extensionChangeListeners.push(listener);
        return new Disposable();
      },
    },
    env: {
      appName: 'Visual Studio Code',
      appHost: 'desktop',
      /** VS Code 显示语言（`opts.language` 可覆盖；默认 zh-cn 与存量中文断言一致，见 docs/dev/i18n.md） */
      language: opts.language || 'zh-cn',
      machineId: 'mock-machine',
      sessionId: 'mock-session',
      clipboard: { writeText: () => Promise.resolve() },
      openExternal: () => Promise.resolve(true),
    },
    workspace: {
      name: 'mock-workspace',
      isTrusted: true,
      workspaceFolders: undefined,
      getConfiguration: (section) => ({
        get: (key, def) => {
          const full = section ? `${section}.${key}` : key;
          return full in configStore ? configStore[full] : def;
        },
        inspect: (key) => {
          const full = section ? `${section}.${key}` : key;
          return full in inspectStore ? inspectStore[full] : { key, defaultValue: configStore[full] };
        },
        update: (key, value, target) => {
          configUpdates.push({ key: section ? `${section}.${key}` : key, value, target });
          return Promise.resolve();
        },
        has: (key) => (section ? `${section}.${key}` : key) in configStore,
      }),
      onDidChangeConfiguration: (listener) => { configChangeListeners.push(listener); return new Disposable(); },
      onWillSaveTextDocument: () => new Disposable(),
      onDidSaveTextDocument: () => new Disposable(),
      onDidOpenTextDocument: () => new Disposable(),
      onDidCloseTextDocument: () => new Disposable(),
      onDidChangeTextDocument: () => new Disposable(),
      onDidChangeWorkspaceFolders: () => new Disposable(),
      createFileSystemWatcher: (pattern) => {
        const handlers = { create: [], change: [], delete: [] };
        const w = {
          pattern,
          disposed: false,
          onDidChange: (l) => { handlers.change.push(l); return new Disposable(); },
          onDidCreate: (l) => { handlers.create.push(l); return new Disposable(); },
          onDidDelete: (l) => { handlers.delete.push(l); return new Disposable(); },
          dispose() { w.disposed = true; },
          /** 测试用：触发对应事件（kind: create | change | delete）；已销毁的 watcher 不再派发 */
          __emit: (kind, uri) => { if (!w.disposed) handlers[kind].forEach((l) => l(uri)); },
        };
        fileWatchers.push(w);
        return w;
      },
      openTextDocument: (p) => Promise.resolve({ uri: typeof p === 'string' ? Uri.file(p) : p, getText: () => '' }),
      applyEdit: () => Promise.resolve(true),
      asRelativePath: (p) => String(p && p.fsPath ? p.fsPath : p),
      findFiles: (include, exclude, maxResults) => {
        findFilesCalls.push({ include, exclude, maxResults });
        const raw = typeof opts.findFilesResult === 'function'
          ? opts.findFilesResult(include, exclude)
          : opts.findFilesResult;
        const list = (raw || []).filter((p) => {
          // 尊重调用方 exclude 的重目录（模拟 ripgrep 剪枝）：供"扫描降本"回归断言使用
          if (typeof p !== 'string' || !exclude) return true;
          const parts = p.replace(/\\/g, '/').split('/');
          return !parts.some((seg) => /^(node_modules|Output|obj|bin|\.git)$/.test(seg));
        });
        return Promise.resolve(list.map((p) => Uri.file(p)));
      },
      fs: {
        readFile: () => Promise.resolve(Buffer.from('')),
        writeFile: () => Promise.resolve(),
        stat: () => Promise.resolve({ type: 1, size: 0, mtime: 0 }),
        delete: () => Promise.resolve(),
        createDirectory: () => Promise.resolve(),
      },
    },
    window: {
      activeTextEditor: undefined,
      visibleTextEditors: [],
      terminals,
      createWebviewPanel: (kind, title, column, options) => (opts.captureWebviews === false ? fallback('WebviewPanel')() : makeWebview(kind, title, column, options)),
      createOutputChannel: (name) => {
        const ch = { name, lines: [], append: (t) => ch.lines.push(t), appendLine: (t) => ch.lines.push(t), replace: () => {}, clear: () => { ch.lines = []; }, show: () => {}, hide: () => {}, dispose: () => {}, log: noop, warn: noop, error: noop, debug: noop, trace: noop, info: noop };
        channels.push(ch);
        return ch;
      },
      createStatusBarItem: () => {
        const item = { text: '', tooltip: '', command: undefined, color: undefined, backgroundColor: undefined, shown: false, show() { this.shown = true; }, hide() { this.shown = false; }, dispose: noop };
        statusBarItems.push(item);
        return item;
      },
      createTreeView: () => ({ onDidChangeVisibility: () => new Disposable(), onDidChangeSelection: () => new Disposable(), reveal: () => Promise.resolve(), dispose: noop, badge: undefined }),
      createTerminal: (options) => {
        const term = {
          name: options?.name ?? 'mock-terminal',
          sendText: noop,
          show: noop,
          hide: noop,
          processId: Promise.resolve(0),
          dispose: () => {
            const i = terminals.indexOf(term);
            if (i >= 0) terminals.splice(i, 1);
          },
        };
        terminals.push(term);
        return term;
      },
      createTextEditorDecorationType: () => ({ dispose: noop, key: 'mock' }),
      createQuickPick: () => ({ items: [], selectedItems: [], value: '', placeholder: '', title: '', activeItems: [], ignoreFocusOut: false, onDidChangeValue: () => new Disposable(), onDidChangeSelection: () => new Disposable(), onDidAccept: () => new Disposable(), onDidHide: () => new Disposable(), show: noop, hide: noop, dispose: noop }),
      createInputBox: () => ({ value: '', placeholder: '', title: '', onDidChangeValue: () => new Disposable(), onDidAccept: () => new Disposable(), onDidHide: () => new Disposable(), show: noop, hide: noop, dispose: noop }),
      showInformationMessage: (m) => { infos.push(m); return Promise.resolve(undefined); },
      showWarningMessage: (m) => { warnings.push(m); return Promise.resolve(undefined); },
      showErrorMessage: (m) => { warnings.push(m); return Promise.resolve(undefined); },
      showQuickPick: () => Promise.resolve(undefined),
      showInputBox: () => Promise.resolve(undefined),
      showOpenDialog: () => Promise.resolve(undefined),
      showSaveDialog: () => Promise.resolve(undefined),
      showTextDocument: (doc) => Promise.resolve({ document: typeof doc === 'string' ? { uri: Uri.file(doc), getText: () => '' } : doc, revealRange: noop, selection: undefined }),
      withProgress: (_o, task) => Promise.resolve(task({ report: noop }, { isCancellationRequested: false, onCancellationRequested: () => new Disposable() })),
      onDidChangeActiveTextEditor: () => new Disposable(),
      onDidChangeVisibleTextEditors: () => new Disposable(),
      onDidChangeTextEditorSelection: () => new Disposable(),
      onDidChangeWindowState: (listener) => { windowStateListeners.push(listener); return new Disposable(); },
      registerWebviewPanelSerializer: () => new Disposable(),
      registerWebviewViewProvider: () => new Disposable(),
      tabGroups: { all: [], close: () => Promise.resolve(true), onDidChangeTabs: () => new Disposable() },
      createWebviewPanelSerializer: () => new Disposable(),
    },
    commands: {
      registerCommand: (id, handler) => {
        if (!commandHandlers.has(id)) commandHandlers.set(id, []);
        commandHandlers.get(id).push(handler);
        return new Disposable();
      },
      registerTextEditorCommand: () => new Disposable(),
      executeCommand: () => Promise.resolve(undefined),
      getCommands: () => Promise.resolve([...commandHandlers.keys()]),
    },
    languages: {
      createDiagnosticCollection: (name) => { const c = { name, map: new Map(), set: (uri, diags) => c.map.set(uri, diags), delete: (uri) => c.map.delete(uri), clear: () => c.map.clear(), dispose: noop, forEach: (cb) => c.map.forEach(cb), get: (uri) => c.map.get(uri) }; return c; },
      registerCompletionItemProvider: () => new Disposable(),
      registerHoverProvider: () => new Disposable(),
      registerDefinitionProvider: () => new Disposable(),
      registerDocumentSymbolProvider: () => new Disposable(),
      registerCodeLensProvider: () => new Disposable(),
      onDidChangeDiagnostics: () => new Disposable(),
      getDiagnostics: () => [],
    },
    debug: {
      registerDebugAdapterDescriptorFactory: () => new Disposable(),
      registerDebugConfigurationProvider: () => new Disposable(),
      registerDebugAdapterTrackerFactory: () => new Disposable(),
      startDebugging: (folder, config) => { debugStarts.push({ folder, config }); return Promise.resolve(true); },
      stopDebugging: () => Promise.resolve(),
      activeDebugSession: undefined,
      breakpoints: [],
      addBreakpoints: () => {}, removeBreakpoints: () => {}, onDidChangeBreakpoints: () => new Disposable(),
      onDidStartDebugSession: () => new Disposable(), onDidTerminateDebugSession: () => new Disposable(),
      onDidReceiveDebugSessionCustomEvent: () => new Disposable(),
    },
    Task,
    ShellExecution,
    RelativePattern,
    TaskScope,
    TaskGroup,
    TaskRevealKind,
    TaskPanelKind,
    tasks: {
      Task,
      ShellExecution,
      TaskScope,
      TaskGroup,
      TaskRevealKind,
      TaskPanelKind,
      TaskRevealKind,
      TaskPanelKind,
      registerTaskProvider: () => new Disposable(),
      fetchTasks: () => Promise.resolve(taskExecutions.map((t) => t.task)),
      executeTask: (task) => {
        const execution = { task, terminate: noop };
        taskExecutions.push(execution);
        return Promise.resolve(execution);
      },
      onDidEndTaskProcess: (listener) => {
        taskEndListeners.push(listener);
        return new Disposable(() => {
          const i = taskEndListeners.indexOf(listener);
          if (i >= 0) taskEndListeners.splice(i, 1);
        });
      },
    },
    extensions_: undefined,
    comments: { createCommentController: () => ({ dispose: noop, createCommentThread: () => ({ dispose: noop, replies: [] }), commentingRangeProvider: undefined, options: {} }) },
    notebooks: { registerNotebookSerializer: () => new Disposable() },
    authentication: { getSession: () => Promise.resolve(undefined) },
    l10n: { t: (s, ...args) => String(s).replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) },
  };

  // 未知成员兜底（读取时返回空函数，避免 import 阶段 TypeError）
  const proxied = new Proxy(vscode, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'string') return fallback(prop);
      return undefined;
    },
  });

  return {
    vscode: proxied, webviews, channels, warnings, infos, configStore, configUpdates, fileWatchers, commandHandlers, findFilesCalls, statusBarItems, taskExecutions, debugStarts,
    /** 测试用：派发任务结束事件（exitCode 0 触发“编译后询问运行”路径） */
    emitTaskEnd(execution, exitCode) {
      for (const l of [...taskEndListeners]) l({ execution, exitCode });
    },
    /** 测试用：向 .cbp 监视器派发事件（kind: create | change | delete） */
    emitFileEvent(kind, fsPath) {
      const target = fileWatchers.find((w) => String(w.pattern || '').includes('.cbp'));
      if (!target) throw new Error('未注册 .cbp 文件监视器');
      target.__emit(kind, Uri.file(fsPath));
    },
    /** 测试用：派发窗口焦点变化（外部修改检测的"应用激活时检查"路径） */
    emitWindowState(focused) {
      for (const l of [...windowStateListeners]) l({ focused });
    },
    /**
     * 测试用：派发设置变更事件。affectsConfiguration 语义与 VS Code 一致——
     * 变更键自身、其子键（`key.x`）以及其父节（`parent` 命中 `parent.key`）都算命中。
     */
    emitConfigChange(...keys) {
      for (const key of keys) {
        const event = {
          affectsConfiguration: (section) => section === key
            || section.startsWith(`${key}.`)
            || key.startsWith(`${section}.`),
        };
        for (const l of [...configChangeListeners]) l(event);
      }
    },
    /** 测试用：设置/清除“已安装扩展”（传 null/undefined 表示卸载） */
    setInstalledExtension(id, ext) {
      if (ext === undefined || ext === null) installedExtensions.delete(id);
      else installedExtensions.set(id, ext);
    },
    /** 测试用：派发扩展安装/启用状态变化（vscode.extensions.onDidChange） */
    emitExtensionsChange() {
      for (const l of [...extensionChangeListeners]) l();
    },
  };
}

let installed = null;

/**
 * 装载 mock：拦截 require('vscode')。
 * @param {object} [opts] { config: {..}, captureWebviews: boolean, language: string }
 *   language 覆盖 VS Code 显示语言（`vscode.env.language`，默认 `zh-cn`——存量断言按中文态编写）
 */
function installVscodeMock(opts = {}) {
  const mock = createVscodeMock(opts);
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return mock.vscode;
    return origLoad(request, parent, isMain);
  };
  mock.restore = () => { Module._load = origLoad; if (installed === mock) installed = null; };
  installed = mock;
  return mock;
}

function currentMock() { return installed; }

module.exports = { installVscodeMock, createVscodeMock, currentMock, Uri, EventEmitter, Disposable, TreeItem, RelativePattern };
