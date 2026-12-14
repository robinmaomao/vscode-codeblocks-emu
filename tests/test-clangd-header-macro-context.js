// clangd 头文件宏上下文回归：
//  - 公共前置头识别（任意文件名，不依赖 config.h/include.h）
//  - 条件宏过滤、依赖补齐、include guard 排除
//  - 生成头只含 #define，不包含 #include（避免递归包含）
//  - 真实 gcc 预处理验证：宏关闭的 #if 区域与源文件上下文一致
//  - 编译命令 -D/-include 继承与冲突跳过
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const mod = require('../dist/tools/clangdHeaderContext.js');

let pass = 0, fail = 0;
function check(name, cond, got, want) {
  if (cond) { pass++; console.log('OK   ' + name); }
  else { fail++; console.log(`FAIL ${name}  got=${JSON.stringify(got)}${want !== undefined ? ' want=' + JSON.stringify(want) : ''}`); }
}
function skip(name, why) { console.log(`SKIP ${name}  ${why}`); }

const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-header-ctx-'));

// ---------- 1) 纯函数：前置头识别 ----------
{
  const proj = path.join(tmp, 'p1');
  const inc = path.join(proj, 'sdk');
  const src = path.join(proj, 'src');
  fs.mkdirSync(inc, { recursive: true });
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(inc, 'sdk_context.h'), '#define SDK_CTX 1\n');
  for (const name of ['a.c', 'b.c', 'c.c']) {
    fs.writeFileSync(path.join(src, name), '#include "sdk_context.h"\nint x;\n');
  }
  const entries = ['a.c', 'b.c', 'c.c'].map((name) => ({
    directory: proj,
    file: path.join(src, name),
    command: `gcc -c "${path.join(src, name)}" -o "${path.join(proj, name + '.o')}"`,
  }));
  const preludes = mod.detectProjectPreludes(entries, [inc, proj, src]);
  check('公共前置头：识别任意文件名', preludes.length === 1 && path.basename(preludes[0].file) === 'sdk_context.h', preludes.map((p) => path.basename(p.file)));
  check('公共前置头：覆盖 3 个编译单元', preludes[0] && preludes[0].count === 3, preludes[0] && preludes[0].count);
  const noPreludeDir = path.join(tmp, 'p1-noprelude');
  fs.mkdirSync(noPreludeDir, { recursive: true });
  fs.writeFileSync(path.join(noPreludeDir, 'a.c'), 'int a;\n');
  fs.writeFileSync(path.join(noPreludeDir, 'b.c'), 'int b;\n');
  const noPrelude = mod.detectProjectPreludes([
    { directory: noPreludeDir, file: path.join(noPreludeDir, 'a.c'), command: '' },
    { directory: noPreludeDir, file: path.join(noPreludeDir, 'b.c'), command: '' },
  ], [inc]);
  check('公共前置头：无公共 include 时为空', noPrelude.length === 0, noPrelude);
}

// ---------- 2) 纯函数：宏过滤 / guard / 依赖 ----------
{
  const withDump = [
    '#define FEATURE_A 1',
    '#define FEATURE_B 0',
    '#define FEATURE_EXPR (FEATURE_A + 1)',
    '#define MODULE_GUARD 1',
    '#define UNUSED_MACRO 1',
    '#define __cplusplus 1',
  ].join('\n');
  const baseDump = '#define BASE_MACRO 1';
  const needs = { used: new Set(['FEATURE_A', 'FEATURE_B', 'FEATURE_EXPR', 'MODULE_GUARD']), guards: new Set(['MODULE_GUARD']) };
  const lines = mod.selectContextMacros(withDump, baseDump, needs, new Set());
  check('宏过滤：只保留条件宏', lines.some((l) => l.includes('FEATURE_A')) && lines.some((l) => l.includes('FEATURE_B')), lines);
  check('宏过滤：补齐宏值依赖', lines.some((l) => l.includes('FEATURE_EXPR')), lines);
  check('宏过滤：排除 include guard', !lines.some((l) => l.includes('MODULE_GUARD')), lines);
  check('宏过滤：排除未使用宏', !lines.some((l) => l.includes('UNUSED_MACRO')), lines);
  check('宏过滤：排除双下划线内建宏', !lines.some((l) => l.includes('__cplusplus')), lines);
  const conflictLines = mod.selectContextMacros(withDump, baseDump, needs, new Set(['FEATURE_A']));
  check('宏过滤：冲突宏跳过', !conflictLines.some((l) => l.includes('FEATURE_A')), conflictLines);
}

// ---------- 3) 纯函数：上下文头格式 ----------
{
  const text = mod.buildContextHeader(['#define A 1', '#define B (A + 1)'], 'abc123');
  check('上下文头：含宏定义', text.includes('#define A 1') && text.includes('#define B (A + 1)'), null);
  check('上下文头：不含 #include', !/^\s*#\s*include/m.test(text), text.match(/^\s*#\s*include.*$/m));
  check('上下文头：guard 成对', /#ifndef CB_HEADER_MACRO_CONTEXT_ABC123/.test(text) && /#endif \/\/ CB_HEADER_MACRO_CONTEXT_ABC123/.test(text), null);
}

// ---------- 4) 纯函数：编译命令改造 ----------
{
  const entry = { directory: tmp, file: path.join(tmp, 'main.c'), command: 'gcc -I "inc dir" -DDEBUG=1 -include force.h -c "main.c" -o obj.o' };
  const cmd = mod.buildMacroDumpCommand(entry, 'gcc', 'c', 'ctx.h');
  check('编译命令：去掉 -c/-o/源文件', cmd && !cmd.args.includes('-c') && !cmd.args.includes('obj.o') && !cmd.args.includes('main.c'), cmd && cmd.args);
  check('编译命令：保留 -I/-D/-include', cmd && cmd.args.includes('-I') && cmd.args.includes('-DDEBUG=1') && cmd.args.includes('force.h'), cmd && cmd.args);
  check('编译命令：追加 -E -dM -include ctx.h -', cmd && cmd.args.slice(-7).join(' ') === '-include ctx.h -E -dM -x c -', cmd && cmd.args.slice(-7));
  check('编译命令：响应文件拒绝', mod.buildMacroDumpCommand({ ...entry, command: 'gcc @args.rsp' }, 'gcc', 'c') === undefined, null);
}

// ---------- 5) 纯函数：-D/-include 继承 ----------
{
  const a = { directory: tmp, file: path.join(tmp, 'a.c'), command: 'gcc -DDEBUG=1 -include force.h -std=c11 -c a.c -o a.o' };
  const b = { directory: tmp, file: path.join(tmp, 'b.c'), command: 'gcc -DDEBUG=0 -include force.h -std=c11 -c b.c -o b.o' };
  const res = mod.extractHeaderPreprocessorFlags([a, b]);
  check('预处理参数：保留一致的 -include', res.flags.includes('-include') && res.flags.includes('force.h'), res.flags);
  check('预处理参数：保留 -std', res.flags.includes('-std=c11'), res.flags);
  check('预处理参数：冲突 -D 跳过', !res.flags.includes('-DDEBUG=1') && !res.flags.includes('-DDEBUG=0') && res.conflicts.includes('DEBUG'), { flags: res.flags, conflicts: res.conflicts });
}

// ---------- 6) 多工程上下文分组 ----------
{
  const base = path.join(tmp, 'variants');
  const a = { basePath: path.join(base, 'a'), commonTopLevelPath: path.join(base, 'a') };
  const b = { basePath: path.join(base, 'b'), commonTopLevelPath: path.join(base, 'b') };
  const c = { basePath: path.join(base, 'a', 'nested'), commonTopLevelPath: path.join(base, 'a', 'nested') };
  const ctxA = { path: path.join(tmp, 'ctx-a.h'), macroCount: 1, changed: false, preludes: [] };
  const ctxB = { path: path.join(tmp, 'ctx-b.h'), macroCount: 1, changed: false, preludes: [] };
  const same = mod.buildHeaderContextVariants([
    { project: a, context: ctxA, flags: ['-include', ctxA.path] },
    { project: b, context: ctxA, flags: ['-include', ctxA.path] },
  ]);
  check('多工程：相同上下文合并为一个片段', same.variants.length === 1 && !same.warning, same);
  const distinct = mod.buildHeaderContextVariants([
    { project: a, context: ctxA, flags: ['-include', ctxA.path] },
    { project: b, context: ctxB, flags: ['-include', ctxB.path] },
  ]);
  check('多工程：不同且不重叠的根生成多个片段', distinct.variants.length === 2 && !distinct.warning, distinct);
  const overlap = mod.buildHeaderContextVariants([
    { project: a, context: ctxA, flags: ['-include', ctxA.path] },
    { project: c, context: ctxB, flags: ['-include', ctxB.path] },
  ]);
  check('多工程：重叠根且上下文不同 → 安全跳过', overlap.variants.length === 0 && !!overlap.warning, overlap);
}

// ---------- 7) 真实 gcc：从公共前置头生成上下文并验证 #if ----------
function findGcc() {
  const fromEnv = process.env.CB_GCC;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const r = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['gcc'], { encoding: 'utf-8' });
  if (r.status === 0) {
    const first = (r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    if (first && fs.existsSync(first)) return first;
  }
  return undefined;
}
const gcc = findGcc();
if (!gcc) {
  skip('真实 gcc：生成宏上下文并验证 #if', '未找到 gcc（可设 CB_GCC）');
} else {
  const proj = path.join(tmp, 'p2');
  const inc = path.join(proj, 'include');
  fs.mkdirSync(inc, { recursive: true });
  fs.writeFileSync(path.join(inc, 'prelude.h'), '#include "feature_config.h"\n');
  fs.writeFileSync(path.join(proj, 'feature_config.h'), [
    '#ifndef FEATURE_CONFIG_H',
    '#define FEATURE_CONFIG_H',
    '#define FEATURE_ON 1',
    '#define FEATURE_OFF 0',
    '#define FEATURE_EXPR (FEATURE_ON + 1)',
    '#endif',
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(proj, 'module.h'), [
    '#ifndef MODULE_H',
    '#define MODULE_H',
    '#if FEATURE_ON',
    'int enabled_branch;',
    '#else',
    'int disabled_branch;',
    '#endif',
    '#if FEATURE_OFF',
    'int off_branch;',
    '#else',
    'int not_off_branch;',
    '#endif',
    '#if FEATURE_EXPR',
    'int expr_branch;',
    '#endif',
    '#endif',
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(proj, 'main.c'), '#include "prelude.h"\nint main(void) { return 0; }\n');
  const project = {
    basePath: proj,
    commonTopLevelPath: proj,
    files: [
      { absolutePath: path.join(proj, 'feature_config.h'), relativeFilename: 'feature_config.h' },
      { absolutePath: path.join(proj, 'module.h'), relativeFilename: 'module.h' },
    ],
  };
  const entry = {
    directory: proj,
    file: path.join(proj, 'main.c'),
    command: `"${gcc}" -I "${proj}" -I "${inc}" -c "${path.join(proj, 'main.c')}" -o "${path.join(proj, 'main.o')}"`,
  };
  const cache = path.join(tmp, 'cache');
  const result = mod.createProjectHeaderMacroContext({
    project,
    rawEntries: [entry],
    includeDirs: [proj, inc],
    cacheDir: cache,
    compilerC: gcc,
  });
  check('真实 gcc：生成上下文头', !!result.path && fs.existsSync(result.path), result);
  const ctx = result.path ? fs.readFileSync(result.path, 'utf-8') : '';
  check('真实 gcc：包含 FEATURE_ON', ctx.includes('#define FEATURE_ON 1'), ctx.slice(0, 300));
  check('真实 gcc：包含 FEATURE_OFF=0', ctx.includes('#define FEATURE_OFF 0'), ctx.slice(0, 300));
  check('真实 gcc：包含宏值依赖', ctx.includes('#define FEATURE_EXPR (FEATURE_ON + 1)'), ctx.slice(0, 300));
  check('真实 gcc：不注入 include guard', !ctx.includes('#define MODULE_H') && !ctx.includes('#define FEATURE_CONFIG_H'), ctx.slice(0, 300));
  check('真实 gcc：上下文头不含 #include', !/^\s*#\s*include/m.test(ctx), ctx.match(/^\s*#\s*include.*$/m));

  // 用真实 gcc 预处理 module.h：注入上下文后应选择 enabled_branch / not_off_branch
  const pre = spawnSync(gcc, ['-E', '-P', '-x', 'c', '-include', result.path, path.join(proj, 'module.h')], { encoding: 'utf-8' });
  check('真实 gcc：条件分支按真实宏值激活', pre.status === 0 && /\benabled_branch\b/.test(pre.stdout) && !/\bdisabled_branch\b/.test(pre.stdout), pre.stdout ? pre.stdout.slice(0, 300) : pre.stderr);
  check('真实 gcc：0 值宏走 else 分支', pre.status === 0 && /\bnot_off_branch\b/.test(pre.stdout) && !/\boff_branch\b/.test(pre.stdout), pre.stdout ? pre.stdout.slice(0, 300) : pre.stderr);

  const result2 = mod.createProjectHeaderMacroContext({
    project, rawEntries: [entry], includeDirs: [proj, inc], cacheDir: cache, compilerC: gcc,
  });
  check('缓存：相同内容不重写', result2.path === result.path && result2.changed === false, result2);
}

// ---------- 7) 无公共前置头：安全跳过 ----------
{
  const proj = path.join(tmp, 'p3');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'a.c'), 'int a;\n');
  fs.writeFileSync(path.join(proj, 'b.c'), 'int b;\n');
  fs.writeFileSync(path.join(proj, 'x.h'), '#if SOME_MACRO\nint x;\n#endif\n');
  const project = { basePath: proj, commonTopLevelPath: proj, files: [{ absolutePath: path.join(proj, 'x.h'), relativeFilename: 'x.h' }] };
  const entries = ['a.c', 'b.c'].map((n) => ({ directory: proj, file: path.join(proj, n), command: `gcc -c ${n} -o ${n}.o` }));
  const result = mod.createProjectHeaderMacroContext({ project, rawEntries: entries, includeDirs: [proj], cacheDir: path.join(tmp, 'cache2'), compilerC: gcc });
  check('无公共前置头：跳过且不生成上下文', !result.path && result.reason === 'no-common-prelude', result);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nheader-macro-context: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
