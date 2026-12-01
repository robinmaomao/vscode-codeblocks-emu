/**
 * 构建产物目录的 **文件监视** 排除项计算（纯逻辑，便于单测）。
 *
 * 背景（实测）：VS Code 的文件监听收到「快速连续的文件创建」后会刷新全工作区文件索引，
 * 每次刷新派生一个 `rg --files` + 一个隐藏控制台（conhost）。构建一次写 57 个目标文件，
 * 在机械盘/内存换页的机器上每次 rg 要跑 10~20 s，于是请求堆积成上百个 rg.exe ——
 * 任务管理器里就表现为「VS Code 组几百个进程 + CPU 100%」。
 * 实测同一风暴：不排除 → rg 峰值 10（10 个文件）；把 `Output` 目录加入 `files.watcherExclude` → 峰值 0。
 *
 * **只写 `files.watcherExclude`，绝不写 `search.exclude`。**
 * 风暴来自文件监视器（写文件 → 重新枚举工作区）；`search.exclude` 不参与监视器，也不参与
 * `workspace.findFiles`（扩展自己传 exclude）。把它写进用户设置只会让**所有工作区**里同名目录
 * 从内置搜索里消失（例如 `Output/bin` 被整棵排除，连 `map.txt` 一起）—— 收益为零、副作用很大。
 * 旧版本曾把同样的 glob 成对写进两个设置，因此这里保留 `collectOutputDirs` / `excludeGlobsFor`
 * 的旧语义用于**迁移清理**（识别并删除历史遗留的 `search.exclude` 条目）。
 */
import * as path from 'path';
import { BuildTarget, Project } from '../model/types';
import { cbBuiltinVars } from '../compiler/cbMacros';

/** 常见的构建产物目录名（工程未显式配置时兜底；含 Code::Blocks 的默认 `.objs` / `.deps`） */
const DEFAULT_OUTPUT_DIRS = ['Output', 'obj', 'bin', '.objs', '.deps'];

/**
 * Code::Blocks 在未配置对象/依赖目录时使用的默认值：
 * - `object_output` 为空 → `.objs`（compiletargetbase.cpp GetObjectOutput）；
 * - `deps_output` 为空 → `.deps`（GetDepsOutput）。
 *
 * 两者都在工程目录内，构建时会被批量写入（对象、`*.respFile`、`*.depend`）。
 * VS Code 的文件监视/搜索索引会把它们当成普通工作区文件，进而触发全工作区枚举 —— 必须排除。
 */
const DEFAULT_OBJECT_OUTPUT = '.objs';
const DEFAULT_DEPS_OUTPUT = '.deps';

/** 展开 Code::Blocks 目标路径里的 `$(VAR)` / `${VAR}`（仅用于推导排除目录，不影响构建） */
function expandTargetPath(p: Project, t: BuildTarget, raw: string): string {
  if (!raw || !raw.includes('$')) return raw;
  const vars = cbBuiltinVars(p.basePath, t.outputFilename, t.title, t.objectOutput, p.title, p.filename, '');
  return raw.replace(/\$\(([A-Za-z_][A-Za-z0-9_]*)\)|\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, a, b) => {
    const key = String(a ?? b);
    return vars[key] ?? m;
  });
}

/** 把工程内可能含产物的目录（相对工程根）规范化成去重数组 */
export function collectOutputDirs(projects: readonly Project[]): string[] {
  const out: string[] = [];
  const push = (dir: string): void => {
    const norm = dir.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').trim();
    if (!norm || norm === '.' || norm.startsWith('..')) return;
    if (!out.includes(norm)) out.push(norm);
  };
  for (const p of projects) {
    for (const t of p.buildTargets) {
      // 对象目录：未配置时必须补默认 `.objs`（否则每个 .o / .respFile 都会触发监视器）
      const objectRaw = (t.objectOutput || '').trim() || DEFAULT_OBJECT_OUTPUT;
      push(expandTargetPath(p, t, objectRaw));
      // 依赖目录：同样补默认 `.deps`（Code::Blocks 默认，扩展的自定义编译命令也可能写）
      const depsRaw = (t.depsOutput || '').trim() || DEFAULT_DEPS_OUTPUT;
      push(expandTargetPath(p, t, depsRaw));
      if (t.outputFilename) {
        const expanded = expandTargetPath(p, t, t.outputFilename);
        const dir = path.dirname(expanded.replace(/\\/g, '/'));
        if (dir && dir !== '.') push(dir);
      }
    }
  }
  if (out.length === 0) for (const d of DEFAULT_OUTPUT_DIRS) push(d);
  return out;
}

/** 目录 → watcher 排除 glob（兼容相对与绝对写法） */
export function excludeGlobsFor(dir: string): string[] {
  const d = dir.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!d) return [];
  // 绝对路径（跨盘工程）：直接作为前缀；相对路径：任意层级匹配
  if (/^[A-Za-z]:\//.test(d) || d.startsWith('/')) return [`${d}/**`];
  return [`**/${d}/**`];
}

/** 合并排除项：保留用户已有条目，只补缺失的 glob */
export function mergeExcludePatterns(
  existing: Record<string, unknown> | undefined,
  globs: readonly string[],
): { value: Record<string, unknown>; added: string[] } {
  // settings.json 是手写文件：对象型设置可能被写成字符串/数组（VS Code 不强制类型）。
  // 直接展开字符串会得到 {"0":"a",...} 并把它写回设置 —— 这里统一按「非法值忽略」处理。
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : undefined;
  const value: Record<string, unknown> = { ...(base ?? {}) };
  const added: string[] = [];
  for (const g of globs) {
    if (value[g] === undefined) {
      value[g] = true;
      added.push(g);
    }
  }
  return { value, added };
}

/**
 * 把 `files.exclude` / `search.exclude` 这类对象型设置的原始值规范化。
 *
 * settings.json 是手写文件，值可能是字符串/数组/`null`（VS Code 不强制类型）；
 * 直接展开会得到 `{"0":"a"}` 这样的数字键并写回设置。非法值一律按「无配置」处理。
 */
export function asExcludePatterns(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/**
 * 旧版本自动写入的 glob 形状判定（用于**只删不加**的迁移清理）。
 *
 * 旧版 `autoExcludeBuildOutputs` 只会生成两种形状：相对（前导 globstar 斜杠 + 目录 + 结尾 globstar 斜杠）
 * 与绝对（盘符或前导斜杠 + 目录 + 结尾 globstar 斜杠），目录部分不含任何通配符。
 *
 * 为免误删用户手写配置，这里额外排除：结尾不是 globstar 斜杠、含通配段（`*`/`?`/花括号/方括号）、
 * 含 `.`/`..` 段，以及用户常见的手写排除目录（`node_modules` / `dist` / `build` …）。
 */
export function isLegacyAutoGlob(key: string): boolean {
  const raw = String(key ?? '').trim();
  if (!raw.endsWith('/**')) return false;
  const body = raw.slice(0, -3).replace(/\\/g, '/');
  if (!body) return false;

  const absolute = /^[A-Za-z]:\//.test(body) || body.startsWith('/');
  let rest = body;
  if (absolute) {
    rest = body.startsWith('/') ? body.replace(/^\/+/, '') : body.slice(3);
  } else {
    // 相对形状必须带前导 `**/`，否则是用户写的具体路径（如 `src/generated/**`），不动
    if (!rest.startsWith('**/')) return false;
    rest = rest.slice(3);
  }
  if (!rest) return false;

  const segments = rest.split('/');
  // 用户手写常见排除目录 / 源码目录：形状与我们的生成物相同，绝不自动删。
  // （若某个工程真的把产物写进这些目录，仍会由“当前打开工程的精确 glob”路径清掉。）
  const USER_GLOBS = new Set([
    'node_modules', 'dist', 'build', 'out', 'coverage', 'target', 'vendor',
    '.git', '.svn', '.hg', '.vs', '.vscode', '.venv', 'venv', '__pycache__', '.idea',
    'tmp', 'temp', 'logs', 'log',
    'src', 'source', 'sources', 'include', 'inc', 'tests', 'test', 'docs', 'resources', 'assets', 'scripts',
  ]);
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return false;
    if (/[*?[\]{}]/.test(seg)) return false;
    if (USER_GLOBS.has(seg.toLowerCase())) return false;
  }
  return true;
}

/**
 * 找出「同一作用域下 `search.exclude` 与 `files.watcherExclude` 都为显式 `true`
 * 且形状属于旧版生成物」的键。
 *
 * 旧版把同一批 glob 成对写进两个设置，因此「成对 + 形状匹配」是识别自动生成物的强信号：
 * 用户自己写的排除项极少同时出现在两个设置里。单边存在的条目一律视为用户配置，不自动删。
 */
export function pairedLegacySearchGlobs(
  searchValue: Record<string, unknown> | undefined,
  watcherValue: Record<string, unknown> | undefined,
): string[] {
  const search = asExcludePatterns(searchValue);
  const watcher = asExcludePatterns(watcherValue);
  if (!search || !watcher) return [];
  const out: string[] = [];
  for (const key of Object.keys(search)) {
    if (search[key] === true && watcher[key] === true && isLegacyAutoGlob(key)) out.push(key);
  }
  return out;
}

/**
 * 从排除对象里删除指定键（**只删值为 `true` 的键**，纯函数）。
 *
 * 返回 `value = undefined` 表示「已删空」——调用方据此删除整个设置键，
 * 避免在 settings.json 里留下 `"search.exclude": {}`。
 */
export function removeExcludePatterns(
  existing: Record<string, unknown> | undefined,
  globs: readonly string[],
): { value: Record<string, unknown> | undefined; removed: string[] } {
  const base = asExcludePatterns(existing);
  if (!base) return { value: undefined, removed: [] };
  const next: Record<string, unknown> = { ...base };
  const removed: string[] = [];
  for (const g of globs) {
    if (next[g] === true) {
      delete next[g];
      removed.push(g);
    }
  }
  if (!removed.length) return { value: next, removed };
  return { value: Object.keys(next).length ? next : undefined, removed };
}
