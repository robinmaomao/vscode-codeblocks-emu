// pre/post-build 脚本输出诊断回归：
// 脚本 stdout/stderr 的 GCC 诊断行必须像编译输出一样进入 Problems / Build Log 摘要并可跳转：
//  - OutputParser 解析严重级别，输出通道按 error/warning/info 分级（两空格缩进保留）；
//  - onDiagnostic（Problems）收到绝对路径 URI；onStructuredDiagnostic（Build Log）收到文件/行/列；
//  - onLine 不重复收到脚本行；resolveFile 参与解析；普通文本/上下文行不产生诊断；
//  - buildProjectTarget 路径：脚本诊断进入 summary.diagnostics，maxReportedErrors 预算截断生效。
const Module = require('module');
const origLoad = Module._load;
const gotChannelLines = [];
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') {
    return {
      workspace: { getConfiguration: () => ({ get: (_k, d) => d }) },
      window: {
        showWarningMessage: () => {},
        showInformationMessage: () => {},
        createOutputChannel: () => ({
          appendLine: (l) => gotChannelLines.push(String(l)),
          clear: () => {}, show: () => {}, hide: () => {}, dispose: () => {},
        }),
      },
      env: {},
      Uri: { file: (p) => ({ fsPath: p, toString: () => 'file:///' + String(p).replace(/\\/g, '/') }) },
      Position: class { constructor(l, c) { this.line = l; this.character = c; } },
      Range: class {
        constructor(a, b, c, d) {
          if (typeof a === 'number') { this.start = { line: a, character: b }; this.end = { line: c, character: d }; }
          else { this.start = a; this.end = b; }
        }
      },
      Diagnostic: class { constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; } },
      DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
      ConfigurationTarget: { Global: 1 },
      LogOutputChannel: class {},
      workspaceState: {},
      debug: { activeDebugSession: undefined },
    };
  }
  return origLoad(request, parent, isMain);
};

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ProjectParser } = require('../dist/model/parser.js');
const { BuildEngine } = require('../dist/build/buildEngine.js');
const { buildProjectTarget } = require('../dist/build/buildProject.js');
const { createGccCompiler } = require('../dist/compiler/compiler.js');
const { createCbOutput } = require('../dist/build/cbChannel.js');

let pass = 0, fail = 0;
function check(name, cond, got, want) {
  if (cond) { pass++; console.log('OK   ' + name); }
  else { fail++; console.log(`FAIL ${name}  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`); }
}
const norm = (p) => path.normalize(String(p ?? '')).toLowerCase();
const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function makeSink() {
  const calls = [];
  const push = (level) => (m) => calls.push({ level, line: String(m) });
  const sink = {
    info: push('info'), warn: push('warn'), error: push('error'), debug: push('debug'),
    trace: () => {}, append: () => {}, appendLine: () => {}, clear: () => {}, show: () => {}, hide: () => {}, dispose: () => {},
    calls,
    at: (level) => calls.filter((c) => c.level === level).map((c) => c.line),
  };
  sink.raw = sink;
  return sink;
}

function makeProject(scriptFile) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-script-diag-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'demo.c'), 'int a;\nint b;\nint c;\nint d;\nint e;\n', 'utf-8');
  const cmd = `"${process.execPath}" "${scriptFile}"`;
  fs.writeFileSync(path.join(dir, 'diag.cbp'), `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>
<CodeBlocks_project_file>
\t<FileVersion major="1" minor="6" />
\t<Project>
\t\t<Option title="scriptdiag" />
\t\t<Option compiler="gcc" />
\t\t<ExtraCommands>
\t\t\t<Add before="${escAttr(cmd)}" />
\t\t</ExtraCommands>
\t\t<Build>
\t\t\t<Target title="Debug">
\t\t\t\t<Option output="bin/Debug/scriptdiag" prefix_auto="1" extension_auto="1" />
\t\t\t\t<Option type="1" />
\t\t\t\t<Option compiler="gcc" />
\t\t\t\t<Option object_output="obj/Debug/" />
\t\t\t</Target>
\t\t</Build>
\t\t<Unit filename="src/demo.c" />
\t\t<Extensions />
\t</Project>
</CodeBlocks_project_file>
`, 'utf-8');
  return dir;
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-script-diag-js-'));
  const scriptFile = path.join(dir, 'emit.js');
  fs.writeFileSync(scriptFile, [
    "console.log('src/demo.c:3:5: error: bad thing');",
    "console.log('src/demo.c:5:9: error: second bad thing');",
    "console.log('src/demo.c:4:7: warning: warn thing');",
    "console.log('plain info line');",
    "console.log('In file included from ./config.h:1,');",
    "process.exit(1);",
  ].join('\n'), 'utf-8');
  const projDir = makeProject(scriptFile);
  const cbp = path.join(projDir, 'diag.cbp');
  const demoAbs = path.join(projDir, 'src', 'demo.c');
  const project = new ProjectParser().parse(cbp);
  const compiler = createGccCompiler('win32');

  // 1. BuildEngine 直跑：脚本输出诊断 → 级别展示 + Problems + Build Log 结构化诊断
  {
    const sink = makeSink();
    const onLineCalls = [];
    const diagCalls = [];
    const structured = [];
    const resolveCalls = [];
    const engine = new BuildEngine(project, compiler, sink, (id) => (id === 'gcc' ? compiler : undefined));
    const ok = await engine.build('Debug', {
      onLine: (line, severity) => onLineCalls.push({ line, severity }),
      onDiagnostic: (diag, uri) => diagCalls.push({ diag, uri }),
      onStructuredDiagnostic: (d) => structured.push(d),
      resolveFile: (parsed, cwd) => { resolveCalls.push({ parsed, cwd }); return undefined; },
    });
    check('1 构建失败（pre-build 退出非 0）', ok === false, ok, false);

    // 展示：两空格缩进保留，error/warning/info 分级写通道
    const errLine = sink.at('error').find((l) => l.includes('src/demo.c:3:5: error: bad thing'));
    const warnLine = sink.at('warn').find((l) => l.includes('src/demo.c:4:7: warning: warn thing'));
    const plainLine = sink.at('info').find((l) => l.includes('plain info line'));
    const ctxLine = sink.at('info').find((l) => l.includes('In file included from ./config.h:1,'));
    check('2 error 行写 error 通道（保留两空格缩进）', errLine === '  src/demo.c:3:5: error: bad thing', errLine, '  src/demo.c:3:5: error: bad thing');
    check('3 warning 行写 warn 通道（保留两空格缩进）', warnLine === '  src/demo.c:4:7: warning: warn thing', warnLine, '  src/demo.c:4:7: warning: warn thing');
    check('4 普通输出行写 info 通道（保留两空格缩进）', plainLine === '  plain info line', plainLine, '  plain info line');
    check('5 上下文行写 info 通道', ctxLine === '  In file included from ./config.h:1,', ctxLine, '  In file included from ./config.h:1,');

    // 输出通道分级标记（普通通道：error→❌，warning→⚠️；脚本行两空格缩进不被破坏）
    const marked = createCbOutput('Code::Blocks', false, { plainCb: () => false, timestamp: () => false });
    gotChannelLines.length = 0;
    marked.error('  src/demo.c:3:5: error: bad thing');
    marked.warn('  src/demo.c:4:7: warning: warn thing');
    check('6 error/warning 分级标记（普通通道）', gotChannelLines[0] === '❌   src/demo.c:3:5: error: bad thing'
      && gotChannelLines[1] === '⚠️   src/demo.c:4:7: warning: warn thing', gotChannelLines, '❌/⚠️ + 两空格缩进');

    // Problems 诊断：文件名解析为绝对路径 URI，行列准确
    const errDiag = diagCalls.find((c) => /bad thing/.test(c.diag.message));
    const warnDiag = diagCalls.find((c) => /warn thing/.test(c.diag.message));
    check('7 错误写入 onDiagnostic（Problems）', !!errDiag, diagCalls.length, '≥1');
    check('8 错误严重级别 / 位置', errDiag?.diag.severity === 0
      && errDiag.diag.range.start.line === 2 && errDiag.diag.range.start.character === 4,
      errDiag ? { sev: errDiag.diag.severity, start: errDiag.diag.range.start } : null, { sev: 0, line: 2, char: 4 });
    check('9 错误 URI 指向真实源文件绝对路径', norm(errDiag?.uri?.fsPath) === norm(demoAbs), errDiag?.uri?.fsPath, demoAbs);
    check('10 警告写入 onDiagnostic 且级别=Warning', warnDiag?.diag.severity === 1 && norm(warnDiag.uri.fsPath) === norm(demoAbs),
      warnDiag ? { sev: warnDiag.diag.severity, uri: warnDiag.uri.fsPath } : null, { sev: 1, uri: demoAbs });
    check('11 普通/上下文行不产生 Problems 诊断', diagCalls.filter((c) => /plain info|In file included/.test(c.diag.message)).length === 0,
      diagCalls.map((c) => c.diag.message), 'no plain/context diagnostics');

    // Build Log 结构化诊断：stripMessagePrefix + 绝对 file/line/column
    const sErr = structured.find((d) => d.severity === 'error');
    const sWarn = structured.find((d) => d.severity === 'warning');
    check('12 错误进入 onStructuredDiagnostic（Build Log）', sErr && sErr.message === 'bad thing'
      && norm(sErr.file) === norm(demoAbs) && sErr.line === 3 && sErr.column === 5, sErr, { severity: 'error', message: 'bad thing', line: 3, column: 5 });
    check('13 警告进入 onStructuredDiagnostic', sWarn && sWarn.message === 'warn thing'
      && norm(sWarn.file) === norm(demoAbs) && sWarn.line === 4 && sWarn.column === 7, sWarn, { severity: 'warning', message: 'warn thing', line: 4, column: 7 });
    check('14 结构化诊断不含普通/上下文行', structured.every((d) => /^(bad thing|second bad thing|warn thing)$/.test(d.message)), structured.map((d) => d.message), 'only diagnostics');

    // onLine 不再用于脚本行（由 BuildEngine 直接按级别写 output，避免重复输出）
    check('15 onLine 不重复收到脚本输出行', !onLineCalls.some((c) => /bad thing|warn thing|plain info|In file included/.test(c.line)),
      onLineCalls.map((c) => c.line), 'no script lines');
    // resolveFile 以项目 basePath 为 cwd 参与解析
    check('16 resolveFile 被调用（cwd=项目目录）', resolveCalls.length >= 2
      && resolveCalls.every((c) => norm(c.cwd) === norm(projDir)), { n: resolveCalls.length, cwd: resolveCalls[0]?.cwd }, projDir);
  }

  // 2. buildProjectTarget：脚本诊断进入 summary.diagnostics；maxReportedErrors 预算截断生效
  {
    const sink = makeSink();
    const budget = { errorCount: 0, truncated: false };
    const problems = [];
    const res = await buildProjectTarget(project, 'Debug', false, {
      output: sink,
      getCompiler: (id) => compiler,
      resolveCompiler: (id) => (id === 'gcc' ? compiler : undefined),
      budget,
      maxErrors: 1,
      collectDiagnostics: true,
      onDiagnostic: (diag, fileUri) => problems.push({ diag, fileUri }),
    });
    check('17 buildProjectTarget 失败', res.ok === false, res.ok, false);
    check('18 脚本错误进入 Build Log 摘要', res.summary.diagnostics.some((d) => d.severity === 'error' && d.message === 'bad thing' && d.line === 3 && d.column === 5),
      res.summary.diagnostics, 'error diagnostic present');
    check('19 脚本警告进入 Build Log 摘要', res.summary.diagnostics.some((d) => d.severity === 'warning' && d.message === 'warn thing' && d.line === 4 && d.column === 7),
      res.summary.diagnostics, 'warning diagnostic present');
    check('20 maxReportedErrors=1 预算截断（仅 1 条 error + 1 条 warning）', budget.errorCount === 1 && budget.truncated === true
      && res.summary.diagnostics.filter((d) => d.severity === 'error').length === 1 && res.summary.diagnostics.length === 2,
      { errorCount: budget.errorCount, truncated: budget.truncated, diags: res.summary.diagnostics }, { errorCount: 1, truncated: true, len: 2 });
    check('21 Problems 发布不受 Build Log 预算影响（2 error + 1 warning 均发布）', problems.length === 3, problems.length, 3);
    check('22 摘要诊断文件为真实绝对路径', res.summary.diagnostics.every((d) => norm(d.file) === norm(demoAbs)),
      res.summary.diagnostics.map((d) => d.file), demoAbs);
  }

  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(projDir, { recursive: true, force: true });
  console.log(`脚本输出诊断回归: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e); process.exit(2); });
