// clangd 头文件宏上下文回归：
//  - 公共前置头识别（任意文件名，不依赖 config.h/include.h）
//  - 条件宏过滤、依赖补齐、include guard 排除
//  - 宏定义转 -D（空宏/函数宏/带空格表达式），不再生成上下文头
//  - -dD 解析宏的原始定义文件/行号，供 DefinitionProvider 导航
//  - 真实 gcc 预处理验证：-D 注入后 #if 区域与源文件上下文一致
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

// ---------- 3) 纯函数：宏定义转 -D ----------
{
  const flags = mod.buildMacroDefineFlags([
    '#define A 1',
    '#define EMPTY',
    '#define EXPR (A + 1)',
    '#define FN(x) ((x) + 1)',
    'not a define',
  ]);
  check('宏转 -D：普通值', flags.includes('-DA=1'), flags);
  check('宏转 -D：空宏写成 =', flags.includes('-DEMPTY=') && !flags.includes('-DEMPTY'), flags);
  check('宏转 -D：表达式保留空格', flags.includes('-DEXPR=(A + 1)'), flags);
  check('宏转 -D：函数宏保留参数表', flags.includes('-DFN(x)=((x) + 1)'), flags);
  check('宏转 -D：非法行跳过', flags.length === 4, flags);
  const bad = mod.buildMacroDefineFlags(['#define MULTI a\nb']);
  check('宏转 -D：跨行替换体跳过', bad.length === 0, bad);
}

// ---------- 4) 纯函数：-dD 定义位置解析 ----------
{
  const dump = [
    '# 0 "<built-in>"',
    '# 1 "C:\\\\proj\\\\config.h" 1',
    '#define FEATURE 1',
    '#define FN(x) ((x) + 1)',
    '# 2 "C:\\\\proj\\\\other.h" 1',
    '#define FEATURE 2',
    '# 3 "C:\\\\proj\\\\config.h" 2',
    '#undef FEATURE',
    '#define FEATURE 3',
  ].join('\n');
  const all = mod.parseMacroDefinitionDump(dump);
  const keep = mod.parseMacroDefinitionDump(dump, new Set(['FEATURE']));
  const feature = all.get('FEATURE');
  check('定义位置：解析行标记与文件', feature && feature.file.endsWith('config.h') && feature.line === 4, feature);
  check('定义位置：最后生效定义', feature && feature.line === 4, feature);
  check('定义位置：keep 过滤', keep.size === 1 && keep.has('FEATURE'), [...keep.keys()]);
}

// ---------- 5) 纯函数：编译命令改造 ----------
{
  const entry = { directory: tmp, file: path.join(tmp, 'main.c'), command: 'gcc -I "inc dir" -DDEBUG=1 -include force.h -c "main.c" -o obj.o' };
  const cmd = mod.buildMacroDumpCommand(entry, 'gcc', 'c', 'ctx.h');
  check('编译命令：去掉 -c/-o/源文件', cmd && !cmd.args.includes('-c') && !cmd.args.includes('obj.o') && !cmd.args.includes('main.c'), cmd && cmd.args);
  check('编译命令：保留 -I/-D/-include', cmd && cmd.args.includes('-I') && cmd.args.includes('-DDEBUG=1') && cmd.args.includes('force.h'), cmd && cmd.args);
  check('编译命令：追加 -E -dM -include ctx.h -', cmd && cmd.args.slice(-7).join(' ') === '-include ctx.h -E -dM -x c -', cmd && cmd.args.slice(-7));
  const cmdD = mod.buildMacroDumpCommand(entry, 'gcc', 'c', 'ctx.h', 'dD');
  check('编译命令：dD 模式追加 -E -dD -include ctx.h -', cmdD && cmdD.args.slice(-7).join(' ') === '-include ctx.h -E -dD -x c -', cmdD && cmdD.args.slice(-7));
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

// ---------- 6) 多工程 -D 分组 ----------
{
  const base = path.join(tmp, 'variants');
  const a = { basePath: path.join(base, 'a'), commonTopLevelPath: path.join(base, 'a') };
  const b = { basePath: path.join(base, 'b'), commonTopLevelPath: path.join(base, 'b') };
  const c = { basePath: path.join(base, 'a', 'nested'), commonTopLevelPath: path.join(base, 'a', 'nested') };
  const ctxA = { defines: ['-DA=1'], macroCount: 1, definitions: [], preludes: [] };
  const ctxB = { defines: ['-DB=1'], macroCount: 1, definitions: [], preludes: [] };
  const same = mod.buildHeaderContextVariants([
    { project: a, context: ctxA, flags: ['-DA=1'] },
    { project: b, context: ctxA, flags: ['-DA=1'] },
  ]);
  check('多工程：相同 -D flags 合并为一个片段', same.variants.length === 1 && !same.warning, same);
  const distinct = mod.buildHeaderContextVariants([
    { project: a, context: ctxA, flags: ['-DA=1'] },
    { project: b, context: ctxB, flags: ['-DB=1'] },
  ]);
  check('多工程：不同且不重叠的根生成多个片段', distinct.variants.length === 2 && !distinct.warning, distinct);
  const overlap = mod.buildHeaderContextVariants([
    { project: a, context: ctxA, flags: ['-DA=1'] },
    { project: c, context: ctxB, flags: ['-DB=1'] },
  ]);
  check('多工程：重叠根且 -D flags 不同 → 安全跳过', overlap.variants.length === 0 && !!overlap.warning, overlap);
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
  check('真实 gcc：生成 -D flags', result.defines.length === 3, result.defines);
  check('真实 gcc：包含 FEATURE_ON', result.defines.includes('-DFEATURE_ON=1'), result.defines);
  check('真实 gcc：包含 FEATURE_OFF=0', result.defines.includes('-DFEATURE_OFF=0'), result.defines);
  check('真实 gcc：包含宏值依赖', result.defines.includes('-DFEATURE_EXPR=(FEATURE_ON + 1)'), result.defines);
  check('真实 gcc：不注入 include guard', !result.defines.some((d) => d.includes('MODULE_H') || d.includes('FEATURE_CONFIG_H')), result.defines);
  check('真实 gcc：不再生成上下文头文件', !fs.existsSync(path.join(cache, 'header-context')), fs.existsSync(cache) ? fs.readdirSync(cache).filter((n) => n.includes('context')) : []);
  check('真实 gcc：提取原头文件定义位置', result.definitions.length === 3 && result.definitions.every((d) => d.file.endsWith('feature_config.h')), result.definitions);
  const featureOn = result.definitions.find((d) => d.name === 'FEATURE_ON');
  const featureExpr = result.definitions.find((d) => d.name === 'FEATURE_EXPR');
  check('真实 gcc：FEATURE_ON 行号正确', featureOn && featureOn.line === 3, featureOn);
  check('真实 gcc：FEATURE_EXPR 行号正确', featureExpr && featureExpr.line === 5, featureExpr);
  const statsAfterFirst = mod.macroContextCacheStats();
  check('真实 gcc：-dD 只在定义缺失时执行', statsAfterFirst.definitionDumps === 0, statsAfterFirst);
  check('真实 gcc：-dM 按工程缓存', statsAfterFirst.macroDumps >= 1, statsAfterFirst);

  // 用真实 gcc 预处理 module.h：-D 注入后应选择 enabled_branch / not_off_branch
  const pre = spawnSync(gcc, ['-E', '-P', '-x', 'c', ...result.defines, path.join(proj, 'module.h')], { encoding: 'utf-8' });
  check('真实 gcc：-D 条件分支按真实宏值激活', pre.status === 0 && /\benabled_branch\b/.test(pre.stdout) && !/\bdisabled_branch\b/.test(pre.stdout), pre.stdout ? pre.stdout.slice(0, 300) : pre.stderr);
  check('真实 gcc：0 值宏走 else 分支', pre.status === 0 && /\bnot_off_branch\b/.test(pre.stdout) && !/\boff_branch\b/.test(pre.stdout), pre.stdout ? pre.stdout.slice(0, 300) : pre.stderr);

  const result2 = mod.createProjectHeaderMacroContext({
    project, rawEntries: [entry], includeDirs: [proj, inc], cacheDir: cache, compilerC: gcc,
  });
  check('重复生成：-D flags 稳定', result2.defines.join('\n') === result.defines.join('\n'), result2);
  const statsAfterSecond = mod.macroContextCacheStats();
  check('重复生成：不再调用编译器', statsAfterSecond.macroDumps === statsAfterFirst.macroDumps
    && statsAfterSecond.definitionDumps === statsAfterFirst.definitionDumps, statsAfterSecond);

  // 修改宏定义文件（config.h，位于前置头 include 链中间）后：-D 必须立即反映新值
  fs.writeFileSync(path.join(proj, 'feature_config.h'), [
    '#ifndef FEATURE_CONFIG_H',
    '#define FEATURE_CONFIG_H',
    '#define FEATURE_ON 0',
    '#define FEATURE_OFF 0',
    '#define FEATURE_EXPR (FEATURE_ON + 1)',
    '#endif',
  ].join('\n') + '\n');
  const result3 = mod.createProjectHeaderMacroContext({
    project, rawEntries: [entry], includeDirs: [proj, inc], cacheDir: cache, compilerC: gcc,
  });
  check('修改宏定义：-D 立即更新', result3.defines.includes('-DFEATURE_ON=0')
    && !result3.defines.includes('-DFEATURE_ON=1'), result3.defines);
  const statsAfterEdit = mod.macroContextCacheStats();
  check('修改宏定义：重新执行编译器', statsAfterEdit.macroDumps > statsAfterSecond.macroDumps, statsAfterEdit);

  // 重置缓存后重新计算：结果必须与缓存命中时一致
  mod.resetHeaderMacroContextCaches();
  const result4 = mod.createProjectHeaderMacroContext({
    project, rawEntries: [entry], includeDirs: [proj, inc], cacheDir: cache, compilerC: gcc,
  });
  check('缓存重置：结果一致', result4.defines.join('\n') === result3.defines.join('\n')
    && result4.definitions.length === result3.definitions.length, result4.defines);
  check('缓存重置：统计归零后重新累计', mod.macroContextCacheStats().macroDumps >= 1, mod.macroContextCacheStats());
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
  check('无公共前置头：跳过且不生成 -D', result.defines.length === 0 && result.reason === 'no-common-prelude', result);
}

// ---------- 7b) 配置头触发 #error：编译器退出码非 0 但转储完整，-dM / -dD 仍须可用 ----------
if (gcc) {
  mod.resetHeaderMacroContextCaches();
  {
    const proj = path.join(tmp, 'p2-err');
    const inc = path.join(proj, 'include');
    fs.mkdirSync(inc, { recursive: true });
    const errConfig = [
      '#ifndef ERR_CONFIG_H',
      '#define ERR_CONFIG_H',
      '#define ERR_SMIC_EN 0',
      '#define ERR_DMIC_EN 0',
      '#define ERR_SMIC_ALGO 1',
      '#define ERR_DMIC_ALGO 1',
      '#if (ERR_SMIC_ALGO || ERR_DMIC_ALGO)',
      '#undef ERR_SMIC_EN',
      '#define ERR_SMIC_EN 1',
      '#endif',
      '#if ERR_DMIC_ALGO',
      '#undef ERR_DMIC_EN',
      '#define ERR_DMIC_EN 1',
      '#endif',
      '#if (ERR_SMIC_EN + ERR_DMIC_EN) > 1',
      '#error "demo config conflict"',
      '#endif',
      '#endif',
    ].join('\n') + '\n';
    fs.writeFileSync(path.join(proj, 'err_config.h'), errConfig);
    fs.writeFileSync(path.join(inc, 'prelude.h'), '#include "err_config.h"\n');
    fs.writeFileSync(path.join(proj, 'module.h'), [
      '#ifndef MODULE_ERR_H',
      '#define MODULE_ERR_H',
      '#if ERR_SMIC_EN',
      'int smic_branch;',
      '#endif',
      '#if ERR_DMIC_EN',
      'int dmic_branch;',
      '#endif',
      '#if (ERR_SMIC_EN + ERR_DMIC_EN) > 1',
      'int conflict_branch;',
      '#endif',
      '#endif',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'main.c'), '#include "prelude.h"\nint main(void) { return 0; }\n');
    const project = {
      basePath: proj,
      commonTopLevelPath: proj,
      // 注意：err_config.h 不在工程头列表里 ⇒ 定义位置必须走 -dD 才能解析
      files: [{ absolutePath: path.join(proj, 'module.h'), relativeFilename: 'module.h' }],
    };
    const entry = {
      directory: proj,
      file: path.join(proj, 'main.c'),
      command: `"${gcc}" -I "${proj}" -I "${inc}" -c "${path.join(proj, 'main.c')}" -o "${path.join(proj, 'main.o')}"`,
    };
    const dumpProbe = spawnSync(gcc, ['-E', '-dM', '-I', proj, '-I', inc, '-include', path.join(inc, 'prelude.h'), '-x', 'c', '-'], { cwd: proj, encoding: 'utf-8' });
    check('真实 gcc：存在 #error 时 -E -dM 退出码非 0 但 stdout 仍有宏表', dumpProbe.status !== 0 && /^#define ERR_SMIC_EN\b/m.test(dumpProbe.stdout || ''), { status: dumpProbe.status, hasDefine: /^#define ERR_SMIC_EN\b/m.test(dumpProbe.stdout || '') });

    const result = mod.createProjectHeaderMacroContext({
      project, rawEntries: [entry], includeDirs: [proj, inc], cacheDir: path.join(tmp, 'cache-err'), compilerC: gcc,
    });
    check('真实 gcc #error：不因退出码丢弃宏上下文（reason 为空）', result.reason === undefined, result.reason);
    check('真实 gcc #error：仍生成 -D 且取到出错配置的真实值', result.defines.includes('-DERR_SMIC_EN=1') && result.defines.includes('-DERR_DMIC_EN=1'), result.defines);
    check('真实 gcc #error：不注入 include guard', !result.defines.some((d) => d.includes('ERR_CONFIG_H') || d.includes('MODULE_ERR_H')), result.defines);
    const smicDef = result.definitions.find((d) => d.name === 'ERR_SMIC_EN');
    const dmicDef = result.definitions.find((d) => d.name === 'ERR_DMIC_EN');
    check('真实 gcc #error：-dD 仍解析出宏定义位置（最终 #define 行）', smicDef && dmicDef && smicDef.file.endsWith('err_config.h') && dmicDef.file.endsWith('err_config.h') && smicDef.line === 9 && dmicDef.line === 13, result.definitions);
    const pre = spawnSync(gcc, ['-E', '-P', '-x', 'c', ...result.defines, path.join(proj, 'module.h')], { encoding: 'utf-8' });
    check('真实 gcc #error：注入 -D 后条件分支与真实编译一致', pre.status === 0 && /\bsmic_branch\b/.test(pre.stdout || '') && /\bdmic_branch\b/.test(pre.stdout || '') && /\bconflict_branch\b/.test(pre.stdout || ''), pre.stdout ? pre.stdout.slice(0, 200) : pre.stderr);
  }
  // 负例：前置头缺文件属于致命错误（stdout 为空）⇒ 仍判 preprocessor-failed，不产生假宏
  {
    const proj = path.join(tmp, 'p2-missing');
    const inc = path.join(proj, 'include');
    fs.mkdirSync(inc, { recursive: true });
    fs.writeFileSync(path.join(inc, 'prelude.h'), '#include "demo_missing_header_xyz.h"\n');
    fs.writeFileSync(path.join(proj, 'module.h'), '#if SOME_FEATURE\nint some_branch;\n#endif\n');
    fs.writeFileSync(path.join(proj, 'main.c'), '#include "prelude.h"\nint main(void) { return 0; }\n');
    const project = {
      basePath: proj,
      commonTopLevelPath: proj,
      files: [{ absolutePath: path.join(proj, 'module.h'), relativeFilename: 'module.h' }],
    };
    const entry = {
      directory: proj,
      file: path.join(proj, 'main.c'),
      command: `"${gcc}" -I "${proj}" -I "${inc}" -c "${path.join(proj, 'main.c')}" -o "${path.join(proj, 'main.o')}"`,
    };
    const result = mod.createProjectHeaderMacroContext({
      project, rawEntries: [entry], includeDirs: [proj, inc], cacheDir: path.join(tmp, 'cache-missing'), compilerC: gcc,
    });
    check('真实 gcc 缺头文件：仍判 preprocessor-failed 且不生成 -D', result.defines.length === 0 && result.reason === 'preprocessor-failed', { reason: result.reason, defines: result.defines });
  }
  mod.resetHeaderMacroContextCaches();
}

// ---------- 8) 泛用性：任意扩展名定义文件 / 外部定义文件失效 / 源文件 include 变化 / -D 预算 ----------
if (gcc) {
  // 8a) 宏定义在非头文件扩展名的 .def 里（-dD 才能定位）
  {
    const proj = path.join(tmp, 'p4');
    const inc = path.join(proj, 'inc');
    fs.mkdirSync(inc, { recursive: true });
    fs.writeFileSync(path.join(inc, 'prelude.h'), '#include "board.def"\nint nothing;\n');
    fs.writeFileSync(path.join(proj, 'board.def'), '#define DEF_FEATURE 1\n');
    fs.writeFileSync(path.join(proj, 'module.h'), '#if DEF_FEATURE\nint def_on;\n#else\nint def_off;\n#endif\n');
    fs.writeFileSync(path.join(proj, 'main.c'), '#include "prelude.h"\nint main(void){return 0;}\n');
    const project = {
      basePath: proj, commonTopLevelPath: proj,
      files: [{ absolutePath: path.join(proj, 'module.h'), relativeFilename: 'module.h' }],
    };
    const entry = { directory: proj, file: path.join(proj, 'main.c'), command: `"${gcc}" -I "${inc}" -I "${proj}" -c main.c -o main.o` };
    const result = mod.createProjectHeaderMacroContext({
      project, rawEntries: [entry], includeDirs: [inc, proj], cacheDir: path.join(tmp, 'cache4'), compilerC: gcc,
    });
    check('任意扩展名：.def 里的宏进入 -D', result.defines.includes('-DDEF_FEATURE=1'), result.defines);
    check('任意扩展名：定义位置指向 .def 文件', result.definitions.some((d) => d.file.endsWith('board.def') && d.name === 'DEF_FEATURE'), result.definitions);
  }

  // 8b) extraWatchFiles：工程外定义文件变化让 -dM 缓存失效
  {
    const proj = path.join(tmp, 'p5');
    const inc = path.join(proj, 'inc');
    fs.mkdirSync(inc, { recursive: true });
    const external = path.join(tmp, 'external_board.h');
    fs.writeFileSync(external, '#define EXT_FEATURE 1\n');
    fs.writeFileSync(path.join(inc, 'prelude.h'), '#include "external_board.h"\n');
    fs.writeFileSync(path.join(proj, 'module.h'), '#if EXT_FEATURE\nint ext_on;\n#endif\n');
    fs.writeFileSync(path.join(proj, 'main.c'), '#include "prelude.h"\nint main(void){return 0;}\n');
    const project = { basePath: proj, commonTopLevelPath: proj, files: [{ absolutePath: path.join(proj, 'module.h'), relativeFilename: 'module.h' }] };
    const entry = { directory: proj, file: path.join(proj, 'main.c'), command: `"${gcc}" -I "${inc}" -I "${proj}" -I "${tmp}" -c main.c -o main.o` };
    const make = () => mod.createProjectHeaderMacroContext({
      project, rawEntries: [entry], includeDirs: [inc, proj, tmp], cacheDir: path.join(tmp, 'cache5'), compilerC: gcc, extraWatchFiles: [external],
    });
    const first = make();
    check('外部定义文件：先得到 -D', first.defines.includes('-DEXT_FEATURE=1'), first.defines);
    const before = mod.macroContextCacheStats().macroDumps;
    fs.writeFileSync(external, '#define EXT_FEATURE 0\n#define EXT_PADDING 1\n');
    const second = make();
    check('外部定义文件：extraWatchFiles 使 -dM 失效', mod.macroContextCacheStats().macroDumps > before, mod.macroContextCacheStats());
    check('外部定义文件：新值生效', second.defines.includes('-DEXT_FEATURE=0'), second.defines);
  }

  // 8c) 源文件新增 #include → 前置头重新识别（不依赖工程级命令指纹）
  {
    const proj = path.join(tmp, 'p6');
    const inc = path.join(proj, 'inc');
    fs.mkdirSync(inc, { recursive: true });
    fs.writeFileSync(path.join(inc, 'first.h'), 'int first_h;\n');
    fs.writeFileSync(path.join(inc, 'second.h'), '#include "second_cfg.h"\n');
    fs.writeFileSync(path.join(proj, 'second_cfg.h'), '#define SECOND_FEATURE 1\n');
    fs.writeFileSync(path.join(proj, 'module.h'), '#if SECOND_FEATURE\nint second_on;\n#endif\n');
    fs.writeFileSync(path.join(proj, 'main.c'), '#include "first.h"\nint main(void){return 0;}\n');
    const project = { basePath: proj, commonTopLevelPath: proj, files: [{ absolutePath: path.join(proj, 'module.h'), relativeFilename: 'module.h' }] };
    const entry = { directory: proj, file: path.join(proj, 'main.c'), command: `"${gcc}" -I "${inc}" -I "${proj}" -c main.c -o main.o` };
    const make = () => mod.createProjectHeaderMacroContext({
      project, rawEntries: [entry], includeDirs: [inc, proj], cacheDir: path.join(tmp, 'cache6'), compilerC: gcc,
    });
    const before = make();
    check('源文件 include：初始未注入新宏', !before.defines.includes('-DSECOND_FEATURE=1'), before.defines);
    fs.writeFileSync(path.join(proj, 'main.c'), '#include "first.h"\n#include "second.h"\nint main(void){return 0;}\n');
    const after = make();
    check('源文件 include：新增 include 后重新识别前置头', after.defines.includes('-DSECOND_FEATURE=1'), after.defines);
    check('源文件 include：前置头含 second.h', after.preludes.some((p) => p.endsWith('second.h')), after.preludes);
  }

  // 8d) -D 预算超限：按使用次数保留常用宏，而不是整体放弃
  {
    const proj = path.join(tmp, 'p7');
    const inc = path.join(proj, 'inc');
    fs.mkdirSync(inc, { recursive: true });
    const cfg = ['#ifndef BUDGET_H', '#define BUDGET_H'];
    const h1 = ['#ifndef M1_H', '#define M1_H', '#if COMMON_FEATURE', 'int c1;', '#endif'];
    const h2 = ['#ifndef M2_H', '#define M2_H', '#if COMMON_FEATURE', 'int c2;', '#endif'];
    for (let i = 0; i < 900; i++) {
      const name = `FEATURE_LONG_NAME_${String(i).padStart(4, '0')}`;
      cfg.push(`#define ${name} 1`);
      h1.push(`#if ${name}`, `int a${i};`, '#endif');
    }
    cfg.push('#define COMMON_FEATURE 1', '#endif');
    h1.push('#endif');
    h2.push('#endif');
    fs.writeFileSync(path.join(proj, 'budget_cfg.h'), cfg.join('\n') + '\n');
    fs.writeFileSync(path.join(inc, 'prelude.h'), '#include "budget_cfg.h"\n');
    fs.writeFileSync(path.join(proj, 'm1.h'), h1.join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'm2.h'), h2.join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'main.c'), '#include "prelude.h"\nint main(void){return 0;}\n');
    const project = {
      basePath: proj, commonTopLevelPath: proj,
      files: [
        { absolutePath: path.join(proj, 'budget_cfg.h'), relativeFilename: 'budget_cfg.h' },
        { absolutePath: path.join(proj, 'm1.h'), relativeFilename: 'm1.h' },
        { absolutePath: path.join(proj, 'm2.h'), relativeFilename: 'm2.h' },
      ],
    };
    const entry = { directory: proj, file: path.join(proj, 'main.c'), command: `"${gcc}" -I "${inc}" -I "${proj}" -c main.c -o main.o` };
    const result = mod.createProjectHeaderMacroContext({
      project, rawEntries: [entry], includeDirs: [inc, proj], cacheDir: path.join(tmp, 'cache7'), compilerC: gcc,
    });
    const total = result.defines.reduce((n, d) => n + d.length + 1, 0);
    check('-D 预算：仍生成部分宏', result.defines.length > 0 && result.defines.length < 900, result.defines.length);
    check('-D 预算：总长度不超过上限', total <= 24000, total);
    check('-D 预算：保留被多个头使用的宏', result.defines.includes('-DCOMMON_FEATURE=1'), result.defines.slice(0, 5));
    check('-D 预算：记录丢弃数量', result.budgetDropped > 0, result.budgetDropped);
  }
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nheader-macro-context: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
