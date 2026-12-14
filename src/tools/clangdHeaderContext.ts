/**
 * clangd 头文件宏上下文 —— 还原源文件的公共前置头宏环境。
 *
 * 背景：compile_commands.json 只有 .c/.cpp 条目，clangd 打开 .h 时使用 config.yaml 的头文件回退
 * flag。若工程通过 `include.h -> config.h -> config_boombox.h` 注入功能宏，而头文件本身没有
 * `#include "config.h"`，头文件独立分析时这些宏不存在，`#if FUNC_X` 会被判为 0（inactive regions
 * 变灰）。本模块从源文件的公共前置头出发，用真实编译器展开宏，生成只含 `#define` 的上下文头，
 * 供 header fallback 以 `-include` 注入——不直接包含前置头，因此不会触发递归包含。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { tokenizeCommand } from '../build/commandTokens';
import type { CompileCommandEntry } from '../build/compileCommands';
import type { Project } from '../model/types';

const HEADER_EXTENSIONS = new Set(['.h', '.hh', '.hpp', '.hxx', '.h++', '.inl', '.inc', '.ipp', '.tpp']);
const CPP_EXTENSIONS = new Set(['.cc', '.cp', '.cpp', '.cxx', '.c++', '.mm']);
const PRELUDE_SCAN_LINES = 100;
const PRELUDE_MAX_PER_SOURCE = 4;
const PRELUDE_MAX_CANDIDATES = 3;
const MACRO_DUMP_TIMEOUT_MS = 15000;
const MACRO_DUMP_MAX_BUFFER = 32 * 1024 * 1024;

/** 头文件宏上下文生成结果 */
export interface HeaderMacroContextResult {
  /** 生成的上下文头绝对路径（没有可注入宏时为空） */
  path?: string;
  /** 写入的宏数量 */
  macroCount: number;
  /** 上下文文件内容是否变化 */
  changed: boolean;
  /** 内容哈希（仅由宏定义决定；相同宏集合可复用同一文件） */
  hash?: string;
  /** 选中的公共前置头 */
  preludes: string[];
  /** 跳过原因（便于输出通道排查） */
  reason?: string;
  /** 因多前置头取值冲突而跳过的宏数 */
  conflicts: number;
}

export interface HeaderMacroContextOptions {
  project: Project;
  /** 原始构建命令（未做 clang 兼容化；保留 -march 等供真实编译器展开宏） */
  rawEntries: CompileCommandEntry[];
  /** 工程 include 搜索目录（绝对路径） */
  includeDirs: string[];
  /** 扩展缓存根目录（上下文写入 <cacheDir>/header-context/） */
  cacheDir: string;
  /** 已解析的 C / C++ 编译器路径 */
  compilerC?: string;
  compilerCpp?: string;
}

interface PreludeCandidate {
  file: string;
  count: number;
  sample: CompileCommandEntry;
}

/** 路径比较键（Windows 大小写不敏感；统一斜杠） */
function pathKey(p: string): string {
  return path.normalize(p).replace(/\\/g, '/').toLowerCase();
}

function isHeaderFile(file: string): boolean {
  return HEADER_EXTENSIONS.has(path.extname(file).toLowerCase());
}

function isCppSource(file: string): boolean {
  return CPP_EXTENSIONS.has(path.extname(file).toLowerCase());
}

/** 把 include 文本解析为绝对路径（源文件目录优先，其次工程 include 目录） */
function resolveInclude(fromFile: string, include: string, includeDirs: string[]): string | undefined {
  const candidates = [path.resolve(path.dirname(fromFile), include), ...includeDirs.map((d) => path.resolve(d, include))];
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return path.normalize(c);
    } catch {
      // 继续尝试
    }
  }
  return undefined;
}

/** 读取源文件开头的引号 include（遇到第一行代码即停止；避免把函数体内的 include 当成前置头） */
function readSourcePreludes(entry: CompileCommandEntry, includeDirs: string[]): string[] {
  let text: string;
  try {
    text = fs.readFileSync(entry.file, 'utf-8');
  } catch {
    return [];
  }
  if (text.length > 64 * 1024) text = text.slice(0, 64 * 1024);
  // 只处理开头：先去掉块注释，避免注释里的 #include 被误识别
  text = text.replace(/^\uFEFF/, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const lines = text.split(/\r?\n/).slice(0, PRELUDE_SCAN_LINES);
  const out: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('//')) continue;
    const inc = t.match(/^#\s*include\s*"([^"]+)"/);
    if (inc) {
      const abs = resolveInclude(entry.file, inc[1], includeDirs);
      if (abs && isHeaderFile(abs) && !out.includes(abs)) out.push(abs);
      if (out.length >= PRELUDE_MAX_PER_SOURCE) break;
      continue;
    }
    // 其它预处理指令（#define/#if/#pragma 等）继续向后找 include
    if (/^#\s*[A-Za-z]/.test(t)) continue;
    // 第一行实际代码：前置头区结束
    break;
  }
  return out;
}

/**
 * 从真实编译单元中识别公共前置头。
 * 只认引号包含、存在且是头文件的路径；按“被多少个源文件在开头包含”排序。
 */
export function detectProjectPreludes(
  rawEntries: CompileCommandEntry[],
  includeDirs: string[],
): PreludeCandidate[] {
  if (!rawEntries.length) return [];
  const groups = new Map<string, { file: string; count: number; sample: CompileCommandEntry; firstOrder: number }>();
  rawEntries.forEach((entry, index) => {
    for (const file of readSourcePreludes(entry, includeDirs)) {
      const key = pathKey(file);
      const existing = groups.get(key);
      if (existing) existing.count++;
      else groups.set(key, { file, count: 1, sample: entry, firstOrder: index });
    }
  });
  const n = rawEntries.length;
  const minCount = n <= 1 ? 1 : Math.max(2, Math.ceil(n * 0.3));
  let candidates = [...groups.values()]
    .filter((g) => g.count >= minCount)
    .sort((a, b) => (b.count - a.count) || (a.firstOrder - b.firstOrder))
    .slice(0, PRELUDE_MAX_CANDIDATES);
  // 只有一个编译单元时允许使用它唯一的开头 include；多个单元但无公共前置头时保持现状
  if (!candidates.length && n === 1) {
    candidates = [...groups.values()].slice(0, 1);
  }
  return candidates.map((g) => ({ file: g.file, count: g.count, sample: g.sample }));
}

/** 工程头文件（Unit 中的头文件 + 公共前置头）；去重、只保留存在的文件 */
export function collectProjectHeaderFiles(project: Project, preludes: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (file: string): void => {
    if (!isHeaderFile(file)) return;
    const key = pathKey(file);
    if (seen.has(key)) return;
    try {
      if (!fs.statSync(file).isFile()) return;
    } catch {
      return;
    }
    seen.add(key);
    out.push(path.normalize(file));
  };
  for (const f of project.files) add(f.absolutePath);
  for (const p of preludes) add(p);
  return out;
}

/** 头文件条件宏使用 / include guard 集合 */
export interface HeaderMacroNeeds {
  /** 在 #if/#ifdef/#ifndef/#elif 中出现过的标识符 */
  used: Set<string>;
  /** include guard 宏（绝不能注入，否则会把头文件自身整体跳过） */
  guards: Set<string>;
}

const CONDITIONAL_KEYWORDS = new Set(['defined', 'if', 'ifdef', 'ifndef', 'elif', 'true', 'false']);

function collectIdentifiers(expr: string): string[] {
  return [...expr.matchAll(/\b[A-Za-z_][A-Za-z0-9_]*\b/g)]
    .map((m) => m[0])
    .filter((name) => !CONDITIONAL_KEYWORDS.has(name));
}

/** 读取工程头文件中的条件宏与 include guard */
export function collectHeaderMacroNeeds(headerFiles: string[]): HeaderMacroNeeds {
  const used = new Set<string>();
  const guards = new Set<string>();
  for (const file of headerFiles) {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, '');
    } catch {
      continue;
    }
    for (const m of text.matchAll(/^\s*#\s*(?:if|ifdef|ifndef|elif)\b(.*)$/gm)) {
      for (const name of collectIdentifiers(m[1])) used.add(name);
    }
    const head = text.slice(0, 8192);
    const guardPatterns = [
      /^\s*#\s*ifndef\s+([A-Za-z_][A-Za-z0-9_]*)\s*\r?\n\s*#\s*define\s+\1\b/m,
      /^\s*#\s*if\s+!\s*defined\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*\r?\n\s*#\s*define\s+\1\b/m,
    ];
    for (const re of guardPatterns) {
      const m = head.match(re);
      if (m) guards.add(m[1]);
    }
  }
  return { used, guards };
}

/** 从 -dM 输出解析宏名 → 完整定义行 */
export function parseMacroDump(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^#define\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
    if (m) out.set(m[1], line.trimEnd());
  }
  return out;
}

/** 取宏替换体（用于补齐宏值依赖） */
function macroReplacement(line: string): string {
  const m = line.match(/^#define\s+[A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?\s*([\s\S]*)$/);
  return m ? m[1] : '';
}

/**
 * 选择注入宏：只保留头文件条件表达式实际用到的宏，并递归补齐宏值依赖。
 * 排除 baseline 已有的宏（编译命令 -D / 编译器内建）、include guard、冲突宏与双下划线内建宏。
 */
export function selectContextMacros(
  withDump: string,
  baselineDump: string,
  needs: HeaderMacroNeeds,
  conflicts: Set<string> = new Set(),
): string[] {
  const withMap = parseMacroDump(withDump);
  const baselineNames = new Set(parseMacroDump(baselineDump).keys());
  const selected = new Set<string>();
  const canUse = (name: string): boolean => {
    if (baselineNames.has(name) || needs.guards.has(name) || conflicts.has(name)) return false;
    if (name.startsWith('__')) return false; // __cplusplus / __GNUC__ 等由前端按语言定义，手工注入会改变语义
    return withMap.has(name);
  };
  /** 递归收集宏及其值依赖；依赖被冲突/guard 阻断时返回 undefined（整个宏跳过） */
  const closure = (name: string, stack: Set<string>): Set<string> | undefined => {
    if (!canUse(name)) return undefined;
    if (stack.has(name)) return new Set(); // 循环引用：由调用方保留已加入的项
    const deps = collectIdentifiers(macroReplacement(withMap.get(name) ?? ''));
    const out = new Set<string>([name]);
    const nextStack = new Set(stack);
    nextStack.add(name);
    for (const dep of deps) {
      if (baselineNames.has(dep)) continue; // 编译命令 -D / 前端内建：已经可用
      if (!withMap.has(dep)) continue; // 非宏标识符 / 由前端提供：保持原样
      if (needs.guards.has(dep) || conflicts.has(dep)) return undefined;
      const sub = closure(dep, nextStack);
      if (!sub) return undefined;
      for (const s of sub) out.add(s);
    }
    return out;
  };
  for (const name of needs.used) {
    if (!canUse(name)) continue;
    const c = closure(name, new Set());
    if (!c) continue;
    for (const n of c) selected.add(n);
  }
  return [...selected].sort().map((name) => withMap.get(name) as string);
}

/** 生成只含宏定义的上下文头（不包含任何 #include，避免递归包含） */
export function buildContextHeader(macroLines: string[], hash: string): string {
  if (!macroLines.length) return '';
  const guard = `CB_HEADER_MACRO_CONTEXT_${hash.replace(/[^0-9A-Fa-f]/g, '').toUpperCase()}`;
  return [
    '/* Generated by Code::Blocks extension — header macro context. Do not edit. */',
    `#ifndef ${guard}`,
    `#define ${guard}`,
    '',
    ...macroLines,
    '',
    `#endif // ${guard}`,
    '',
  ].join('\n');
}

function contentHash(macroLines: string[]): string {
  return crypto.createHash('sha1').update(macroLines.join('\n')).digest('hex').slice(0, 12);
}

function writeIfChanged(file: string, content: string): boolean {
  let old = '';
  try {
    old = fs.readFileSync(file, 'utf-8');
  } catch {
    old = '';
  }
  if (old === content) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, content, 'utf-8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.writeFileSync(file, content, 'utf-8');
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    }
  }
  return true;
}

export interface MacroDumpCommand {
  program: string;
  args: string[];
}

/**
 * 把一条真实编译命令改造成 `compiler -E -dM ... -`：
 * 去掉 -c / -o / 依赖输出 / 源文件 token，保留 -I/-D/-U/-include 等预处理参数。
 */
export function buildMacroDumpCommand(
  entry: CompileCommandEntry,
  compilerPath: string,
  language: 'c' | 'c++',
  includeHeader?: string,
): MacroDumpCommand | undefined {
  if (!compilerPath) return undefined;
  const tokens = tokenizeCommand(entry.command);
  if (!tokens.length) return undefined;
  if (tokens.some((t) => t.value.startsWith('@'))) return undefined; // 响应文件无法安全拆出源文件
  const sourceKey = pathKey(entry.file);
  const args: string[] = [];
  const dropWithNext = new Set(['-o', '-MF', '-MT', '-MQ', '-x']);
  const dropSelf = new Set(['-c', '-MD', '-MMD', '-MP', '-M', '-MM', '-E', '-dM', '-fsyntax-only']);
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (dropSelf.has(t.value)) continue;
    if (dropWithNext.has(t.value)) { i++; continue; }
    const candidateKey = path.isAbsolute(t.value) ? pathKey(t.value) : pathKey(path.resolve(entry.directory, t.value));
    if (candidateKey === sourceKey) continue;
    args.push(t.value);
  }
  if (includeHeader) args.push('-include', includeHeader);
  args.push('-E', '-dM', '-x', language, '-');
  return { program: compilerPath, args };
}

function runMacroDump(cmd: MacroDumpCommand, cwd: string): string | undefined {
  let r: ReturnType<typeof spawnSync>;
  try {
    r = spawnSync(cmd.program, cmd.args, {
      cwd,
      encoding: 'utf-8',
      timeout: MACRO_DUMP_TIMEOUT_MS,
      maxBuffer: MACRO_DUMP_MAX_BUFFER,
      windowsHide: true,
    });
  } catch {
    return undefined;
  }
  if (r.status !== 0 || typeof r.stdout !== 'string' || !r.stdout.trim()) return undefined;
  return r.stdout;
}

/** 提取可安全写入头文件 fallback 的预处理参数（-D/-U/-include/-imacros/-std=） */
export interface PreprocessorFlagResult {
  flags: string[];
  /** 同一宏/选项出现不同值时被跳过的名称（供日志） */
  conflicts: string[];
}

export function extractHeaderPreprocessorFlags(entries: CompileCommandEntry[]): PreprocessorFlagResult {
  const values = new Map<string, { raw: string[]; conflict: boolean }>();
  const order: string[] = [];
  const add = (key: string, raw: string[]): void => {
    const existing = values.get(key);
    if (!existing) {
      values.set(key, { raw, conflict: false });
      order.push(key);
      return;
    }
    if (existing.raw.join('\u0000') !== raw.join('\u0000')) existing.conflict = true;
  };
  for (const entry of entries) {
    const tokens = tokenizeCommand(entry.command);
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.value === '-D' || t.value === '-U') {
        const next = tokens[i + 1];
        if (next && !next.value.startsWith('-')) {
          const name = next.value.split('=')[0];
          add(`${t.value}:${name}`, [t.value, next.value]);
          i++;
        }
      } else if (t.value.startsWith('-D') || t.value.startsWith('-U')) {
        const name = t.value.slice(2).split('=')[0];
        if (name) add(`${t.value.slice(0, 2)}:${name}`, [t.value]);
      } else if (t.value === '-include' || t.value === '-imacros') {
        const next = tokens[i + 1];
        if (next) {
          add(`${t.value}:${next.value}`, [t.value, next.value]);
          i++;
        }
      } else if (t.value.startsWith('-std=')) {
        add('-std', [t.value]);
      }
    }
  }
  const flags: string[] = [];
  const conflicts: string[] = [];
  for (const key of order) {
    const v = values.get(key);
    if (!v) continue;
    if (v.conflict) {
      conflicts.push(key.replace(/^-D:|-U:/, ''));
      continue;
    }
    flags.push(...v.raw);
  }
  return { flags, conflicts };
}

/** 生成单个工程的宏上下文头；失败/无公共前置头时返回原因 */
export function createProjectHeaderMacroContext(options: HeaderMacroContextOptions): HeaderMacroContextResult {
  const preludes = detectProjectPreludes(options.rawEntries, options.includeDirs);
  if (!preludes.length) return { macroCount: 0, changed: false, preludes: [], conflicts: 0, reason: 'no-common-prelude' };
  const headerFiles = collectProjectHeaderFiles(options.project, preludes.map((p) => p.file));
  const needs = collectHeaderMacroNeeds(headerFiles);
  if (!needs.used.size) return { macroCount: 0, changed: false, preludes: preludes.map((p) => p.file), conflicts: 0, reason: 'no-conditional-macros' };

  const merged = new Map<string, string>();
  const baselineNames = new Set<string>();
  const conflicts = new Set<string>();
  let successfulDump = false;
  for (const prelude of preludes) {
    const language: 'c' | 'c++' = isCppSource(prelude.sample.file) ? 'c++' : 'c';
    const compilerPath = language === 'c++'
      ? (options.compilerCpp || options.compilerC)
      : (options.compilerC || options.compilerCpp);
    if (!compilerPath) continue;
    const withCmd = buildMacroDumpCommand(prelude.sample, compilerPath, language, prelude.file);
    const baseCmd = buildMacroDumpCommand(prelude.sample, compilerPath, language);
    if (!withCmd || !baseCmd) continue;
    const withDump = runMacroDump(withCmd, prelude.sample.directory);
    const baseDump = runMacroDump(baseCmd, prelude.sample.directory);
    if (withDump === undefined || baseDump === undefined) continue;
    successfulDump = true;
    for (const name of parseMacroDump(baseDump).keys()) baselineNames.add(name);
    for (const [name, line] of parseMacroDump(withDump)) {
      if (baselineNames.has(name)) continue;
      const existing = merged.get(name);
      if (existing !== undefined && existing !== line) conflicts.add(name);
      else if (existing === undefined) merged.set(name, line);
    }
  }
  if (!successfulDump) return { macroCount: 0, changed: false, preludes: preludes.map((p) => p.file), conflicts: 0, reason: 'preprocessor-failed' };

  const withDump = [...merged.values()].join('\n');
  // baseline 只用于排除命令行的 -D/编译器内建宏；单个文本即可（名字集合已合并到 baselineNames）
  const baselineDump = [...baselineNames].map((n) => `#define ${n}`).join('\n');
  const lines = selectContextMacros(withDump, baselineDump, needs, conflicts);
  if (!lines.length) return { macroCount: 0, changed: false, preludes: preludes.map((p) => p.file), conflicts: conflicts.size, reason: 'no-used-macros' };

  const hash = contentHash(lines);
  const outDir = path.join(options.cacheDir, 'header-context');
  const outPath = path.join(outDir, `context-${hash}.h`);
  const content = buildContextHeader(lines, hash);
  const changed = writeIfChanged(outPath, content);
  return { path: outPath, macroCount: lines.length, changed, hash, preludes: preludes.map((p) => p.file), conflicts: conflicts.size };
}

/** 多工程宏上下文：相同宏集合/flag 合并，不同且根目录重叠时安全跳过 */
export interface HeaderContextBinding {
  project: Project;
  context: HeaderMacroContextResult;
  flags: string[];
}

export interface HeaderContextVariant {
  pathMatch: string;
  flags: string[];
}

function commonAncestorDir(dirs: string[]): string {
  if (!dirs.length) return '';
  const norm = dirs.map((d) => path.resolve(d).split(path.sep));
  const first = norm[0];
  const prefix: string[] = [];
  for (let i = 0; i < first.length; i++) {
    const seg = first[i].toLowerCase();
    if (norm.every((p) => (p[i] ?? '').toLowerCase() === seg)) prefix.push(first[i]);
    else break;
  }
  let dir = prefix.join(path.sep);
  if (!dir.endsWith(path.sep)) dir += path.sep;
  return dir;
}

export function buildHeaderContextVariants(
  bindings: HeaderContextBinding[],
): { variants: HeaderContextVariant[]; warning?: string } {
  const valid = bindings.filter((b) => !!b.context.path);
  if (!valid.length) return { variants: [] };
  const groups = new Map<string, { path: string; flags: string[]; roots: string[] }>();
  for (const b of valid) {
    const ctxPath = b.context.path as string;
    const flagsKey = JSON.stringify(b.flags);
    const key = `${ctxPath}\u0000${flagsKey}`;
    const root = b.project.commonTopLevelPath || b.project.basePath;
    const g = groups.get(key);
    if (g) {
      if (!g.roots.some((r) => pathKey(r) === pathKey(root))) g.roots.push(root);
    } else {
      groups.set(key, { path: ctxPath, flags: b.flags, roots: [root] });
    }
  }
  const all = [...groups.values()];
  const normRoot = (r: string): string => path.resolve(r).replace(/\\/g, '/').replace(/\/+$/, '');
  const rootKey = (r: string): string => normRoot(r).toLowerCase();
  const overlaps = (a: string, b: string): boolean => {
    const ka = rootKey(a);
    const kb = rootKey(b);
    return ka === kb || ka.startsWith(kb + '/') || kb.startsWith(ka + '/');
  };
  if (all.length > 1) {
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        if (all[i].roots.some((a) => all[j].roots.some((b) => overlaps(a, b)))) {
          return { variants: [], warning: 'multiple projects with overlapping roots have different header macro contexts; auto context skipped' };
        }
      }
    }
  }
  const pathMatchFor = (roots: string[]): string => {
    const unique = [...new Set(roots.map((r) => {
      const n = normRoot(r);
      return n.replace(/^([A-Z]):/, (_m, d: string) => `${d.toLowerCase()}:`);
    }))];
    const escaped = unique.map((r) => r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const body = escaped.length === 1 ? escaped[0] : `(?:${escaped.join('|')})`;
    return `${body}/.*\\.(h|hpp|hh|hxx|inl)$`;
  };
  const variants: HeaderContextVariant[] = [];
  if (all.length === 1) {
    // 同一宏上下文覆盖全部工程：优先用公共祖先；跨盘/无公共祖先时用根目录 alternation
    const common = all[0].roots.length > 1 ? commonAncestorDir(all[0].roots) : '';
    const roots = common && common !== path.sep ? [common] : all[0].roots;
    variants.push({ pathMatch: pathMatchFor(roots), flags: all[0].flags });
  } else {
    for (const g of all) variants.push({ pathMatch: pathMatchFor(g.roots), flags: g.flags });
  }
  return { variants };
}

/** 清理当前 scope 不再引用的旧上下文头；返回删除数量 */
export function pruneHeaderContextCache(cacheDir: string, keep: Set<string>): number {
  const dir = path.join(cacheDir, 'header-context');
  let removed = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !/^context-[0-9a-f]+\.h$/i.test(e.name)) continue;
      const full = path.join(dir, e.name);
      if (keep.has(path.normalize(full))) continue;
      try {
        fs.rmSync(full, { force: true });
        removed++;
      } catch {
        // 忽略：下次生成继续尝试
      }
    }
  } catch {
    // 目录不存在/不可读：忽略
  }
  return removed;
}
