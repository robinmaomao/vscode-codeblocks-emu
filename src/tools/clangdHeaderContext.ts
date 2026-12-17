/**
 * clangd 头文件宏上下文 —— 还原源文件的公共前置头宏环境。
 *
 * 背景：compile_commands.json 只有 .c/.cpp 条目，clangd 打开 .h 时使用 config.yaml 的头文件回退
 * flag。若工程通过「主头文件 → 配置头 → 板级配置头」这类 include 链注入功能宏，而目标头文件本身
 * 没有包含配置头，头文件独立分析时这些宏不存在，`#if FEATURE_X` 会被判为 0（inactive regions
 * 变灰）。本模块从源文件的公共前置头出发，用真实编译器展开宏，把选中的宏转换成 `-DNAME=value`
 * 写入 header fallback。
 *
 * 这里的判定完全不依赖具体文件名/扩展名：任何被 include 链包含、且参与条件表达式的宏都会进入
 * 上下文；宏定义位置由编译器 `-dD` 或工程头扫描得出，可以是任意文件名。
 *
 * 为什么不再生成 `-include context.h`：clangd 会把宏定义位置归到该上下文文件，Go to Definition
 * 因而跳到扩展缓存目录。`-D` 宏来自命令行，clangd 不返回定义位置；原头文件位置由
 * `MacroNavigationIndex` + DefinitionProvider 补充。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { tokenizeCommand } from '../build/commandTokens';
import type { CompileCommandEntry } from '../build/compileCommands';
import type { Project } from '../model/types';
import { HEADER_PATH_MATCH_EXTENSIONS, isHeaderExtension } from './clangdHeaderExtensions';

const CPP_EXTENSIONS = new Set(['.cc', '.cp', '.cpp', '.cxx', '.c++', '.mm']);
const PRELUDE_SCAN_LINES = 100;
const PRELUDE_MAX_PER_SOURCE = 4;
const PRELUDE_MAX_CANDIDATES = 3;
const MACRO_DUMP_TIMEOUT_MS = 15000;
const MACRO_DUMP_MAX_BUFFER = 64 * 1024 * 1024;
/** 单个工程写入 clangd 配置的 -D flags 保守长度上限，避免 Windows 命令行过长导致整体失败 */
const MAX_DEFINE_FLAGS_CHARS = 24000;

/** 宏定义原始位置（1-based 行号；VS Code Position 使用 line - 1） */
export interface MacroDefinitionLocation {
  name: string;
  file: string;
  line: number;
  column: number;
}

/** 头文件宏上下文生成结果 */
export interface HeaderMacroContextResult {
  /** 可直接写入 clangd CompileFlags.Add 的 -D 参数 */
  defines: string[];
  /** 注入宏数量 */
  macroCount: number;
  /** 选中的公共前置头 */
  preludes: string[];
  /** 每个被注入宏的原始定义位置（供 DefinitionProvider 导航） */
  definitions: MacroDefinitionLocation[];
  /** 跳过原因（便于输出通道排查） */
  reason?: string;
  /** 因多前置头取值冲突而跳过的宏数 */
  conflicts: number;
  /** 因 `-D` 长度上限而未注入的宏数（按使用次数保留最常用的部分） */
  budgetDropped: number;
}

// ———— 会话级缓存：保存头文件时只重算受影响的部分 ————

interface SourcePreludeCacheEntry {
  /** 源文件 stat（内容变化即失效；与工程/命令结构无关） */
  mtimeMs: number;
  size: number;
  /** include 搜索目录签名（目录变化会改变引号 include 的解析结果） */
  includeSignature: string;
  /** 该源文件开头包含的头文件绝对路径 */
  preludes: string[];
}
interface FileNeedsCacheEntry {
  mtimeMs: number;
  size: number;
  needs: HeaderMacroNeeds;
}
interface FileDefsCacheEntry {
  mtimeMs: number;
  size: number;
  definitions: MacroDefinitionLocation[];
}
interface MacroDumpCacheEntry {
  key: string;
  dump: string | undefined;
}

const sourcePreludeCache = new Map<string, SourcePreludeCacheEntry>();
const fileNeedsCache = new Map<string, FileNeedsCacheEntry>();
const fileDefsCache = new Map<string, FileDefsCacheEntry>();
const macroDumpCache = new Map<string, MacroDumpCacheEntry>();
const CACHE_MAX_ENTRIES = 256;

let compilerDumpCalls = 0;
let compilerDefinitionDumpCalls = 0;

/** 清空宏上下文缓存（全量生成 / 编译器或工程结构变化时调用） */
export function resetHeaderMacroContextCaches(): void {
  sourcePreludeCache.clear();
  fileNeedsCache.clear();
  fileDefsCache.clear();
  macroDumpCache.clear();
  compilerDumpCalls = 0;
  compilerDefinitionDumpCalls = 0;
}

/** 缓存与编译器调用统计（测试/诊断用） */
export function macroContextCacheStats(): {
  macroDumps: number; definitionDumps: number; preludes: number; needs: number; sources: number;
} {
  return {
    macroDumps: compilerDumpCalls,
    definitionDumps: compilerDefinitionDumpCalls,
    preludes: fileDefsCache.size,
    needs: fileNeedsCache.size,
    sources: sourcePreludeCache.size,
  };
}

function trimCache(map: Map<string, unknown>): void {
  if (map.size <= CACHE_MAX_ENTRIES) return;
  const first = map.keys().next();
  if (!first.done) map.delete(first.value);
}

export interface HeaderMacroContextOptions {
  project: Project;
  /** 原始构建命令（未做 clang 兼容化；保留 -march 等供真实编译器展开宏） */
  rawEntries: CompileCommandEntry[];
  /** 工程 include 搜索目录（绝对路径） */
  includeDirs: string[];
  /** 扩展缓存根目录（仅用于清理旧版 <cacheDir>/header-context/ 产物） */
  cacheDir: string;
  /** 已解析的 C / C++ 编译器路径 */
  compilerC?: string;
  compilerCpp?: string;
  /**
   * 额外纳入失效指纹的文件（通常是上次生成的宏定义文件，可能位于工程外/SDK 目录）。
   * `-dM` 展开的是整条 include 链，链上的外部头改动必须让缓存失效。
   */
  extraWatchFiles?: string[];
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
  return isHeaderExtension(path.extname(file));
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
  const includeSignature = includeDirs.map((d) => pathKey(d)).join('\u0000');
  const key = pathKey(entry.file);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(entry.file);
  } catch {
    return [];
  }
  const cached = sourcePreludeCache.get(key);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size && cached.includeSignature === includeSignature) {
    return cached.preludes;
  }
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
  sourcePreludeCache.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, includeSignature, preludes: out });
  trimCache(sourcePreludeCache);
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
  /** 每个宏被多少个头文件的条件表达式使用（用于 -D 预算不足时优先保留常用宏） */
  counts?: Map<string, number>;
}

const CONDITIONAL_KEYWORDS = new Set(['defined', 'if', 'ifdef', 'ifndef', 'elif', 'true', 'false']);

function collectIdentifiers(expr: string): string[] {
  return [...expr.matchAll(/\b[A-Za-z_][A-Za-z0-9_]*\b/g)]
    .map((m) => m[0])
    .filter((name) => !CONDITIONAL_KEYWORDS.has(name));
}

/** 解析单个头文件的条件宏与 include guard */
function parseHeaderMacroNeeds(text: string): HeaderMacroNeeds {
  const used = new Set<string>();
  const guards = new Set<string>();
  for (const m of text.matchAll(/^\s*#\s*(?:if|ifdef|ifndef|elif)\b(.*)$/gm)) {
    for (const name of collectIdentifiers(m[1])) used.add(name);
  }
  const head = text.slice(0, 8192);
  const guardPatterns = [
    /^\s*#\s*ifndef\s+([A-Za-z_][A-Za-z0-9_]*)\s*\r?\n\s*#\s*define\s+\1\b/m,
    /^\s*#\s*if\s*!\s*defined\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*\r?\n\s*#\s*define\s+\1\b/m,
  ];
  for (const re of guardPatterns) {
    const m = head.match(re);
    if (m) guards.add(m[1]);
  }
  return { used, guards };
}

/** 读取单个头文件的条件宏（按 mtime + size 缓存；改一个宏定义头时只重读它） */
function collectHeaderMacroNeedsForFile(file: string): HeaderMacroNeeds | undefined {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return undefined;
  }
  if (!stat.isFile()) return undefined;
  const key = pathKey(file);
  const cached = fileNeedsCache.get(key);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.needs;
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, '');
  } catch {
    return undefined;
  }
  const needs = parseHeaderMacroNeeds(text);
  fileNeedsCache.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, needs });
  trimCache(fileNeedsCache);
  return needs;
}

/** 读取工程头文件中的条件宏与 include guard */
export function collectHeaderMacroNeeds(headerFiles: string[]): HeaderMacroNeeds {
  const used = new Set<string>();
  const guards = new Set<string>();
  const counts = new Map<string, number>();
  for (const file of headerFiles) {
    const needs = collectHeaderMacroNeedsForFile(file);
    if (!needs) continue;
    for (const name of needs.used) {
      used.add(name);
      // 按“多少个头文件使用”计数（同一文件内多次使用只记一次）
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    for (const name of needs.guards) guards.add(name);
  }
  return { used, guards, counts };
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

/** 从 `#define NAME...` 行取宏名 */
function macroNameFromDefineLine(line: string): string | undefined {
  return line.match(/^#define\s+([A-Za-z_][A-Za-z0-9_]*)\b/)?.[1];
}

/**
 * 把选中的宏定义行转换成 clangd 命令行参数。
 *
 * 空宏必须写成 `-DNAME=`：裸 `-DNAME` 会被 GCC/Clang 当作 `-DNAME=1`，改变条件分支语义。
 * 函数宏的参数表必须紧贴宏名；替换体中的空格保留为一个 argv 元素。
 */
export function buildMacroDefineFlags(macroLines: string[]): string[] {
  const out: string[] = [];
  for (const line of macroLines) {
    const m = line.match(/^#define\s+([A-Za-z_][A-Za-z0-9_]*)(\([^)]*\))?[ \t]*([\s\S]*)$/);
    if (!m) continue;
    const body = m[3].replace(/\s+$/, '');
    if (/[\r\n\0]/.test(body)) continue;
    out.push(`-D${m[1]}${m[2] ?? ''}=${body}`);
  }
  return out;
}

/** 解码 GCC/Clang 行标记里的 C 风格路径（主要处理 Windows 的 `\\` 与 `\"`） */
function decodePreprocessorPath(raw: string): string {
  // GCC/Clang 只转义反斜杠与双引号；其它反斜杠保持原样，避免把单反斜杠 Windows 路径吃掉。
  return raw.replace(/\\([\\"])/g, '$1');
}

/**
 * 解析 `compiler -E -dD` 输出中的宏定义位置。
 *
 * `-dD` 会输出 `# <line> "<file>"` 行标记，随后是预处理后的行与 `#define` 指令。
 * 只保留 keep 中的宏；同名宏以最后一个仍生效的定义为准（`#undef` 会清除）。
 */
export function parseMacroDefinitionDump(text: string, keep?: Set<string>): Map<string, MacroDefinitionLocation> {
  const out = new Map<string, MacroDefinitionLocation>();
  let file = '';
  let line = 1;
  for (const raw of text.split(/\r?\n/)) {
    const marker = raw.match(/^#\s+(\d+)\s+"((?:\\.|[^"\\])*)"/);
    if (marker) {
      file = decodePreprocessorPath(marker[2]);
      line = Number(marker[1]);
      continue;
    }
    if (!file || /^<.*>$/.test(file)) {
      line++;
      continue;
    }
    const def = raw.match(/^#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
    if (def) {
      const name = def[1];
      if (!keep || keep.has(name)) {
        out.set(name, { name, file: path.normalize(file), line, column: 0 });
      }
      line++;
      continue;
    }
    const undef = raw.match(/^#\s*undef\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
    if (undef) out.delete(undef[1]);
    line++;
  }
  return out;
}

/**
 * `-dD` 不可用时的保底：直接扫描工程头文件中的 `#define NAME`。
 * 不处理注释/条件分支，只用于让工程内的宏定义仍可导航；正常路径优先 `-dD`。
 * 按 mtime + size 缓存解析结果：保存一个头文件只重读它一个。
 */
function scanMacroDefinitionsInHeaders(files: string[], names: Set<string>): Map<string, MacroDefinitionLocation> {
  const out = new Map<string, MacroDefinitionLocation>();
  if (!names.size) return out;
  for (const file of files) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    const key = pathKey(file);
    let entry = fileDefsCache.get(key);
    if (!entry || entry.mtimeMs !== stat.mtimeMs || entry.size !== stat.size) {
      let text: string;
      try {
        text = fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, '');
      } catch {
        continue;
      }
      const definitions: MacroDefinitionLocation[] = [];
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^\s*#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
        if (!m) continue;
        definitions.push({ name: m[1], file: path.normalize(file), line: i + 1, column: 0 });
      }
      entry = { mtimeMs: stat.mtimeMs, size: stat.size, definitions };
      fileDefsCache.set(key, entry);
      trimCache(fileDefsCache);
    }
    for (const d of entry.definitions) {
      if (names.has(d.name) && !out.has(d.name)) out.set(d.name, d);
    }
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

export interface MacroDumpCommand {
  program: string;
  args: string[];
}

/**
 * 把一条真实编译命令改造成 `compiler -E -dM|-dD ... -`：
 * 去掉 -c / -o / 依赖输出 / 源文件 token，保留 -I/-D/-U/-include 等预处理参数。
 */
export function buildMacroDumpCommand(
  entry: CompileCommandEntry,
  compilerPath: string,
  language: 'c' | 'c++',
  includeHeader?: string,
  dumpMode: 'dM' | 'dD' = 'dM',
): MacroDumpCommand | undefined {
  if (!compilerPath) return undefined;
  const tokens = tokenizeCommand(entry.command);
  if (!tokens.length) return undefined;
  if (tokens.some((t) => t.value.startsWith('@'))) return undefined; // 响应文件无法安全拆出源文件
  const sourceKey = pathKey(entry.file);
  const args: string[] = [];
  const dropWithNext = new Set(['-o', '-MF', '-MT', '-MQ', '-x']);
  const dropSelf = new Set(['-c', '-MD', '-MMD', '-MP', '-M', '-MM', '-E', '-dM', '-dD', '-fsyntax-only']);
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (dropSelf.has(t.value)) continue;
    if (dropWithNext.has(t.value)) { i++; continue; }
    const candidateKey = path.isAbsolute(t.value) ? pathKey(t.value) : pathKey(path.resolve(entry.directory, t.value));
    if (candidateKey === sourceKey) continue;
    args.push(t.value);
  }
  if (includeHeader) args.push('-include', includeHeader);
  args.push('-E', `-${dumpMode}`, '-x', language, '-');
  return { program: compilerPath, args };
}

function runMacroDump(cmd: MacroDumpCommand, cwd: string, definitionMode = false): string | undefined {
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
  if (r.error || r.signal || typeof r.status !== 'number' || typeof r.stdout !== 'string' || !r.stdout.trim()) return undefined;
  if (r.status !== 0) {
    // GCC/Clang 在配置头触发 #error（或 -Werror 把警告升级为错误）时退出码非 0，但 -E -dM/-dD
    // 仍会把完整宏表/行标记与 #define 写到 stdout。只有 stdout 确实像可用转储才接受；
    // 致命错误（缺头文件、非法参数等）stdout 为空，保持返回 undefined。
    const usable = definitionMode
      ? /^#\s+\d+\s+"/m.test(r.stdout)
      : /^#define\s+[A-Za-z_][A-Za-z0-9_]*\b/m.test(r.stdout);
    if (!usable) return undefined;
  }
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

/** 宏展开命令的缓存签名（编译器 + 参数 + 命令行 -include 文件 mtime） */
function macroDumpCommandSignature(cmd: MacroDumpCommand, cwd: string): string {
  const parts = [cmd.program, ...cmd.args];
  for (let i = 0; i < cmd.args.length; i++) {
    if (cmd.args[i] !== '-include' && cmd.args[i] !== '-imacros') continue;
    const file = cmd.args[i + 1];
    if (!file) continue;
    const abs = path.isAbsolute(file) ? file : path.resolve(cwd, file);
    try {
      const st = fs.statSync(abs);
      parts.push(`${abs}:${st.mtimeMs}:${st.size}`);
    } catch {
      parts.push(`${abs}:missing`);
    }
  }
  return crypto.createHash('sha1').update(parts.join('\u0000')).digest('hex');
}

/**
 * 参与 `-dM` 展开的文件集合的 stat 指纹。
 *
 * `-dM` 展开的是「源文件 → 前置头 → 配置头 → …」整条 include 链，链上任一文件改动都会改变宏值，
 * 而命令签名只包含命令行上的 `-include` 文件。因此把工程头文件、前置头，以及上次生成的宏定义文件
 * （可能在工程外/SDK 目录）的 mtime/size 一并纳入缓存键：改宏定义头立即失效，编辑 .c 源文件仍命中。
 */
function headerFilesSignature(files: string[]): string {
  const hash = crypto.createHash('sha1');
  for (const file of files) {
    try {
      const st = fs.statSync(file);
      hash.update(`${pathKey(file)}:${st.mtimeMs}:${st.size}\n`);
    } catch {
      hash.update(`${pathKey(file)}:missing\n`);
    }
  }
  return hash.digest('hex');
}

function cachedMacroDump(key: string, cmd: MacroDumpCommand, cwd: string, definitionMode = false): string | undefined {
  // 命中缓存（含“上次就失败”的 undefined）时不再调用编译器
  if (macroDumpCache.has(key)) return macroDumpCache.get(key)?.dump;
  if (definitionMode) compilerDefinitionDumpCalls++;
  else compilerDumpCalls++;
  const dump = runMacroDump(cmd, cwd, definitionMode);
  macroDumpCache.set(key, { key, dump });
  trimCache(macroDumpCache);
  return dump;
}

/** 生成单个工程的宏上下文；失败/无公共前置头时返回原因 */
export function createProjectHeaderMacroContext(options: HeaderMacroContextOptions): HeaderMacroContextResult {
  const preludes = detectProjectPreludes(options.rawEntries, options.includeDirs);
  const preludeFiles = (): string[] => preludes.map((p) => p.file);
  const empty = (reason: string, preludeList: string[] = [], conflictCount = 0): HeaderMacroContextResult => ({
    defines: [], macroCount: 0, preludes: preludeList, definitions: [], conflicts: conflictCount, budgetDropped: 0, reason,
  });
  if (!preludes.length) return empty('no-common-prelude');
  const headerFiles = collectProjectHeaderFiles(options.project, preludes.map((p) => p.file));
  const needs = collectHeaderMacroNeeds(headerFiles);
  if (!needs.used.size) return empty('no-conditional-macros', preludeFiles());
  // 参与 -dM 失效判定的文件：工程头 + 前置头 + 上次生成的宏定义文件（去重）
  const watchSet = new Set<string>();
  for (const f of [...headerFiles, ...(options.extraWatchFiles ?? [])]) {
    if (f) watchSet.add(path.normalize(f));
  }
  const headersSignature = headerFilesSignature([...watchSet]);

  interface PreludeRun {
    prelude: PreludeCandidate;
    language: 'c' | 'c++';
    compilerPath: string;
    commandSignature: string;
  }
  const runs: PreludeRun[] = [];
  const merged = new Map<string, string>();
  const baselineNames = new Set<string>();
  const conflicts = new Set<string>();
  const baselineByCommand = new Map<string, string | undefined>();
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
    let preludeStat: fs.Stats;
    try {
      preludeStat = fs.statSync(prelude.file);
    } catch {
      continue;
    }
    const commandSignature = macroDumpCommandSignature(withCmd, prelude.sample.directory);
    const withKey = `M:${commandSignature}:${headersSignature}`;
    const withDump = cachedMacroDump(withKey, withCmd, prelude.sample.directory);

    const baseSignature = macroDumpCommandSignature(baseCmd, prelude.sample.directory);
    let baseDump = baselineByCommand.get(baseSignature);
    if (!baselineByCommand.has(baseSignature)) {
      baseDump = cachedMacroDump(`B:${baseSignature}`, baseCmd, prelude.sample.directory);
      baselineByCommand.set(baseSignature, baseDump);
    }
    if (withDump === undefined || baseDump === undefined) continue;
    successfulDump = true;
    for (const name of parseMacroDump(baseDump).keys()) baselineNames.add(name);
    for (const [name, line] of parseMacroDump(withDump)) {
      if (baselineNames.has(name)) continue;
      const existing = merged.get(name);
      if (existing !== undefined && existing !== line) conflicts.add(name);
      else if (existing === undefined) merged.set(name, line);
    }
    runs.push({ prelude, language, compilerPath, commandSignature });
  }
  if (!successfulDump) return empty('preprocessor-failed', preludeFiles());

  const withDump = [...merged.values()].join('\n');
  // baseline 只用于排除命令行的 -D/编译器内建宏；单个文本即可（名字集合已合并到 baselineNames）
  const baselineDump = [...baselineNames].map((n) => `#define ${n}`).join('\n');
  const lines = selectContextMacros(withDump, baselineDump, needs, conflicts);
  if (!lines.length) return empty('no-used-macros', preludeFiles(), conflicts.size);

  // 无法安全转换的行不写入 clangd；保持 defines 与 definitions 的宏名集合一致。
  const convertible = lines.filter((line) => buildMacroDefineFlags([line]).length === 1);
  if (!convertible.length) return empty('no-convertible-macros', preludeFiles(), conflicts.size);

  let selected = convertible;
  let budgetDropped = 0;
  if (buildMacroDefineFlags(convertible).join(' ').length > MAX_DEFINE_FLAGS_CHARS) {
    // 超出保守长度上限：按“被多少个头文件的条件表达式使用”降序保留，而不是整体放弃。
    // 这样宏很多的大工程仍能得到最常用的那部分上下文，其余留给 forcedIncludes/手动配置。
    const ranked = [...convertible].sort((a, b) => {
      const an = macroNameFromDefineLine(a) ?? '';
      const bn = macroNameFromDefineLine(b) ?? '';
      const diff = (needs.counts?.get(bn) ?? 0) - (needs.counts?.get(an) ?? 0);
      return diff !== 0 ? diff : an.localeCompare(bn);
    });
    const kept: string[] = [];
    let used = 0;
    for (const line of ranked) {
      const flag = buildMacroDefineFlags([line])[0];
      const cost = flag.length + 1;
      if (used + cost > MAX_DEFINE_FLAGS_CHARS) continue;
      kept.push(line);
      used += cost;
    }
    if (!kept.length) return empty('too-many-define-flags', preludeFiles(), conflicts.size);
    // 恢复稳定顺序（selectContextMacros 已按名字排序），避免每次生成的 flags 次序抖动
    const keptSet = new Set(kept);
    selected = convertible.filter((line) => keptSet.has(line));
    budgetDropped = convertible.length - selected.length;
  }
  const defines = buildMacroDefineFlags(selected);

  const selectedNames = new Set<string>();
  for (const line of selected) {
    const name = macroNameFromDefineLine(line);
    if (name) selectedNames.add(name);
  }

  // 先扫工程头文件（毫秒级）；只有缺失定义时才跑昂贵的 -dD，并复用缓存。
  const definitionMap = scanMacroDefinitionsInHeaders(headerFiles, selectedNames);
  if (definitionMap.size < selectedNames.size) {
    const missing = new Set([...selectedNames].filter((name) => !definitionMap.has(name)));
    for (const run of runs) {
      if (!missing.size) break;
      const defCmd = buildMacroDumpCommand(run.prelude.sample, run.compilerPath, run.language, run.prelude.file, 'dD');
      if (!defCmd) continue;
      let preludeStat: fs.Stats;
      try {
        preludeStat = fs.statSync(run.prelude.file);
      } catch {
        continue;
      }
      const key = `D:${run.commandSignature}:${pathKey(run.prelude.file)}:${preludeStat.mtimeMs}:${preludeStat.size}`;
      const dump = cachedMacroDump(key, defCmd, run.prelude.sample.directory, true);
      if (!dump) continue;
      for (const [name, loc] of parseMacroDefinitionDump(dump, missing)) {
        if (!definitionMap.has(name)) definitionMap.set(name, loc);
        missing.delete(name);
      }
    }
  }
  const definitions = [...selectedNames]
    .map((name) => definitionMap.get(name))
    .filter((d): d is MacroDefinitionLocation => !!d);

  return {
    defines,
    macroCount: defines.length,
    preludes: preludeFiles(),
    definitions,
    conflicts: conflicts.size,
    budgetDropped,
  };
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
  const valid = bindings.filter((b) => b.context.defines.length > 0);
  if (!valid.length) return { variants: [] };
  const groups = new Map<string, { flags: string[]; roots: string[] }>();
  for (const b of valid) {
    const flagsKey = JSON.stringify(b.flags);
    const root = b.project.commonTopLevelPath || b.project.basePath;
    const g = groups.get(flagsKey);
    if (g) {
      if (!g.roots.some((r) => pathKey(r) === pathKey(root))) g.roots.push(root);
    } else {
      groups.set(flagsKey, { flags: b.flags, roots: [root] });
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
    return `${body}/.*\\.(${HEADER_PATH_MATCH_EXTENSIONS})$`;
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
