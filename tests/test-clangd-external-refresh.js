// clangd 外部改动刷新回归：
//  1) 纯逻辑：扩展名判定 / 刷新真值表 / 本地保存时间窗 / 去抖合并；
//  2) 激活级：工作区 C/C++ watcher → 对打开的 C/C++ 文档发送 textDocument/didSave；
//     本地保存/开关/clangd 状态/无打开文件时跳过；手动命令始终可用。
//
// 背景（clangd 23.1.3 实测）：外部改写头文件后 workspace/didChangeWatchedFiles 不会重跑已打开文件诊断，
// 只有 textDocument/didSave（onDocumentDidSave → reparseOpenFilesIfNeeded）能让诊断更新。
const fs = require('fs');
const os = require('os');
const path = require('path');

// 安全：把 LOCALAPPDATA / XDG_CONFIG_HOME 指到临时目录，clangdUserConfigPath() 不会触碰真实用户配置
const envTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-clangd-ext-refresh-env-'));
process.env.LOCALAPPDATA = path.join(envTmp, 'LocalAppData');
process.env.XDG_CONFIG_HOME = path.join(envTmp, 'config');

const {
  CLANGD_EXTERNAL_REFRESH_DEBOUNCE_MS,
  CLANGD_EXTERNAL_REFRESH_SAVE_GRACE_MS,
  CLANGD_FOCUS_REFRESH_MIN_INTERVAL_MS,
  CLANGD_SELF_CONFIG_WRITE_GRACE_MS,
  CPP_FILE_WATCH_GLOB,
  RecentSaveTracker,
  createExternalRefreshScheduler,
  isCppSourceFile,
  isRecentSelfClangdConfigWrite,
  shouldRefreshClangdForExternalChange,
  shouldRefreshClangdOnFocus,
} = require('../dist/tools/clangdExternalRefresh.js');
const { shouldRestartClangdForConfigChange } = require('../dist/tools/clangdRestart.js');
const { activate } = require('./_harness/extensionActivation');

let pass = 0;
let fail = 0;
function check(name, cond, got, want) {
  if (cond) { pass++; console.log('OK   ' + name); }
  else {
    fail++;
    console.log(`FAIL ${name}  got=${JSON.stringify(got)}${want !== undefined ? ' want=' + JSON.stringify(want) : ''}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, timeoutMs = 3000, stepMs = 25) {
  const t0 = Date.now();
  for (;;) {
    let ok = false;
    try { ok = cond(); } catch { ok = false; }
    if (ok) return true;
    if (Date.now() - t0 > timeoutMs) return false;
    await sleep(stepMs);
  }
}

/** 可推进的假时钟（去抖合并测试） */
function fakeTimers() {
  let now = 0;
  const timers = new Map();
  let seq = 0;
  return {
    now: () => now,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: now + Math.max(0, ms), fn }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let nextId = null;
        let nextAt = Infinity;
        for (const [id, t] of timers) {
          if (t.at <= target && t.at < nextAt) { nextAt = t.at; nextId = id; }
        }
        if (nextId === null) break;
        const t = timers.get(nextId);
        timers.delete(nextId);
        now = t.at;
        t.fn();
      }
      now = target;
    },
    pending: () => timers.size,
  };
}

(async () => {
  // ---------- 1) 扩展名判定 ----------
  const yes = ['a.c', 'a.C', 'a.h', 'a.H', 'a.cc', 'a.cpp', 'a.cxx', 'a.c++', 'a.hh', 'a.hpp', 'a.hxx',
    'a.h++', 'a.ipp', 'a.inl', 'a.tpp', 'a.tcc', 'a.ixx', 'a.cppm', 'a.mpp', 'a.inc', 'a.ino', 'a.cu', 'a.cuh',
    'a.m', 'a.mm', 'C:\\dir.with.dots\\x.HPP', '/tmp/x.C'];
  const no = ['a.o', 'a.obj', 'a.cbp', 'a.workspace', 'a.md', 'a.txt', 'Makefile', 'main', 'a.c.', '.c'];
  check('C/C++ 扩展名全部命中', yes.every((f) => isCppSourceFile(f)), yes.filter((f) => !isCppSourceFile(f)));
  check('非 C/C++ 扩展名全部排除', no.every((f) => !isCppSourceFile(f)), no.filter((f) => isCppSourceFile(f)));

  // ---------- 2) 刷新真值表 ----------
  const base = { enabled: true, clangdRunning: true, openCppFileCount: 1, fileIsOpen: false, savedLocallyRecently: false };
  check('非打开文件的外部改动 → 刷新', shouldRefreshClangdForExternalChange(base) === true);
  check('已打开文件、非本地保存（外部改写/自动重载）→ 刷新', shouldRefreshClangdForExternalChange({ ...base, fileIsOpen: true }) === true);
  check('已打开文件、刚本地保存 → 跳过（clangd 已有自己的 didSave）', shouldRefreshClangdForExternalChange({ ...base, fileIsOpen: true, savedLocallyRecently: true }) === false);
  check('自动刷新关闭 → 跳过', shouldRefreshClangdForExternalChange({ ...base, enabled: false }) === false);
  check('clangd 未运行 → 跳过', shouldRefreshClangdForExternalChange({ ...base, clangdRunning: false }) === false);
  check('没有打开的 C/C++ 文件 → 跳过', shouldRefreshClangdForExternalChange({ ...base, openCppFileCount: 0 }) === false);

  // ---------- 3) 本地保存时间窗 ----------
  let now = 1000;
  const saves = new RecentSaveTracker(CLANGD_EXTERNAL_REFRESH_SAVE_GRACE_MS, () => now);
  saves.markSaved('c:/p/a.h');
  check('保存后宽限窗口内命中', saves.wasSavedRecently('c:/p/a.h') === true);
  now += CLANGD_EXTERNAL_REFRESH_SAVE_GRACE_MS + 1;
  check('超过宽限窗口后失效', saves.wasSavedRecently('c:/p/a.h') === false);
  check('未保存过的路径不命中', saves.wasSavedRecently('c:/p/b.h') === false);
  saves.markSaved('c:/p/a.h');
  saves.clear();
  check('clear 后不命中', saves.wasSavedRecently('c:/p/a.h') === false);

  // ---------- 4) 去抖合并（去抖窗口内多次请求只执行一次） ----------
  const clock = fakeTimers();
  let runs = 0;
  const sched = createExternalRefreshScheduler(() => { runs++; }, {
    debounceMs: CLANGD_EXTERNAL_REFRESH_DEBOUNCE_MS,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  sched.request();
  sched.request();
  sched.request();
  clock.advance(CLANGD_EXTERNAL_REFRESH_DEBOUNCE_MS - 1);
  check('去抖窗口内不执行', runs === 0 && clock.pending() === 1, { runs, pending: clock.pending() });
  clock.advance(1);
  check('去抖窗口结束合并执行一次', runs === 1, runs);
  sched.cancel();
  sched.request();
  sched.cancel();
  clock.advance(CLANGD_EXTERNAL_REFRESH_DEBOUNCE_MS);
  check('cancel 后不再执行', runs === 1, runs);

  // ---------- 4b) 焦点兜底 / watcher glob / 配置重启判定 ----------
  check('focus 首次（lastAt=0）→ 刷新', shouldRefreshClangdOnFocus(CLANGD_FOCUS_REFRESH_MIN_INTERVAL_MS, 0) === true);
  check('focus 间隔内 → 跳过', shouldRefreshClangdOnFocus(10000 + 999, 10000) === false);
  check('focus 达到最小间隔 → 刷新', shouldRefreshClangdOnFocus(20000, 10000) === true);
  check('focus 时钟回拨 → 跳过', shouldRefreshClangdOnFocus(9000, 10000) === false);
  const globExts = new Set(CPP_FILE_WATCH_GLOB.slice(CPP_FILE_WATCH_GLOB.indexOf('{') + 1, -1).split(','));
  check('watcher glob 覆盖常用扩展名', ['c', 'cpp', 'h', 'hpp', 'cuh', 'mm'].every((e) => globExts.has(e)), [...globExts]);
  check('watcher glob 覆盖大写变体（Linux 大小写敏感）', CPP_FILE_WATCH_GLOB.includes('HPP') && CPP_FILE_WATCH_GLOB.includes('CXX'), CPP_FILE_WATCH_GLOB);
  check('watcher glob 为递归 glob', CPP_FILE_WATCH_GLOB.startsWith('**/*.{') && CPP_FILE_WATCH_GLOB.endsWith('}'), CPP_FILE_WATCH_GLOB);

  const cfgBase = { configWritten: true, restartOnConfigChange: true, fromSessionRestore: false, hasConsumer: true };
  check('配置实际写入 → 重启', shouldRestartClangdForConfigChange(cfgBase) === true);
  check('配置未写入 → 不重启', shouldRestartClangdForConfigChange({ ...cfgBase, configWritten: false }) === false);
  check('restartOnConfigChange=false → 不重启', shouldRestartClangdForConfigChange({ ...cfgBase, restartOnConfigChange: false }) === false);
  check('启动恢复期间 → 不重启（避免语言客户端竞态）', shouldRestartClangdForConfigChange({ ...cfgBase, fromSessionRestore: true }) === false);
  check('没有消费者（clangd 未激活/无打开文件）→ 不重启', shouldRestartClangdForConfigChange({ ...cfgBase, hasConsumer: false }) === false);
  check('已有 open/project/compiler 原因 → 交给 decideClangdRestart', shouldRestartClangdForConfigChange({ ...cfgBase, generationReason: 'project' }) === false);

  check('自身写入宽限窗内 → 忽略 watcher 事件', isRecentSelfClangdConfigWrite(1000 + CLANGD_SELF_CONFIG_WRITE_GRACE_MS - 1, 1000) === true);
  check('自身写入宽限窗外 → 视为外部编辑', isRecentSelfClangdConfigWrite(1000 + CLANGD_SELF_CONFIG_WRITE_GRACE_MS, 1000) === false);
  check('从未写过配置 → 不忽略', isRecentSelfClangdConfigWrite(5000, 0) === false);

  // ---------- 5) 激活级：watcher → didSave ----------
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-clangd-ext-refresh-'));
  const calls = [];
  let restarts = 0;
  const client = {
    state: 2,
    restart: () => { restarts++; return Promise.resolve(); },
    sendNotification: (method, params) => { calls.push({ method, params }); return Promise.resolve(); },
  };
  const app = await activate({
    tmpDir: tmp,
    config: { 'codeblocks.clangd.enabled': true },
    installedExtensions: [{
      id: 'llvm-vs-code-extensions.vscode-clangd',
      isActive: true,
      exports: { getApi: (v) => (v === 1 ? { languageClient: client } : undefined) },
    }],
  });
  try {
    const watcher = app.mock.fileWatchers.find((w) => String(w.pattern || '').includes('cuh'));
    check('注册了工作区 C/C++ 文件 watcher', !!watcher, app.mock.fileWatchers.map((w) => w.pattern));
    if (!watcher) throw new Error('C/C++ watcher not registered');

    const main = path.join(tmp, 'main.cpp');
    const header = path.join(tmp, 'h.h');
    fs.writeFileSync(main, '#include "h.h"\nint main() { return V; }\n');
    fs.writeFileSync(header, '#define V 0\n');
    const { doc: openDoc } = app.setActiveEditor(main, fs.readFileSync(main, 'utf-8'), 'cpp');
    const uriOf = (p) => app.vscode.Uri.file(p);

    // 5a) 非打开头文件 change → didSave
    watcher.__emit('change', uriOf(header));
    check('非打开文件 change → 去抖后调用 didSave', await waitFor(() => calls.length === 1), calls);
    check('didSave 方法正确', calls[0]?.method === 'textDocument/didSave', calls[0]?.method);
    check('didSave 指向已打开文件', String(calls[0]?.params?.textDocument?.uri || '').toLowerCase().includes('main.cpp'),
      calls[0]?.params);

    // 5b) 非打开文件 create/delete → 同样刷新
    calls.length = 0;
    watcher.__emit('create', uriOf(path.join(tmp, 'gen.h')));
    check('非打开文件 create → 刷新', await waitFor(() => calls.length === 1), calls);
    calls.length = 0;
    watcher.__emit('delete', uriOf(path.join(tmp, 'gone.h')));
    check('非打开文件 delete → 刷新', await waitFor(() => calls.length === 1), calls);

    // 5c) 已打开文件的外部改写（无本地保存）→ 刷新
    calls.length = 0;
    watcher.__emit('change', uriOf(main));
    check('打开文件被外部改写 → 刷新', await waitFor(() => calls.length === 1), calls);

    // 5d) 已打开文件的本地保存 → 跳过
    calls.length = 0;
    app.events.willSaveDoc.fire({ document: openDoc });
    watcher.__emit('change', uriOf(main));
    await sleep(CLANGD_EXTERNAL_REFRESH_DEBOUNCE_MS + 300);
    check('本地保存产生的 watcher 事件 → 跳过', calls.length === 0, calls);

    // 5e) 开关关闭 → 跳过
    calls.length = 0;
    app.setConfig('codeblocks.clangd.refreshOnExternalChange', false);
    watcher.__emit('change', uriOf(header));
    await sleep(CLANGD_EXTERNAL_REFRESH_DEBOUNCE_MS + 300);
    check('refreshOnExternalChange=false → 跳过', calls.length === 0, calls);
    app.setConfig('codeblocks.clangd.refreshOnExternalChange', true);

    // 5f) clangd 未运行 → 跳过
    calls.length = 0;
    client.state = 3;
    watcher.__emit('change', uriOf(header));
    await sleep(CLANGD_EXTERNAL_REFRESH_DEBOUNCE_MS + 300);
    check('clangd 非 Running → 跳过', calls.length === 0, calls);
    client.state = 2;

    // 5g) 没有打开的 C/C++ 文件 → 跳过
    calls.length = 0;
    app.vscode.workspace.textDocuments = [];
    watcher.__emit('change', uriOf(header));
    await sleep(CLANGD_EXTERNAL_REFRESH_DEBOUNCE_MS + 300);
    check('没有打开的 C/C++ 文件 → 跳过', calls.length === 0, calls);

    // 5h) 手动命令：即使自动开关关闭也能刷新
    app.vscode.workspace.textDocuments = [openDoc];
    app.setConfig('codeblocks.clangd.refreshOnExternalChange', false);
    calls.length = 0;
    await app.invoke('codeblocks.refreshClangdDiagnostics');
    check('手动 Refresh clangd Diagnostics → 立即 didSave', calls.length === 1 && calls[0].method === 'textDocument/didSave', calls);
    app.setConfig('codeblocks.clangd.refreshOnExternalChange', true);

    // 5i) 手动命令：没有打开文件 → 提示且不发送
    app.vscode.workspace.textDocuments = [];
    calls.length = 0;
    await app.invoke('codeblocks.refreshClangdDiagnostics');
    check('手动命令无打开文件 → 提示且不发通知', calls.length === 0 && app.mock.infos.length > 0, { calls, infos: app.mock.infos });

    // 5j) 手动命令：didSave 同步抛错 → 提示且不冒泡；异步拒绝 → 捕获（不产生未处理拒绝）
    app.vscode.workspace.textDocuments = [openDoc];
    const originalSend = client.sendNotification;
    const warningsBefore = app.mock.warnings.length;
    client.sendNotification = () => { throw new Error('boom'); };
    await app.invoke('codeblocks.refreshClangdDiagnostics');
    check('didSave 同步抛错 → 警告提示且不冒泡',
      app.mock.warnings.length === warningsBefore + 1
      && /无法请求 clangd|Could not ask clangd/.test(String(app.mock.warnings[app.mock.warnings.length - 1])),
      app.mock.warnings.slice(warningsBefore));
    const warningsBeforeReject = app.mock.warnings.length;
    client.sendNotification = () => Promise.reject(new Error('nope'));
    await app.invoke('codeblocks.refreshClangdDiagnostics');
    await sleep(100);
    check('didSave 异步拒绝 → 被捕获，不弹警告', app.mock.warnings.length === warningsBeforeReject, app.mock.warnings.slice(warningsBeforeReject));
    client.sendNotification = originalSend;

    // 6) 窗口焦点兜底：工作区外文件/漏事件时也能刷新（10s 节流）
    calls.length = 0;
    app.mock.emitWindowState(true);
    check('窗口获得焦点 → 兜底重解析已打开文件', await waitFor(() => calls.length === 1), calls);
    const outputLines = () => app.mock.channels.flatMap((c) => c.lines || []);
    check('logExternalRefresh 默认关闭 → 焦点刷新不打印日志',
      !outputLines().some((l) => /Window focused|窗口获得焦点/.test(String(l))),
      outputLines().filter((l) => /clangd|Window focused|窗口获得焦点/i.test(String(l))).slice(-5));
    calls.length = 0;
    app.mock.emitWindowState(true);
    await sleep(CLANGD_EXTERNAL_REFRESH_DEBOUNCE_MS + 400);
    check('焦点刷新最小间隔内不重复发送', calls.length === 0, calls);

    // 6b) logExternalRefresh=true → 焦点刷新打印日志（等过 10s 节流）
    app.setConfig('codeblocks.clangd.logExternalRefresh', true);
    await sleep(CLANGD_FOCUS_REFRESH_MIN_INTERVAL_MS + 100);
    calls.length = 0;
    app.mock.emitWindowState(true);
    check('logExternalRefresh=true → 焦点刷新仍发送 didSave', await waitFor(() => calls.length === 1), calls);
    check('logExternalRefresh=true → 焦点刷新打印日志',
      await waitFor(() => outputLines().some((l) => /Window focused|窗口获得焦点/.test(String(l)))),
      outputLines().filter((l) => /clangd|Window focused|窗口获得焦点/i.test(String(l))).slice(-5));
    app.setConfig('codeblocks.clangd.logExternalRefresh', false);

    // 7) 配置 watcher：工程 .clangd + 扩展生成的用户 config.yaml（RelativePattern）
    const configWatchers = () => app.mock.fileWatchers.filter((w) => {
      const p = String(w.pattern ?? '');
      return p === '**/.clangd' || p.includes('config.yaml');
    });
    const patterns = app.mock.fileWatchers.map((w) => String(w.pattern ?? ''));
    check('注册工程 .clangd watcher', patterns.includes('**/.clangd'), patterns);
    const relativeConfigWatcher = configWatchers().find((w) => w.pattern && typeof w.pattern === 'object' && 'baseUri' in w.pattern);
    check('注册用户 config.yaml watcher（RelativePattern）', !!relativeConfigWatcher
      && String(relativeConfigWatcher.pattern).toLowerCase().includes('config.yaml'), patterns);

    // 8) 关闭 restartOnConfigChange → 释放配置 watcher 且不再重启
    const configWatchersBeforeDisable = configWatchers();
    app.setConfig('codeblocks.clangd.restartOnConfigChange', false);
    app.mock.emitConfigChange('codeblocks.clangd.restartOnConfigChange');
    check('关闭配置重启 → 配置 watcher 被释放', configWatchersBeforeDisable.every((w) => w.disposed === true),
      configWatchersBeforeDisable.map((w) => ({ pattern: String(w.pattern), disposed: w.disposed })));
    const restartsBeforeDisabled = restarts;
    const clangdFile = path.join(tmp, '.clangd');
    fs.writeFileSync(clangdFile, 'Diagnostics:\n  UnusedIncludes: None\n');
    configWatchersBeforeDisable[0].__emit('change', uriOf(clangdFile));
    await sleep(2200);
    check('restartOnConfigChange=false → .clangd 变化不重启', restarts === restartsBeforeDisabled, restarts);

    // 9) 重新开启 → watcher 重建；.clangd 外部变化 → 重启 clangd
    app.setConfig('codeblocks.clangd.restartOnConfigChange', true);
    app.mock.emitConfigChange('codeblocks.clangd.restartOnConfigChange');
    const activeConfigWatchers = configWatchers().filter((w) => !w.disposed);
    check('重新开启 → 重新创建配置 watcher', activeConfigWatchers.length >= 2,
      configWatchers().map((w) => ({ pattern: String(w.pattern), disposed: w.disposed })));
    const restartsBeforeConfig = restarts;
    const clangdWatcher = activeConfigWatchers.find((w) => String(w.pattern) === '**/.clangd');
    if (!clangdWatcher) throw new Error('.clangd watcher not re-created');
    clangdWatcher.__emit('change', uriOf(clangdFile));
    check('.clangd 外部变化 → 重启 clangd（让已打开文件应用新配置）',
      await waitFor(() => restarts === restartsBeforeConfig + 1, 20000, 50), restarts);
  } finally {
    await app.deactivate().catch(() => undefined);
  }

  console.log(`clangd 外部改动刷新: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
