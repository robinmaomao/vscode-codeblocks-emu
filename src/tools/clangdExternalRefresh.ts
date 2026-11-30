/**
 * clangd 外部改动刷新（纯逻辑，无 vscode 依赖）。
 *
 * 背景（clangd 23.1.3 实测 + 上游源码）：
 *  - `workspace/didChangeWatchedFiles` **不会**重跑已打开文件的诊断：
 *    `ClangdLSPServer::onFileEvent` 明确注释「We could also reparse all open files here. However: …」；
 *    `ClangdServer::onFileEvent` 只在 C++20 modules 变化时调用 `reparseOpenFilesIfNeeded`。
 *  - 无需重启的低成本入口只有 `textDocument/didSave`：
 *    `ClangdLSPServer::onDocumentDidSave` → `ClangdServer::reparseOpenFilesIfNeeded(全部打开文件)`；
 *    重解析使用编辑器草稿内容，重新读磁盘头文件，不写盘、不弄脏缓冲区。
 *  - vscode-clangd 0.6.0 客户端没有配置 `synchronize.fileEvents`，服务端也不做 watcher 动态注册，
 *    因此工作区文件的外部改动完全到不了 clangd。
 *
 * 本模块只提供扩展名判定、刷新判定真值表、本地保存时间窗与去抖合并，便于无宿主单测。
 */
import { createClangdRestartCoalescer } from './clangdRestart';
import type { ClangdRestartCoalescer } from './clangdRestart';

/** 外部改动去抖窗口：git 切分支/批量生成时合并为一次重解析 */
export const CLANGD_EXTERNAL_REFRESH_DEBOUNCE_MS = 400;
/** 本地保存后的宽限窗口：VS Code 自身保存已由 clangd 的 didSave 处理，watcher 事件不再重复触发 */
export const CLANGD_EXTERNAL_REFRESH_SAVE_GRACE_MS = 2000;
/** 窗口获得焦点时的兜底重解析最小间隔（覆盖工作区外 SDK 头、网络盘、watcher 排除目录等漏事件场景） */
export const CLANGD_FOCUS_REFRESH_MIN_INTERVAL_MS = 10000;
/** 扩展自身写用户级 config.yaml 后的宽限期：watcher 事件来自本次写入，不应再次触发重启 */
export const CLANGD_SELF_CONFIG_WRITE_GRACE_MS = 2000;

/** clangd documentSelector 覆盖的语言（c / cpp / cuda-cpp / objective-c / objective-cpp）对应的扩展名 */
const CPP_SOURCE_EXTENSIONS = new Set([
  'c', 'h',
  'cc', 'cp', 'cpp', 'cxx', 'c++',
  'hh', 'hpp', 'hxx', 'h++',
  'ipp', 'inl', 'tpp', 'tcc',
  'ixx', 'cppm', 'mpp',
  'inc', 'ino',
  'cu', 'cuh',
  'm', 'mm',
]);

/** 是否 clangd 会分析的文件（大小写不敏感；只看扩展名，不要求文件存在） */
export function isCppSourceFile(file: string): boolean {
  const name = file.replace(/^.*[\\/]/, '');
  const dot = name.lastIndexOf('.');
  // dot > 0：排除无扩展名（dot = -1）与仅以点开头的隐藏文件（如 `.c`）
  return dot > 0 && CPP_SOURCE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/**
 * watcher glob：覆盖全部扩展名及其大写变体。
 * VS Code 的 watcher 在 Linux 上大小写敏感（Windows/macOS 不敏感），显式列出大写变体，
 * 避免 `.CPP` / `.HPP` / `.MM` 等文件在 Linux 上收不到事件。
 */
export const CPP_FILE_WATCH_GLOB = `**/*.{${[...new Set(
  [...CPP_SOURCE_EXTENSIONS].flatMap((ext) => [ext, ext.toUpperCase()]),
)].join(',')}}`;

/** 窗口焦点兜底刷新节流：距上次 ≥ 最小间隔才允许再次重解析 */
export function shouldRefreshClangdOnFocus(
  now: number,
  lastAt: number,
  minIntervalMs: number = CLANGD_FOCUS_REFRESH_MIN_INTERVAL_MS,
): boolean {
  return now - lastAt >= Math.max(0, minIntervalMs);
}

/** 本次 config.yaml 变化是否由扩展自己的写入产生（宽限窗口内视为自身写入） */
export function isRecentSelfClangdConfigWrite(
  now: number,
  lastWriteAt: number,
  graceMs: number = CLANGD_SELF_CONFIG_WRITE_GRACE_MS,
): boolean {
  if (!lastWriteAt) return false;
  const elapsed = now - lastWriteAt;
  return elapsed >= 0 && elapsed < Math.max(0, graceMs);
}

/** 外部改动是否需要刷新 clangd 诊断（真值表，便于单测） */
export interface ExternalRefreshDecision {
  /** 设置 `codeblocks.clangd.refreshOnExternalChange` 开启 */
  enabled: boolean;
  /** clangd LanguageClient 处于 Running */
  clangdRunning: boolean;
  /** 当前打开的 C/C++ 文档数量（clangd 只重解析打开的文件，0 个则无事可做） */
  openCppFileCount: number;
  /** 发生改动的文件本身是否已打开 */
  fileIsOpen: boolean;
  /** 该文件的本地保存发生在宽限窗口内（watcher 事件来自 VS Code 自身保存） */
  savedLocallyRecently: boolean;
}

/**
 * 是否应把这次 watcher 事件转成 clangd 重解析：
 *  - 自动刷新关闭 / clangd 未运行 / 没有打开的 C/C++ 文件 → 否；
 *  - 非打开文件的外部改动 → 是；
 *  - 已打开文件：本地保存已在 clangd 的 didSave 路径处理 → 否；否则（外部改写/自动重载）→ 是。
 */
export function shouldRefreshClangdForExternalChange(state: ExternalRefreshDecision): boolean {
  if (!state.enabled || !state.clangdRunning || state.openCppFileCount <= 0) return false;
  return !state.fileIsOpen || !state.savedLocallyRecently;
}

/**
 * 最近本地保存时间表（按调用方归一化后的路径键）。
 * 只保留宽限窗口内的记录；条目超过上限时惰性清理，长会话不会无界增长。
 */
export class RecentSaveTracker {
  private readonly savedAt = new Map<string, number>();

  constructor(
    private readonly graceMs: number = CLANGD_EXTERNAL_REFRESH_SAVE_GRACE_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  markSaved(key: string): void {
    const at = this.now();
    this.savedAt.set(key, at);
    if (this.savedAt.size > 256) {
      for (const [k, t] of this.savedAt) {
        if (at - t > this.graceMs) this.savedAt.delete(k);
      }
    }
  }

  wasSavedRecently(key: string): boolean {
    const at = this.savedAt.get(key);
    return at !== undefined && this.now() - at <= this.graceMs;
  }

  clear(): void {
    this.savedAt.clear();
  }
}

/**
 * 外部改动刷新合并器：沿用 clangd 重启合并器已验证的「去抖 + 单飞 + 尾随补跑」语义，
 * 只把最小间隔设为 0（重解析不应被 5s 间隔限制），默认去抖 400ms。
 */
export function createExternalRefreshScheduler(
  run: () => unknown | Promise<unknown>,
  options: {
    debounceMs?: number;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
  } = {},
): ClangdRestartCoalescer {
  return createClangdRestartCoalescer(run, {
    debounceMs: options.debounceMs ?? CLANGD_EXTERNAL_REFRESH_DEBOUNCE_MS,
    minIntervalMs: 0,
    now: options.now,
    setTimer: options.setTimer,
    clearTimer: options.clearTimer,
  });
}
