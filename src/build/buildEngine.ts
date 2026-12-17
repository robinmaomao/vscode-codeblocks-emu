/**
 * 构建引擎 —— 对应 compilergcc/directcommands.cpp + 进程派生
 *
 * 直接生成编译/链接命令并派生进程执行，不依赖 tasks.json。
 * 核心：构建图遍历（按文件 → 目标链接）+ 并行编译 + 输出捕获。
 */
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { spawn, ChildProcess } from 'child_process';
import { Project, BuildTarget, ProjectFile, TargetType, CommandType, CompilerLineType, supportsCurrentPlatform } from '../model/types';
import { FileType, fileTypeOf, fileExt, isCompilableFileType, isLinkableFileType, isCppSource, isClangdIndexable } from '../model/fileTypes';
import { Compiler } from '../compiler/compiler';
import { CommandGenerator, computeStaticOutput, quoteIfNeeded, clearBackticksCache } from '../compiler/commandGenerator';
import { OutputParser, ParsedLine } from './outputParser';
import { CbOutput } from './cbChannel';
import { isCompilerUsable, renderInvalidCompilerMessage, renderTriedCompilerPaths, triedCompilerPaths } from './invalidCompiler';
import { runScriptCommands } from './scriptRunner';
import { replaceCbMacros, cbBuiltinVars, envVarMap } from '../compiler/cbMacros';
import { buildLogPrefs, logT, msg } from './logLang';
import { BuildCancelHandle } from './cancelToken';
import { BuildProfiler } from './buildProfiler';
import { decodeOutputLines } from '../tools/encoding';
import { isExecutableTargetType, resolveExecutablePath, executableCandidates, withPlatformExtension } from './outputPath';
import { outputFileSizeText } from './outputFileInfo';
import { applyResponseFile, compareFilesByWeight, linkRespBase } from './commandLine';
import { splitCommandLine } from './shellSplit';
import {
  aggregateSamples, encodePowerShellCommand, parseSampleLine, SAMPLE_SCRIPT,
  type SystemSample, type SystemSummary,
} from './systemSampler';
import {
  ccacheNeedsAsciiPaths, clearCompilerCacheResolveCache, firstNonAscii, hasNonAscii, isGnuLikeCompilerProgram,
  normalizeCompilerCacheKind, resolveCompilerCachePathCached, type CompilerCacheKind,
} from './compilerCache';
import { upperDrive, shortPathWin } from '../tools/pathCase';
import { getWindowsSystemPath } from '../tools/windowsPath';
import { LruCache } from '../tools/lru';

/** R4：编译缓存缺失告警跨引擎去抖窗口（工作区构建逐项目建引擎，同一配置只提醒一次） */
const COMPILER_CACHE_WARN_DEBOUNCE_MS = 10_000;
let lastCompilerCacheWarnKey = '';
let lastCompilerCacheWarnAt = 0;
/** R4：编译缓存「非 ASCII 路径」提示跨引擎去抖（同上；工作区构建逐项目建引擎） */
let lastCompilerCachePathKey = '';
let lastCompilerCachePathAt = 0;

/** 结构化的诊断信息（供 Build Log 视图展示，文件为绝对路径） */
export interface StructuredDiagnostic {
  severity: 'error' | 'warning';
  message: string;
  file?: string;
  line?: number;
  column?: number;
}

export interface BuildOptions {
  rebuild?: boolean;
  clean?: boolean;
  /** 原始编译输出行；severity 由解析器判定（error/warning/info） */
  onLine?: (line: string, severity?: 'error' | 'warning' | 'info') => void;
  onDiagnostic?: (diag: vscode.Diagnostic, fileUri?: vscode.Uri) => void;
  /** 结构化诊断回调（Build Log 视图收集错误/警告） */
  onStructuredDiagnostic?: (d: StructuredDiagnostic) => void;
  /**
   * 诊断位置修正（可选）：链接期错误常把 `demo_unit.c:(.text.demo_fn+0x2e)` 当成文件名、或缺少行号，
   * 且相对路径按链接命令的 cwd 解析往往不存在。由调用方（扩展）注入工程文件索引来落到真实源码。
   * 返回 undefined = 不做修正（保持原行为）。
   */
  resolveFile?: (
    parsed: ParsedLine,
    cwd: string,
  ) => { file?: string; line?: number; column?: number } | undefined;
  /** 取消句柄（null 时不支持取消；提供后各检查点查询 + 活动子进程注册强杀） */
  cancel?: BuildCancelHandle;
}

/** 单次构建目标级统计（供 Build Log 视图展示） */
export interface BuildTargetStats {
  success: boolean;       // 本目标构建是否成功（含编译/链接/脚本）
  compiledCount: number;  // 本次实际编译的文件数
  skippedCount: number;   // 增量跳过数
  failedCount: number;    // 编译失败文件数
  linkSuccess: boolean;
  linkSkipped: boolean;   // static lib 无链接步骤
  /** 构建是否被用户取消（取消 ≠ 失败：failedCount 不计被强杀的编译进程） */
  cancelled?: boolean;
  /** 本目标是否产生了实际命令（编译/链接/打包；对齐状态机 bsTargetBuild 的 hasCommands，门控项目 post-build） */
  hadCommands: boolean;
  outputFilename?: string;
}

/** 编译单元：一个文件的一条编译命令 */
interface CompileUnit {
  target: BuildTarget;
  file: ProjectFile;
  command: string;
  cwd: string;
  /** 是否为 PCH 头文件（需先于同组其它文件编译） */
  isPch: boolean;
  /**
   * PCH 头文件编译前要删除的旧 `.gch` 绝对路径。
   *
   * 只在**实际派发**该单元时删除（`runSingleCommand`）。命令收集 / Makefile 导出 /
   * compile_commands.json 生成同样走 `makeCompileUnit`，不能产生文件系统副作用
   * （否则「导出 Makefile」「显示编译命令」会静默删掉 PCH 产物，导致下次全量重编）。
   */
  pchGchPath?: string;
  /** 响应文件基础路径（对齐 CheckForToLongCommandLine 命名：对象目录/源文件名） */
  respBase?: string;
}

/**
 * 跨构建持久化的 include 依赖缓存（BuildEngine 每次构建新建实例，故用模块级静态缓存；LRU 上限防无界增长）。
 *
 * 容量 2026-10-27 由 2000 提到 8192：大工程（源码 + 头文件）很容易超过 2000 条，
 * 一旦越界，每次构建都要重新读取并剥离注释扫描被淘汰的文件——按实测约 64ms/MB
 * （147KB 文件 ≈ 9ms），1000 个被重扫的文件就是数秒的扩展宿主 CPU（构建开始阶段的卡顿）。
 */
const depsIncludeCache = new LruCache<string, { srcMtimeMs: number; srcSize: number; dirsKey: string; includes: string[] }>(8192);

/**
 * `#include` 解析命中缓存（键 = 搜索目录签名 + 引用方式 + 源目录 + include 名）。
 *
 * 每轮构建开始时清空：负结果（未找到）只在同一轮内复用，避免「构建中新增头文件」
 * 被旧负缓存挡住而漏判依赖。收益：同一 SDK 里 50+ 源文件共享同一份头文件图时，
 * 不再为每个 include 逐个目录 `existsSync`（本工程 10+ 个搜索目录 → 每 include 10+ 次系统调用）。
 */
const includeResolveCache = new LruCache<string, string>(8192);

/**
 * 并行编译任务数默认值（`codeblocks.parallelJobs` 未配置时生效）。
 * 2026-10-27 由「0 = 自动（逻辑核数 × 2，上限 32）」改为固定默认 8：
 * 用户侧反馈编译期间 CPU 长时间跑满 100%——自动值在 8 线程机上为 16、16 核机器上为 32，
 * 远超编译器实际吃满的能力，只增加争抢；默认 8 让峰值 CPU 与内存回落，
 * 需要更快可显式调大（1–32），需要「按机器自动」仍可显式设为 0。
 */
export const DEFAULT_PARALLEL_JOBS = 8;

/**
 * 并行任务数上限（`codeblocks.parallelJobs = 0` 自动值，以及显式值的截断上限）。
 * 2026-10-13 由 64 收到 32：并发越高宿主 CPU 越接近 100%，且每条编译进程链常驻内存较大。
 */
export const MAX_PARALLEL_JOBS = 32;

/**
 * 有效并行任务数（BuildEngine 与单元测试共用，保证「设置 → 实际并发」可验证）。
 * - 数值 ≥1：显式值（向下取整；大于 32 按 32 截断，兼容旧版本写入的 64；纯数字字符串同样接受）
 * - 0：自动 = min(当前主机逻辑核数, 32)
 * - 其它（未配置 / null / 负数 / 非数值）：回退默认值 8
 */
export function resolveParallelJobs(configured: unknown, logicalCpus?: number): number {
  // 只接受数值（含纯数字字符串）；null/undefined/布尔/其它 → 回退默认值（避免 Number(null)=0 被误当成「自动」）
  const n = typeof configured === 'number'
    ? configured
    : (typeof configured === 'string' && configured.trim() !== '' ? Number(configured) : Number.NaN);
  if (!Number.isFinite(n)) return DEFAULT_PARALLEL_JOBS;
  if (n >= 1) return Math.min(Math.floor(n), MAX_PARALLEL_JOBS);
  if (n === 0) {
    const logical = Math.max(1, logicalCpus ?? os.cpus().length ?? 1);
    return Math.min(logical, MAX_PARALLEL_JOBS);
  }
  return DEFAULT_PARALLEL_JOBS; // 负数
}

/**
 * 进程预算上限 —— 并发单元数不超过「逻辑核数」，且不低于默认值 8。
 *
 * 为什么按「单元数」而不是「进程数」：Windows 上一条 GCC 编译命令至少派生
 * `cmd.exe → gcc → cc1 → as`（去 shell 后仍有三层），上限 32 意味着同时存活
 * 100~190 个子进程 —— 任务管理器里就是「进程/线程暴增 + CPU 100%」。
 * 默认值 8 保持不变（用户已确认），这里只收敛 `0`（自动 = 当前主机逻辑核数）与历史写入的大值。
 */
export function processBudget(logicalCpus?: number): number {
  const cores = Math.max(1, Math.floor(logicalCpus ?? os.cpus().length ?? 1));
  return Math.max(DEFAULT_PARALLEL_JOBS, cores);
}

/** 请求值 → 实际并发（先按 resolveParallelJobs 归一，再用 MAX_PARALLEL_JOBS 与进程预算收敛） */
export function resolveJobBudget(configured: unknown, logicalCpus?: number): number {
  const requested = resolveParallelJobs(configured, logicalCpus);
  return Math.max(1, Math.min(requested, MAX_PARALLEL_JOBS, processBudget(logicalCpus)));
}

/**
 * 物理核数估算（Node 只暴露逻辑核数，不引第三方库也不起子进程）。
 *
 * 用途仅限「建议值」文案：超线程机型（4 物理核 / 8 逻辑核）上把并发设成
 * 逻辑核数会让 8 个编译器抢 4 个物理核，宿主只能靠超线程的空隙调度 —— 这正是 88% 事件
 * 循环滞后的成因之一。经验规则：>4 逻辑核时物理核约为一半，≤4 时按无超线程处理。
 * 只用于提示，不参与 resolveJobBudget 的硬上限计算。
 */
export function estimatePhysicalCores(logicalCpus?: number): number {
  const cores = Math.max(1, Math.floor(logicalCpus ?? os.cpus().length ?? 1));
  return cores > 4 ? Math.max(2, Math.floor(cores / 2)) : cores;
}

/** 正斜杠归一化（供 PCH 对象路径等使用） */
function toUnix(p: string): string {
  return p.replace(/\\/g, '/');
}

/** 让出扩展宿主主线程一轮（同步增量扫描分片用） */
function yieldToHost(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

/** hasCppFilesToLink 判定 —— 对齐 CB GenerateCommandLine:258-288/585 + directcommands.cpp:772/903：按 compilerVar（CPP→C++，CC→C），扩展名仅回退（L8） */
function fileUsesCppCompiler(f: ProjectFile): boolean {
  if (f.compilerVar === 'CPP') return true;
  if (f.compilerVar === 'CC' || f.compilerVar === 'WINDRES') return false;
  return isCppSource(f.relativeFilename);
}

export class BuildEngine {
  private parser: OutputParser;
  /** 编译/链接子进程环境（PATH 前置编译器 bin 目录，对齐 CodeBlocks Init 的 PATH 重构） */
  private buildEnv: NodeJS.ProcessEnv | undefined;
  /** 子进程统计（profile / traceProcesses 用）：累计 spawn 次数、当前存活数、峰值 */
  private spawnCount = 0;
  private liveSpawns = 0;
  private peakSpawns = 0;
  /** 成功降级优先级的子进程数（profile / traceProcesses 用） */
  private demotedSpawns = 0;
  /** 派发空档：worker 在上一个单元结束到下一个单元 spawn 之间的累计等待（宿主卡顿的直接代价） */
  private dispatchWaitMs = 0;
  private dispatchWaitMaxMs = 0;
  /** 最近一个目标/组的编译墙钟（毫秒；用于报告里区分「等宿主」与「编译器本身慢」） */
  private profTotalCompileMs = 0;
  /** 慢单元诊断已输出次数（profile 模式下最多 3 条，避免刷屏） */
  private slowUnitReports = 0;
  /** 进程预算截断提示只提示一次（工作区构建每个项目一个引擎） */
  private budgetNoticeShown = false;
  /** 最近一次 build() 的累计统计（供 Build Log 视图读取） */
  lastStats: BuildTargetStats | undefined;
  /** 最近一次构建的单文件编译耗时（供汇总「最慢 Top 3」） */
  lastCompileTimings: { file: string; ms: number }[] = [];
  /**
   * 最近一次 build() 实际执行的命令（第六轮 F8；供 HTML 构建日志 full_command_line 命令行块）：
   * 编译/链接/打包命令（响应文件改写后、spawn 前）+ pre/post 脚本命令，对齐 CB 记录队列命令（compilergcc.cpp:1330-1338）。
   */
  lastCommands: string[] = [];
  /** 本次构建的单文件编译耗时（并发 push，JS 单线程安全） */
  private compileTimings: { file: string; ms: number }[] = [];
  /** M0 阶段计时探针（CB_BUILD_PROFILE=1 启用；构建结束渲染 [profile] 块） */
  private prof: BuildProfiler | undefined;
  /** 探针：本次构建起始时间（总计基准） */
  private profBuildStartMs = 0;
  /** 探针：当前目标键前缀（'<目标名>/'） */
  private profPrefix = '';
  /** 探针：当前目标起始时间（首编译 spawn 延迟基准） */
  private profTargetStartMs = 0;
  /** 探针：当前目标是否已记录首个 spawn */
  private profFirstSpawnSeen = false;
  /**
   * 本次构建的设置快照（`build.skipIncludeDeps` / `build.verboseOutput`）。
   * 二者在逐文件增量检查、逐单元完成行中被读取——直接调 getConfiguration 会产生
   * 「文件数 × 次数」的配置查找开销（大工程数千次），改为每次 build()/compileFile() 入口取一次。
   */
  private cfgSnapshot: { skipIncludeDeps: boolean; verboseOutput: boolean; lowerCompilerPriority: boolean } | undefined;

  constructor(
    private project: Project,
    private compiler: Compiler,
    private output: CbOutput,
    private resolveCompiler?: (id: string) => Compiler | undefined,
  ) {
    // 使用编译器 XML 加载的正则；若为空则回退内置正则
    this.parser = new OutputParser(compiler.regexes.length ? compiler.regexes : undefined);
  }

  // ———— M0 阶段计时探针辅助（探针关闭时全部直通，零输出、无行为变化） ————

  /** 带完整键的同步计时（探针关闭时直通） */
  private profTime<T>(key: string, fn: () => T): T {
    return this.prof ? this.prof.time(key, fn) : fn();
  }

  /** 带完整键的异步计时（探针关闭时直通） */
  private profTimeAsync<T>(key: string, fn: () => Promise<T>): Promise<T> {
    return this.prof ? this.prof.timeAsync(key, fn) : fn();
  }

  /** 累加一条时长（探针关闭时无操作） */
  private profAdd(key: string, ms: number): void {
    this.prof?.add(key, ms);
  }

  /** M0 探针：isUpToDate 计时包装（探针关闭时直通） */
  private profIsUpToDate(file: ProjectFile, object: string, includeDirs: string[], depsCache: Map<string, number>): boolean {
    if (!this.prof) return this.isUpToDate(file.absolutePath, object, includeDirs, depsCache);
    const t0 = Date.now();
    const r = this.isUpToDate(file.absolutePath, object, includeDirs, depsCache);
    this.prof.add(logT('{0}incremental check', this.profPrefix), Date.now() - t0);
    return r;
  }

  /** M0 探针：渲染 [profile] 块到输出通道（构建收尾调用；仅探针启用时输出） */
  private emitBuildProfile(): void {
    const prof = this.prof;
    const lagMax = this.lagMaxMs;
    const lagSum = this.lagSumMs;
    const lagSamples = this.lagSamples;
    this.stopHostLagSampler();
    // 系统 CPU 归属（采样进程在构建收尾统一收割，避免它自己的 CPU 混进统计）
    const sys = this.stopSystemSampler();
    // 峰值并发子进程：无论 profile 是否开启都先记录，traceProcesses 也复用同一份数据
    if (prof) prof.max(logT('spawn peak (live child processes)'), this.peakSpawns);
    this.traceProcessSummary();
    if (this.adviceEnabled()) {
      this.reportHostStalls(lagSum, lagMax, lagSamples);
      this.reportSecurityCpu(sys);
      this.reportWatcherStorm(sys);
      this.reportMeasuredSaturation(sys);
    }
    if (!prof) {
      // 只开采样、不开 profile：仍然输出归属结果（否则设置看起来没生效）
      this.renderSystemSummary(sys, (s) => this.output.info(s));
      return;
    }
    this.prof = undefined;
    if (this.profBuildStartMs) prof.mark(logT('Total'), this.profBuildStartMs);
    if (lagSamples > 0) {
      const windowMs = this.lagWindowStartMs ? Date.now() - this.lagWindowStartMs : 0;
      prof.max(logT('host event loop lag max'), lagMax);
      prof.add(logT('host event loop lag total'), lagSum);
      prof.count(logT('host event loop lag samples'), lagSamples);
      if (windowMs > 0) prof.max(logT('host stalled ratio (%)'), Math.round((lagSum / windowMs) * 100));
    }
    if (this.spawnCount > 0) {
      prof.add(logT('{0}dispatch wait (worker idle between units)', this.profPrefix), this.dispatchWaitMs);
      prof.max(logT('{0}dispatch wait max', this.profPrefix), this.dispatchWaitMaxMs);
      prof.count(logT('{0}spawn priority demoted', this.profPrefix), this.demotedSpawns);
    }
    this.addSystemProfileEntries(prof, sys);
    for (const line of prof.render()) this.output.info(`[Code::Blocks][profile] ${line}`);
  }

  // ———— 系统 CPU 归属采样（codeblocks.build.sampleSystem） ————

  private sysSampler: ChildProcess | undefined;
  private sysSamples: SystemSample[] = [];
  private sysBuf = '';

  /** 采样开关：显式设置（不跟随 profile 自动开启——采样自身会占约 0.1 核，需要时单独开启） */
  private sampleSystemEnabled(): boolean {
    if (process.platform !== 'win32') return false;
    try {
      return this.scopeConfig().get<boolean>('build.sampleSystem', false) === true;
    } catch {
      // 读配置失败按未开启处理
      return false;
    }
  }

  /**
   * 性能建议（⚠️ 归因告警）总开关 `codeblocks.build.performanceAdvisor`，**默认关闭**。
   *
   * 宿主卡顿判据取自 100 ms 定时器的实际漂移：并行编译跑满全部核心时，扩展宿主自己
   * 也抢不到时间片，占比会被算高（同一轮 `dispatch wait` 却可能只有十几毫秒），对正常
   * 构建属于噪音。因此默认静默，仅在诊断模式（`build.profile` / `build.sampleSystem`）
   * 或显式开启时输出。
   */
  private adviceEnabled(): boolean {
    if (this.prof !== undefined) return true;
    try {
      const cfg = this.scopeConfig();
      return cfg.get<boolean>('build.performanceAdvisor', false) === true
        || cfg.get<boolean>('build.profile', false) === true
        || cfg.get<boolean>('build.sampleSystem', false) === true;
    } catch {
      // 读配置失败按未开启处理（与 sampleSystemEnabled 一致）
      return false;
    }
  }

  /** 构建开始：派生一个隐藏的 PowerShell 采样进程（失败静默忽略，绝不影响构建） */
  private startSystemSampler(): void {
    this.sysSampler = undefined;
    this.sysSamples = [];
    this.sysBuf = '';
    if (!this.sampleSystemEnabled()) return;
    try {
      const proc = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-EncodedCommand', encodePowerShellCommand(SAMPLE_SCRIPT),
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      proc.stdout?.setEncoding('utf8');
      proc.stdout?.on('data', (chunk: string) => {
        this.sysBuf += chunk;
        let nl = this.sysBuf.indexOf('\n');
        while (nl >= 0) {
          const line = this.sysBuf.slice(0, nl);
          this.sysBuf = this.sysBuf.slice(nl + 1);
          const sample = parseSampleLine(line);
          if (sample) this.sysSamples.push(sample);
          nl = this.sysBuf.indexOf('\n');
        }
      });
      proc.on('error', () => { this.sysSampler = undefined; });
      this.sysSampler = proc;
    } catch {
      this.sysSampler = undefined;
    }
  }

  /** 构建结束：收割最后一批采样行并结束采样进程（幂等） */
  private stopSystemSampler(): SystemSummary | undefined {
    const proc = this.sysSampler;
    this.sysSampler = undefined;
    if (proc) {
      // 冲刷残留缓冲（进程被 kill 时最后一行可能完整，也可能半行 —— 半行会被解析丢弃）
      for (const line of this.sysBuf.split('\n')) {
        const sample = parseSampleLine(line);
        if (sample) this.sysSamples.push(sample);
      }
      this.sysBuf = '';
      try {
        proc.kill();
      } catch {
        // 已退出
      }
    }
    const samples = this.sysSamples;
    this.sysSamples = [];
    if (!samples.length) return undefined;
    return aggregateSamples(samples);
  }

  /** 采样结果写入 [profile]（只在实际采到窗口时输出） */
  private addSystemProfileEntries(prof: BuildProfiler, summary: SystemSummary | undefined): void {
    if (!summary || !summary.samples) return;
    prof.count(logT('system samples'), summary.samples);
    prof.max(logT('system CPU avg (total %)'), Math.round(summary.totalPct));
    prof.max(logT('system CPU avg (editor + helpers %)'), Math.round(summary.groupPct.editor));
    prof.max(logT('system CPU avg (third-party security %)'), Math.round(summary.groupPct.security));
    prof.max(logT('system CPU avg (VS Code file scanner %)'), Math.round(summary.groupPct.scanner));
    prof.max(logT('system CPU avg (toolchain + other apps + system %)'), Math.round(summary.groupPct.other));
    if (summary.top.length) {
      prof.max(
        logT('system CPU top process'),
        Math.round(summary.top[0].pct),
      );
    }
  }

  /** 采样结果的文本块（只开 sampleSystem、不开 profile 时使用） */
  private renderSystemSummary(summary: SystemSummary | undefined, emit: (line: string) => void): void {
    if (!summary || !summary.samples) return;
    emit(`[Code::Blocks] ${logT('System CPU during this build (sampled {0}s)', Math.round(summary.elapsedMs / 1000))}`);
    emit(`[Code::Blocks]   ${logT('total')}  ${summary.totalPct.toFixed(0)} %`);
    emit(`[Code::Blocks]   ${logT('editor + helpers')}  ${summary.groupPct.editor.toFixed(0)} %`);
    emit(`[Code::Blocks]   ${logT('third-party security')}  ${summary.groupPct.security.toFixed(0)} %`);
    emit(`[Code::Blocks]   ${logT('VS Code file scanner (rg + conhost)')}  ${summary.groupPct.scanner.toFixed(0)} %`);
    emit(`[Code::Blocks]   ${logT('toolchain + other apps + system')}  ${summary.groupPct.other.toFixed(0)} %`);
    if (summary.top.length) {
      const top = summary.top.map((t) => `${t.name} ${t.pct.toFixed(0)}%`).join(', ');
      emit(`[Code::Blocks]   ${logT('top processes')}  ${top}`);
    }
  }

  /**
   * 实测 CPU 饱和归因：并非所有 100% CPU 都是异常。
   *
   * 现场数据（RISC-V SDK，8 逻辑核）：`total 97%`、`editor 14%`、`security 2%`，
   * 剩下 79% 是 8 路编译器链与其它程序。也就是说：构建期间 CPU 跑满是
   * **编译本身的合理负载**，不是扩展在空转（否则 editor 组会飙升）。
   * 这里把实测归因直接说清楚，避免用户把「CPU 满」当成故障反复排查。
   */
  private reportMeasuredSaturation(summary: SystemSummary | undefined): void {
    if (!summary || !summary.samples) return;
    if (summary.totalPct < 85) return;
    const editorPlusSecurity = summary.groupPct.editor + summary.groupPct.security + summary.groupPct.scanner;
    if (editorPlusSecurity > 40) return; // 编辑器/杀软/扫描器占大头 → 已有其它告警
    this.output.info(logT(
      '[Code::Blocks] CPU was saturated ({0}% machine-wide) while the editor used {1}%, security software {2}% and the VS Code file scanner {3}%. The remaining {4}% is this build\'s compiler toolchain plus other applications/system — a {5}-job rebuild on {6} logical CPUs ({7} physical cores) is expected to keep every core busy. Lower codeblocks.parallelJobs if you prefer a responsive machine over the shortest build time.',
      Math.round(summary.totalPct), Math.round(summary.groupPct.editor),
      Math.round(summary.groupPct.security), Math.round(summary.groupPct.scanner),
      Math.round(summary.groupPct.other),
      this.maxJobs(), os.cpus().length, estimatePhysicalCores(),
    ));
  }

  /**
   * VS Code 文件扫描器（`rg` + `conhost`）归因告警。
   *
   * 现场（RISC-V SDK，56 单元）：开启采纳前的隔离实验里 `rg.exe` 峰值 **281**、`conhost.exe` 峰值 **282**；
   * 把产物目录加入 `files.watcherExclude` 后峰值 **0**。这些进程是 `Code.exe` 的子进程，
   * 在任务管理器里就显示为「Visual Studio Code」一组上百个进程 —— 用户看到的「线程暴增 + CPU 100%」。
   * 它们既不是 `Code.exe` 主进程（旧口径算进「其它」），也不是编译器，必须单列才能定位。
   */
  private reportWatcherStorm(summary: SystemSummary | undefined): void {
    if (!summary || !summary.samples) return;
    if (summary.groupPct.scanner < 8) return;
    const names = summary.top
      .filter((t) => t.name === 'rg' || t.name === 'conhost')
      .map((t) => `${t.name} ${t.pct.toFixed(0)}%`)
      .join(', ');
    this.output.warn(logT(
      '[Code::Blocks] VS Code file scanners used {0}% of the CPU during this build ({1}). Every object file written inside the workspace makes VS Code re-enumerate the whole workspace (one rg + one conhost per refresh); these show up as the Code.exe process group growing by hundreds of processes. Enable codeblocks.build.autoExcludeOutputs (on by default) and reload the window, or add the object/output directories to files.watcherExclude yourself — this is the single biggest difference from Code::Blocks, which has no file watcher at all.',
      summary.groupPct.scanner.toFixed(0), names || logT('unknown'),
    ));
  }

  /**
   * 第三方实时防护 CPU 归因告警。
   *
   * 现场（RISC-V SDK / 8 逻辑核）：任务管理器里「腾讯电脑管家-实时防护」稳定占 26.7% CPU，
   * 与 4 路 gcc 抢同一批核心；`gcc` 每写一个 `.o`、每读一个头文件都要被扫一遍，
   * 编译墙钟因此在 HDD 上被放大数倍。这类开销扩展无法消除，只能明确指出来并给出排除方法。
   */
  private reportSecurityCpu(summary: SystemSummary | undefined): void {
    if (!summary || !summary.samples) return;
    if (summary.groupPct.security < 10) return;
    const names = summary.security.map((s) => s.name).join(', ') || logT('unknown');
    this.output.warn(logT(
      '[Code::Blocks] Third-party real-time protection consumed {0}% of the CPU during this build ({1}). This is the most common reason a build feels several times slower than Code::Blocks in the same project: every written object file and every header read is scanned. Add the project folder, the object output directory and the compiler/toolchain directory to its real-time-scanning exclusion list.',
      summary.groupPct.security.toFixed(0), names,
    ));
  }

  /** 扩展宿主事件循环滞后采样（构建期；用于区分「编译器慢」与「宿主被饿死」） */
  private lagTimer: ReturnType<typeof setInterval> | undefined;
  private lagActive = false;
  private lagSamples = 0;
  private lagSumMs = 0;
  private lagMaxMs = 0;
  private readonly lagPeriodMs = 100;
  private lagWindowStartMs = 0;

  private startHostLagSampler(): void {
    this.stopHostLagSampler();
    const period = this.lagPeriodMs;
    let last = Date.now();
    this.lagActive = true;
    this.lagSamples = 0;
    this.lagSumMs = 0;
    this.lagMaxMs = 0;
    this.lagWindowStartMs = last;
    this.lagTimer = setInterval(() => {
      if (!this.lagActive) {
        this.stopHostLagSampler();
        return;
      }
      const now = Date.now();
      const lag = Math.max(0, now - last - period);
      last = now;
      this.lagSamples += 1;
      this.lagSumMs += lag;
      if (lag > this.lagMaxMs) this.lagMaxMs = lag;
    }, period);
    // 不阻止进程退出（headless 单测等场景）
    this.lagTimer.unref?.();
  }

  /**
   * 宿主卡顿判定与建议。
   *
   * 实测判据（RISC-V SDK 现场）：一次 40 s 的构建里 `lag total` 35.2 s、仅 41 次采样、
   * `lag max` 2.9 s —— 说明扩展宿主主线程约 87% 的时间被别的扩展的同步工作或换页占住。
   * 此时**编译吞吐是被「派发延迟」拖慢的**：一个编译进程结束后，其结果事件要等主线程空闲
   * 才被处理，worker 才能派发下一个单元（56 单元 / 8 并发 = 7 轮，每轮被拖 2~3 s，
   * 就是十几秒的纯等待），所以「命令行 12 s、编辑器内 30~70 s」。
   */
  private reportHostStalls(lagSum: number, lagMax: number, lagSamples: number): void {
    const windowMs = this.lagWindowStartMs ? Date.now() - this.lagWindowStartMs : 0;
    if (windowMs < 5_000 || lagSamples <= 0) return;
    const ratio = lagSum / windowMs;
    if (ratio < 0.2 || lagMax < 500) return;
    const pct = Math.round(ratio * 100);
    this.output.warn(logT(
      '[Code::Blocks] The extension host was stalled for {0}% of this build (longest single stall {1} ms). Compilation throughput is limited by these stalls, not by the compiler: each finished compiler process waits for the host to process its completion event before the next unit is dispatched. Common causes: another extension doing synchronous work, heavy memory paging (commit charge above physical RAM), or an antivirus scanning every written object file.',
      pct, Math.round(lagMax),
    ));
    this.output.warn(logT(
      'Suggestions: close memory-hungry applications / add RAM, keep the project (and page file) on an SSD, exclude the project folder from real-time antivirus scanning, and temporarily disable other extensions for this workspace (codeblocks.build.traceProcesses and the "Workspace Scan Report" command help identify them).',
    ));
    this.output.warn(logT(
      'CPU saturation is a cause too, not a symptom: {0} parallel compiler jobs on {1} logical CPUs ({2} physical cores) keep every core busy, so the extension host is only scheduled in the gaps between compiler time slices. Lower codeblocks.parallelJobs to about {3} (or close other windows) if the editor feels unresponsive during builds.',
      this.maxJobs(), os.cpus().length, estimatePhysicalCores(), estimatePhysicalCores(),
    ));
    // 关键判别：卡顿 ≠ 派发受阻。worker 在单元之间的空闲时间才是「宿主拖慢编译」的直接证据，
    // 它接近 0 就说明完成事件处理得很快（卡顿发生在编译运行期间），此时要怪的是编译器/磁盘/杀软。
    const waitMs = Math.round(this.dispatchWaitMs);
    const compileMs = Math.round(this.prof ? this.profTotalCompileMs : 0);
    if (this.spawnCount > 1 && waitMs < Math.max(200, this.spawnCount * 20)) {
      this.output.warn(logT(
        'Host stalls did not throttle this build: workers waited only {0} ms in total between units ({1} units), so the compile time was spent inside the compiler / disk / antivirus path rather than waiting for the editor. Judge this extension by `dispatch wait`, not by `host stalled ratio`.',
        waitMs, this.spawnCount,
      ));
    } else if (compileMs > 0) {
      this.output.warn(logT(
        'Host stalls did throttle this build: workers waited {0} ms between units while compiling took {1} ms. Lowering codeblocks.parallelJobs, excluding the object output directory from watch/search, or closing other extensions will shorten this wait.',
        waitMs, compileMs,
      ));
    }
  }

  private stopHostLagSampler(): void {
    this.lagActive = false;
    if (this.lagTimer) {
      clearInterval(this.lagTimer);
      this.lagTimer = undefined;
    }
  }

  /**
   * 构建开始时的系统余量提示。
   *
   * 现场排查经验：同一份工程在裸命令行里编完只要十几秒、在 VS Code 里要一分钟时，
   * 往往不是派生方式的问题，而是**整机内存被其它程序占满**（提交量远超物理内存 → 编译器
   * 工作集被反复回收/换页）。这里只在余量确实很低时提示一次，避免正常机器上的噪音；
   * 与其它归因告警同受 `codeblocks.build.performanceAdvisor` 门控。
   */
  private reportSystemHeadroom(): void {
    if (!this.adviceEnabled()) return;
    try {
      const total = os.totalmem();
      const free = os.freemem();
      if (total <= 0 || free / total >= 0.15) return;
      const gb = (n: number): string => (n / (1024 ** 3)).toFixed(1);
      this.output.warn(logT(
        '[Code::Blocks] Low free memory: {0} GB of {1} GB available — compiling with {2} parallel jobs may page heavily and make the build several times slower. Consider closing other applications or lowering codeblocks.parallelJobs.',
        gb(free), gb(total), this.maxJobs(),
      ));
    } catch {
      // 读取失败不影响构建
    }
  }

  /**
   * `codeblocks.build.traceProcesses`：构建收尾打印一行子进程统计。
   *
   * 用途：现场对照任务管理器 —— 本扩展只统计**自己派生的进程**（shell/编译器驱动），
   * 编译器再派生的 `cc1`/`as`/`ld` 不计入；若这一行的数字远小于任务管理器里的进程数，
   * 说明膨胀来自工具链层数或其它扩展（clangd / rg / 宿主重启）。
   */
  private traceProcessSummary(): void {
    if (!this.traceProcesses()) return;
    const limit = resolveJobBudget(this.scopeConfig().get<number>('parallelJobs', DEFAULT_PARALLEL_JOBS));
    this.output.info(logT(
      '[Code::Blocks] Child processes started by this build: {0} spawn(s), peak {1} alive at once (concurrency limit {2}, logical CPUs {3})',
      this.spawnCount, this.peakSpawns, limit, os.cpus().length,
    ));
  }

  private traceProcesses(): boolean {
    try {
      return this.scopeConfig().get<boolean>('build.traceProcesses', false) === true;
    } catch {
      return false;
    }
  }

  /**
   * 降低编译子进程的调度优先级（`codeblocks.build.lowerCompilerPriority`，**默认关闭**）。
   *
   * 现场问题：8 个编译器并发跑满 8 个逻辑核（4 物理核 / 8 逻辑核）时，
   * 扩展宿主进程只能抢到时间片，事件循环滞后占比 88%（最长单次 3.6 s）——子进程结束的
   * `close` 事件排队等待处理，worker 迟迟无法派发下一个单元，56 个单元 / 8 并发 = 7 轮，
   * 每轮被拖 2~3 s，就是十几秒的纯等待。
   *
   * 但后续实测推翻了「降优先级有收益」的假设：编译本身只吃 16~31 ms CPU/单元，
   * 降优先级只会让编译器在系统繁忙时更晚拿到时间片（0.8.5 实测单文件 4.6 s）。
   * 因此默认改为关闭，仅保留给「并发远大于物理核、且更在意编辑器响应」的场景手动开启。
   *
   * Windows 上 SetPriorityClass(BELOW_NORMAL) 会被 cc1/as 等后代继承（子进程继承父进程的
   * 优先级类），因此在编译器驱动上设置一次即可覆盖整棵进程树；POSIX 下等价于 nice +10。
   * 失败（权限/进程已退出）静默忽略——优先级只是优化，绝不能影响构建结果。
   */
  private demoteChild(proc: ChildProcess): void {
    const pid = proc.pid;
    if (!pid) return;
    if (!this.buildSettings().lowerCompilerPriority) return;
    try {
      os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      this.demotedSpawns += 1;
    } catch {
      // 进程已退出或平台不支持：忽略
    }
  }

  /**
   * 切换到目标声明编译器 —— 对齐 directcommands 各处 CompilerFactory::GetCompiler(target->GetCompilerID())
   * （593/634/722/965/1011/1167：模板/开关/程序/错误正则全套按目标切换）
   */
  private switchCompiler(target: BuildTarget): void {
    if (!this.resolveCompiler) return;
    const c = this.resolveCompiler(target.compilerId || this.project.compilerId);
    if (!c || c === this.compiler) return;
    this.compiler = c;
    // 错误/警告正则随编译器切换（对齐 CB 按 job 编译器 ParseOutput）
    this.parser = new OutputParser(c.regexes.length ? c.regexes : undefined);
  }

  /**
   * 无效编译器报错 —— 结构对齐 CompilerGCC::PrintInvalidCompiler（compilergcc.cpp:1756-1786）：
   * 主消息 + 已注册编译器的尝试路径 + finalMessage，三条独立错误条目（对齐 CB 三次 LogError）。
   * 文案为扩展适配；消息渲染与可用性检查见纯模块 invalidCompiler.ts（构建与运行入口共用）。
   */
  private reportInvalidCompiler(target: BuildTarget, c: Compiler | undefined, displayName: string | null, finalMessage = 'Skipping...'): void {
    this.output.error(renderInvalidCompilerMessage(`${this.project.title} - ${target.title}`, displayName));
    if (c) {
      const tried = renderTriedCompilerPaths(triedCompilerPaths(c));
      if (tried) this.output.error(tried);
    }
    this.output.error(finalMessage);
  }

  /** CommandsOnly 目标是否编译其文件（设置 codeblocks.build.compileCommandsOnlyTargets；默认 false 保持扩展原行为，true 对齐 CB 的空存根编译） */
  private compileCommandsOnlyTargets(): boolean {
    try {
      return vscode.workspace.getConfiguration('codeblocks').get<boolean>('build.compileCommandsOnlyTargets', false) === true;
    } catch {
      return false;
    }
  }

  /**
   * 构建/清理 Banner —— 对齐 PrintBanner（compilergcc.cpp:1786-1830）：
   * "-------------- <Action>: <target> in <project> (compiler: <name>)---------------"（左 14 连字符+空格，右 15 连字符）。
   */
  private printBanner(action: 'Build' | 'Clean' | 'Build file', target: BuildTarget): void {
    this.output.info('');
    this.output.info(
      `-------------- ${action}: ${target.title} in ${this.project.title} (compiler: ${this.compiler.name})---------------`,
    );
    this.output.info(logT('  Compiler program: {0}', this.compiler.programs.C));
  }

  /** 构建主循环 —— 对应 GetCompileCommands + GetTargetLinkCommands；项目级 pre/post 在目标循环外各执行一次（对齐状态机 bsProjectPreBuild/bsProjectPostBuild） */
  async build(targetTitle?: string | string[], options: BuildOptions = {}): Promise<boolean> {
    // 对齐 Build()/Rebuild()/BuildWorkspace()：每轮构建清空反引号缓存（cbClearBackticksCache，Clean 单命令不清）
    clearBackticksCache();
    // include 解析命中的负结果只在同一轮内复用（构建中新增头文件不会被旧缓存挡住）
    includeResolveCache.clear();
    // 设置快照按轮刷新（构建中改设置 → 下一次构建生效）
    this.cfgSnapshot = undefined;
    // 子进程 / 派发空档统计按轮重置（上一轮的数字不能串到本轮 profile 里）
    this.spawnCount = 0;
    this.peakSpawns = 0;
    this.demotedSpawns = 0;
    this.dispatchWaitMs = 0;
    this.dispatchWaitMaxMs = 0;
    this.profTotalCompileMs = 0;
    this.slowUnitReports = 0;
    this.budgetNoticeShown = false;
    // 第六轮 F8：命令记录按每轮构建重置（HTML 日志 full_command_line）
    this.lastCommands = [];
    // R4：编译缓存已启用但工具缺失 → 每轮构建告警一次（命令生成回退原编译器，构建行为不受影响）
    //     非 ASCII 路径说明/告警与缺失检查共用同一次配置读取
    this.ccacheAsciiMemo = undefined;
    this.warnCompilerCacheMissing();
    // M0 阶段计时探针：设置 codeblocks.build.profile 或环境变量 CB_BUILD_PROFILE=1 启用（默认关闭时零开销）
    this.profBuildStartMs = Date.now();
    const profEnabled = BuildProfiler.enabled()
      || vscode.workspace.getConfiguration('codeblocks').get<boolean>('build.profile', false) === true;
    this.prof = profEnabled ? new BuildProfiler() : undefined;
    this.startHostLagSampler();
    this.startSystemSampler();
    this.reportSystemHeadroom();

    // 编译/链接子进程 PATH 注入：bin + masterPath + extra_paths + 系统 PATH（对齐 SetupEnvironment:795-830：ReplaceMacros 展开 + 去尾分隔符 + 去重）
    const profEnvT0 = Date.now();
    const expandEnvPath = (p: string): string =>
      replaceCbMacros(p, {
        vars: envVarMap(this.project.envVars),
        customVars: this.project.customVariables ?? {},
        basePath: this.project.basePath,
      }).replace(/[\\/]+$/, '');
    const masterPath = this.compiler.masterPath ? expandEnvPath(this.compiler.masterPath) : '';
    const extraPaths = (this.compiler.extraPaths ?? []).map(expandEnvPath);
    const parts = process.platform === 'win32'
      ? [this.compilerBinPath(), masterPath, ...extraPaths, getWindowsSystemPath(), process.env.PATH ?? '']
      : [this.compilerBinPath(), masterPath, ...extraPaths, process.env.PATH ?? ''];
    const sep = process.platform === 'win32' ? ';' : ':';
    const seen = new Set<string>();
    const merged = parts.filter(Boolean).filter((p) => {
      const k = process.platform === 'win32' ? p.toLowerCase() : p;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).join(sep);
    this.buildEnv = { ...(process.env as NodeJS.ProcessEnv), PATH: merged };
    this.prof?.mark(logT('Environment preparation'), profEnvT0);

    // 无目标标题：只构建纳入 All 的目标（对齐 GetCompileCommands(target=null) 的 includeInTargetAll 过滤）
    const titles = targetTitle ? (Array.isArray(targetTitle) ? targetTitle : [targetTitle]) : undefined;
    let targets = titles
      ? this.project.buildTargets.filter((t) => titles.includes(t.title))
      : this.project.buildTargets.filter((t) => t.includeInTargetAll !== false);
    // 没有任何目标纳入 All 时回退构建全部（防御，避免 Build 无动作）
    if (!titles && targets.length === 0) {
      targets = this.project.buildTargets;
    }

    // 平台过滤 + 无效编译器过滤 —— 对齐 PreprocessJob:2745-2764 的单循环顺序：
    // 先「不支持当前平台」告警跳过（:2749-2756，原文 "<工程> - <目标>" does not support the current platform. Skipping...），
    // 再 CompilerValid + PrintInvalidCompiler（:2759-2764：编译器 ID 未注册或 masterPath 指向的编译器程序缺失 → 报错并跳过该目标）
    let invalidCompilerSkipped = 0;
    let platformSkipped = 0;
    let missingOutputSkipped = 0;
    const jobTargets: BuildTarget[] = [];
    for (const t of targets) {
      if (!supportsCurrentPlatform(t.platforms)) {
        platformSkipped++;
        this.output.warn(`"${this.project.title} - ${t.title}" does not support the current platform. Skipping...`);
        continue;
      }
      const id = t.compilerId || this.project.compilerId;
      const c = this.resolveCompiler ? this.resolveCompiler(id) : this.compiler;
      if (c === undefined || !isCompilerUsable(c)) {
        invalidCompilerSkipped++;
        this.reportInvalidCompiler(t, c, c ? c.name : (id || null));
        continue;
      }
      // D-18：目标缺 <Output> ⇒ 链接命令会退化成 `gcc -o  obj\Debug\main.o`（对象文件被当输出文件名），
      // 只靠编译器英文报错 `no input files` 兜底。CommandsOnly 目标不需要输出文件，其余类型提前拦截并给出可读错误。
      if (t.targetType !== TargetType.CommandsOnly && !this.expandedOutputFilename(t)) {
        missingOutputSkipped++;
        this.output.error(logT('[Code::Blocks] Target "{0}" has no output file name configured (<Target output="…">), build skipped', t.title));
        continue;
      }
      jobTargets.push(t);
    }
    targets = jobTargets;

    if (targets.length === 0) {
      // 收尾行对齐 NotifyJobDone（compilergcc.cpp:4123-4140）：任务列表为空（平台/无效编译器跳过）→ "Nothing to be done (all items are up-to-date)."
      // 保护性差异（P3-B）：CB 日志到此为止（内部同样按失败返回）；扩展随后照常输出失败行/汇总，便于 VS Code 端明确失败原因
      if (invalidCompilerSkipped > 0 || platformSkipped > 0 || missingOutputSkipped > 0) {
        this.output.info(logT('[Code::Blocks] Nothing to be done (all items are up-to-date).'));
      }
      vscode.window.showWarningMessage(logT('No buildable targets'));
      this.emitBuildProfile();
      return false;
    }

    // 项目级 pre-build（bsProjectPreBuild）：目标循环前执行一次；
    // 宏按第一个目标上下文展开（对齐 GetPreBuildCommands(0) 用 GetCurrentlyCompilingTarget()）
    if (this.project.commandsBeforeBuild.length) {
      const first = targets[0];
      this.switchCompiler(first);
      this.output.info(logT('[Code::Blocks] Running project pre-build script...'));
      const preCmds = this.project.commandsBeforeBuild.map((c) => this.expandScriptMacros(first, c));
      this.lastCommands.push(...preCmds);
      const preOk = await this.profTimeAsync(logT('project/pre-build'), () => runScriptCommands(
        preCmds,
        this.project.basePath,
        this.targetMacroVars(first),
        (l) => this.output.info(l),
        this.compilerBinPath(),
        options.cancel,
        this.scriptOutputHandler(options, this.project.basePath),
      ));
      if (options.cancel?.isCancelled()) {
        this.lastStats = { success: false, cancelled: true, compiledCount: 0, skippedCount: 0, failedCount: 0, linkSuccess: false, linkSkipped: true, hadCommands: false };
        this.emitBuildProfile();
        return false;
      }
      if (!preOk) {
        this.output.error(logT('[Code::Blocks] Project pre-build script failed'));
        this.lastStats = { success: false, compiledCount: 0, skippedCount: 0, failedCount: 0, linkSuccess: false, linkSkipped: true, hadCommands: false };
        this.emitBuildProfile();
        return false;
      }
    }

    // 累计各目标的统计结果（供 Build Log 视图）
    let compiledCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    let linkSuccess = true;
    let linkSkipped = true;
    let outputFilename: string | undefined;

    let ok = true;
    let cancelled = false;
    let lastHadCommands = false;
    for (const target of targets) {
      // 取消检查点：目标之间（多目标 / 工作区多项目构建）
      if (options.cancel?.isCancelled()) {
        cancelled = true;
        break;
      }
      // 构建 Banner —— 对齐 PrintBanner（bsTargetPreBuild，每个目标构建前打印；位于项目 pre-build 之后）；
      // 编译器显示名按目标编译器（对齐 GetCompiler(target->GetCompilerID())）
      this.switchCompiler(target);
      this.printBanner('Build', target);
      const result = await this.buildTarget(target, options);
      // 无论成功失败都累加统计（失败时统计已累计的部分）
      lastHadCommands = result.hadCommands;
      compiledCount += result.compiledCount;
      skippedCount += result.skippedCount;
      failedCount += result.failedCount;
      linkSuccess = linkSuccess && result.linkSuccess;
      linkSkipped = linkSkipped && result.linkSkipped;
      if (result.outputFilename) outputFilename = result.outputFilename;
      if (result.cancelled) {
        cancelled = true;
        break;
      }
      if (!result.success) {
        ok = false;
        break;
      }
    }

    // 项目级 post-build（bsProjectPostBuild）：全部目标成功后执行一次（最后一个目标上下文展开）；
    // 门控对齐状态机：m_RunProjectPostBuild = 最后一个目标 hasCommands，除非项目级 alwaysRunPostBuildSteps
    if (ok && !cancelled && this.project.commandsAfterBuild.length && (lastHadCommands || this.project.alwaysRunPostBuildSteps)) {
      const last = targets[targets.length - 1];
      this.switchCompiler(last);
      this.output.info(logT('[Code::Blocks] Running project post-build script...'));
      const postCmds = this.project.commandsAfterBuild.map((c) => this.expandScriptMacros(last, c));
      this.lastCommands.push(...postCmds);
      const postOk = await this.profTimeAsync(logT('project/post-build'), () => runScriptCommands(
        postCmds,
        this.project.basePath,
        this.targetMacroVars(last),
        (l) => this.output.info(l),
        this.compilerBinPath(),
        options.cancel,
        this.scriptOutputHandler(options, this.project.basePath),
      ));
      if (options.cancel?.isCancelled()) {
        cancelled = true;
      } else if (!postOk) {
        this.output.error(logT('[Code::Blocks] Project post-build script failed'));
        ok = false;
      }
    }

    this.lastStats = { success: ok, cancelled, compiledCount, skippedCount, failedCount, linkSuccess, linkSkipped, hadCommands: lastHadCommands, outputFilename };
    this.emitBuildProfile();
    return ok;
  }

  /**
   * 目标宏变量（内置全集 + `<Environment>` 项目/目标环境变量 + 项目自定义变量）——
   * 对齐 macrosmanager RecalcVars：目标变量后读覆盖项目（envVarMap 参数顺序）；
   * 环境变量在前、内置宏在后 → 内置宏优先（保护 TARGET_* 等核心宏）；
   * 项目自定义变量（扩展增强）最后合并保持既有优先级。
   */
  private targetMacroVars(target: BuildTarget): Record<string, string> {
    const vars = cbBuiltinVars(this.project.basePath, target.outputFilename, target.title, target.objectOutput, this.project.title, this.project.filename, this.compiler.masterPath);
    return { ...envVarMap(this.project.envVars, target.envVars), ...vars, ...this.project.customVariables };
  }

  /**
   * 展开 pre/post 命令中的编译宏（$compiler/$options/$includes 等），对齐 GenerateCommandLine。
   *
   * CommandGenerator 构造会为**全部目标**预生成命令行片段（实测 1200 文件 / 6 目标工程 48.2ms/次，
   * 而单条模板展开仅 0.7ms），故按编译器实例缓存复用：项目级 pre/post 逐条展开不再重复付出该开销
   * （switchCompiler 切换目标编译器后实例不同 → 自然失效重建；目标级路径本就在 buildTarget 内复用同一实例）。
   */
  private scriptGenCompiler: Compiler | undefined;
  private scriptGen: CommandGenerator | undefined;

  private expandScriptMacros(target: BuildTarget, cmd: string): string {
    let generator = this.scriptGen;
    if (!generator || this.scriptGenCompiler !== this.compiler) {
      generator = new CommandGenerator(this.project, this.compiler);
      this.scriptGen = generator;
      this.scriptGenCompiler = this.compiler;
    }
    return generator.generateFromTemplate(cmd, { target, pf: null, file: '', object: '', flatObject: '', deps: '', noCompilerCache: true });
  }

  /**
   * R4：编译缓存构建前检查（每次构建一次；每引擎每项只报告一次，跨引擎 10s 去抖 —— 工作区构建逐项目建引擎）。
   *
   * 两项检查共用一次配置读取（D3：每单元设置读取 ≤2 次 = 这里 + 命令生成器各一次）：
   *  1. 已启用但**未找到**工具 → 告警（命令生成静默回退原编译器，这里说明原因与出路）；
   *  2. 已找到工具 → 非 ASCII 路径说明/告警（见 reportCompilerCachePathFit）。
   *
   * 探测语义：已找到时复用会话缓存（只校验一次路径存在性）；**未找到时清空缓存**，
   * 让下一个构建重新扫描 —— 运行中安装工具后，下一构建即生效（无需重载窗口/重新检测）。
   * 这样既保留「运行中安装可被检测」，又避免 ccache 已启用时每个构建都全盘扫描
   * PATH / 常见安装目录 / WinGet Packages（后者是同步递归目录遍历）。
   */
  private compilerCacheWarned = false;
  private compilerCachePathReported = false;
  private warnCompilerCacheMissing(): void {
    if (this.compilerCacheWarned && this.compilerCachePathReported) return;
    try {
      const cfg = vscode.workspace.getConfiguration('codeblocks');
      const kind = normalizeCompilerCacheKind(cfg.get<string>('build.compilerCache', 'none'));
      if (kind === 'none') {
        // 默认关：不触发后续任何路径判断（零影响，也不多读设置）
        this.ccacheAsciiMemo = false;
        return;
      }
      const explicit = cfg.get<string>('build.compilerCachePath', '') || '';
      const resolved = resolveCompilerCachePathCached(kind, explicit);
      if (resolved) {
        // 顺带求值非 ASCII 路径规避（共用这次设置读取；命令生成侧与本引擎的源路径选择都依赖它）
        this.ccacheAsciiMemo = ccacheNeedsAsciiPaths(
          kind,
          true,
          isGnuLikeCompilerProgram(this.compiler.programs.C) || isGnuLikeCompilerProgram(this.compiler.programs.CPP),
          this.project.basePath,
        );
        this.reportCompilerCachePathFit(kind);
        return;
      }
      if (this.compilerCacheWarned) return;
      // 未找到：清空缓存供下一构建重扫（本次构建已回退原编译器）
      clearCompilerCacheResolveCache();
      // 跨引擎去抖：工作区构建 = 每项目一个引擎 → 同一配置窗口期内只告警一次
      const now = Date.now();
      const warnKey = `${kind}\u0000${explicit}`;
      if (warnKey === lastCompilerCacheWarnKey && now - lastCompilerCacheWarnAt < COMPILER_CACHE_WARN_DEBOUNCE_MS) return;
      lastCompilerCacheWarnKey = warnKey;
      lastCompilerCacheWarnAt = now;
      this.compilerCacheWarned = true;
      this.output.warn(
        logT('[Code::Blocks] Compiler cache {0} is enabled but no executable was found', kind) +
        `${explicit ? logT(' (codeblocks.build.compilerCachePath = {0} is invalid)', explicit) : logT(' (not found in PATH or common install directories)')}` +
        logT(' — This build falls back to the original compiler; run the "Code::Blocks: Install Compiler Cache" command for installation guidance, or set compilerCachePath to the correct executable path.'),
      );
    } catch {
      // 无 vscode 宿主（headless 单测）或读取失败：静默（构建不受影响）
    }
  }

  /**
   * R4：编译缓存「非 ASCII 路径」说明/告警（每引擎一次；跨引擎 10s 去抖）。
   *
   * ccache 只接受 UTF-8 预处理输出：中文 Windows 上 GCC/Clang 按系统 ANSI（GBK）写
   * `# 1 "<cwd>//"` linemarker 与源文件/头文件路径，ccache 记 `unsupported_source_encoding`
   * 后直接跑真编译器 —— 该次编译**不进缓存**（`ccache -s`：Cacheable calls 0 / Uncacheable 100%，
   * 用户侧表现为「ccache 不生效」）。工程根路径非 ASCII 由**两处**共同规避：命令生成侧追加
   * `-fno-working-directory`（CommandGenerator.appendWorkingDirSuppress）、编译单元改用工程相对
   * 源路径（compileSourcePath），此处说明一次；源文件/包含目录的非 ASCII 上述手段救不了，
   * 明确告警并给出出路，避免用户误以为缓存已生效。
   */
  private reportCompilerCachePathFit(kind: CompilerCacheKind): void {
    if (this.compilerCachePathReported) return;
    if (kind !== 'ccache') return; // sccache 无该限制（保持原行为）
    try {
      const baseNonAscii = hasNonAscii(this.project.basePath);
      // 只统计真正参与编译的文件（普通文本/笔记类文件的中文名与 ccache 无关，避免误报）
      const fileHit = firstNonAscii(
        this.project.files
          .filter((f) => {
            const ft = fileTypeOf(f.relativeFilename);
            return ft === FileType.Header || isCompilableFileType(ft);
          })
          .map((f) => f.relativeFilename),
      );
      const incHit = firstNonAscii([...(this.compiler.includeDirs ?? []), ...(this.project.includeDirs ?? [])]);
      if (!baseNonAscii && !fileHit && !incHit) return;
      // 跨引擎去抖：工作区构建 = 每项目一个引擎 → 同一路径窗口期内只提示一次
      const now = Date.now();
      const key = `${kind}\u0000${this.project.basePath}\u0000${fileHit ?? ''}\u0000${incHit ?? ''}`;
      if (key === lastCompilerCachePathKey && now - lastCompilerCachePathAt < COMPILER_CACHE_WARN_DEBOUNCE_MS) return;
      lastCompilerCachePathKey = key;
      lastCompilerCachePathAt = now;
      this.compilerCachePathReported = true;
      if (baseNonAscii) {
        const mitigated = isGnuLikeCompilerProgram(this.compiler.programs.C)
          || isGnuLikeCompilerProgram(this.compiler.programs.CPP);
        const message = mitigated
          ? logT('[Code::Blocks] Compiler cache: the project path contains non-ASCII characters — compile commands use project-relative source paths plus -fno-working-directory so that ccache can cache them (only debug sections of the object files may differ)')
          : logT('[Code::Blocks] Compiler cache: the project path contains non-ASCII characters and this compiler has no automatic workaround — ccache marks every compilation as uncacheable; use an ASCII-only project path to get cache hits');
        if (mitigated) this.output.info(message);
        else this.output.warn(message);
      }
      const remaining = fileHit ?? incHit;
      if (remaining) {
        this.output.warn(
          logT('[Code::Blocks] Compiler cache: non-ASCII paths remain in source files or include directories (for example {0}) — ccache cannot cache those compilations; rename them to ASCII or move the project to an ASCII-only path', remaining),
        );
      }
    } catch {
      // 无 vscode 宿主（headless 单测）或读取失败：静默（构建不受影响）
    }
  }

  /**
   * 收集所有目标的编译单元命令（不执行、不做增量判断），
   * 供 clangd / cpptools 的 compile_commands.json 使用。
   * 返回标准 LSP compile_commands 条目：{ directory, command, file }。
   */
  collectCompileCommands(targetTitle?: string): { directory: string; command: string; file: string; objectRel: string; targetTitle: string }[] {
    const targets = targetTitle
      ? this.project.buildTargets.filter((t) => t.title === targetTitle)
      : this.project.buildTargets;

    const entries: { directory: string; command: string; file: string; objectRel: string; targetTitle: string }[] = [];

    for (const target of targets) {
      // 平台过滤（对齐 GenerateCommandLine:238：目标不支持当前平台 → 不生成编译命令）
      if (!supportsCurrentPlatform(target.platforms)) continue;
      // CommandsOnly 目标默认不编译（开关关闭时同样不生成 clangd 条目）
      if (target.targetType === TargetType.CommandsOnly && !this.compileCommandsOnlyTargets()) continue;
      // 每目标编译器（对齐 GetCompiler(target->GetCompilerID())）
      this.switchCompiler(target);
      const generator = new CommandGenerator(this.project, this.compiler);
      // 对齐 GetProjectFilesSortedByWeight（directcommands.cpp:143-157）：目标文件列表权威，空目标不编译工程全部文件（L6）
      const files = target.files;
      const hasCpp = files.some((f) => fileUsesCppCompiler(f));

      for (const file of files) {
        // 跳过不参与编译的文件（<Option compile="0"/>）
        if (file.compile === false) continue;

        const custom = file.customBuildCommands?.[target.compilerId];
        const isCustom = custom !== undefined && custom.use;
        // 自定义 buildCommand 文件（custom.ld/custom.xm 等链接脚本/资源）不是 C/C++ 源文件，
        // clangd 无法解析，compile_commands.json 里跳过（构建仍照常处理它们）。
        if (isCustom) continue;
        // 只收集 clangd 可索引的 C/C++ 源文件（.rc 资源脚本 clangd 无法解析）
        if (!isClangdIndexable(file.relativeFilename)) continue;

        const objectRel = this.objectPathRelative(target, file);

        const command = generator.generate(CommandType.CompileObjectCmd, {
          target,
          pf: file,
          file: file.absolutePath,
          object: objectRel,
          flatObject: this.objectPathRelativeFlat(target, file),
          deps: this.depsPathFor(target, file),
          hasCppFilesToLink: hasCpp,
          nativeSep: false,
          // R4：clangd 编译数据库不注入编译缓存前缀（保证 clangd 语义与工程真实命令行匹配）
          noCompilerCache: true,
        });
        if (command) {
          entries.push({ directory: this.project.basePath, command, file: file.absolutePath, objectRel, targetTitle: target.title });
        }
      }
    }
    return entries;
  }

  /**
   * 收集 Makefile 导出数据（B4：字面编译/链接命令 + 对象依赖；不执行、不做增量判断）。
   * 编译单元与 buildTarget 循环使用同一 makeCompileUnit，链接/打包与同一套
   * linkObjectRelative / linkObjectsPrependHack / computeStaticOutput 参数，保证与真实构建一致。
   * CommandsOnly 目标（默认不编译）与平台不支持的目标跳过。
   */
  collectMakefileData(targetTitle?: string): {
    targetTitle: string;
    output: string;
    compile: { object: string; source: string; command: string }[];
    link?: { kind: 'link' | 'archive'; command: string; objects: string[] };
  }[] {
    const targets = targetTitle
      ? this.project.buildTargets.filter((t) => t.title === targetTitle)
      : this.project.buildTargets;
    const result: {
      targetTitle: string;
      output: string;
      compile: { object: string; source: string; command: string }[];
      link?: { kind: 'link' | 'archive'; command: string; objects: string[] };
    }[] = [];

    for (const target of targets) {
      if (!supportsCurrentPlatform(target.platforms)) continue;
      if (target.targetType === TargetType.CommandsOnly && !this.compileCommandsOnlyTargets()) continue;
      this.switchCompiler(target);
      const generator = new CommandGenerator(this.project, this.compiler);
      // 对齐 GetProjectFilesSortedByWeight：目标文件列表权威（L6）
      const files = target.files;
      const sortedFiles = [...files].sort(compareFilesByWeight);
      const hasCpp = sortedFiles.some((f) => fileUsesCppCompiler(f));

      // 编译单元（与 buildTarget 1b 相同的过滤：compile=false / compilerVar 空）
      const compile: { object: string; source: string; command: string }[] = [];
      for (const file of sortedFiles) {
        if (file.compile === false) continue;
        if (!file.compilerVar) continue;
        const made = this.makeCompileUnit(target, file, generator, hasCpp);
        if (!made.unit) continue;
        compile.push({
          object: this.objectPathFor(target, file),
          source: file.absolutePath,
          command: made.unit.command,
        });
      }

      // 链接对象集合（与 buildTarget 1a 一致）
      const linkFiles: ProjectFile[] = [];
      const resFiles: ProjectFile[] = [];
      for (const file of sortedFiles) {
        if (file.link === false) continue;
        const ftL = fileTypeOf(file.relativeFilename);
        if (!isLinkableFileType(ftL)) continue;
        const prog = ftL === FileType.Resource
          ? this.compiler.programs.WINDRES
          : file.compilerVar === 'CPP' ? this.compiler.programs.CPP : this.compiler.programs.C;
        if (!prog) continue;
        if (ftL === FileType.Resource) resFiles.push(file);
        else linkFiles.push(file);
      }

      let link: { kind: 'link' | 'archive'; command: string; objects: string[] } | undefined;
      if (target.targetType !== TargetType.CommandsOnly && (linkFiles.length || resFiles.length)) {
        const isOw = (target.compilerId || '').toLowerCase() === 'ow';
        const allObjectsAbs = [...linkFiles, ...resFiles].map((f) => this.linkObjectAbs(target, f));
        if (target.targetType === TargetType.StaticLib) {
          const hack = generator.linkObjectsPrependHack();
          const objects = linkFiles.map((f) => hack + quoteIfNeeded(this.linkObjectRelative(target, f)));
          const objectsFlat = linkFiles.map((f) => hack + quoteIfNeeded(this.linkObjectRelativeFlat(target, f)));
          const objectSep = isOw ? ' ' : this.compiler.switches.objectSeparator;
          const cmd = generator.generate(CommandType.LinkStaticCmd, {
            target, pf: null, file: '', object: objects.join(objectSep), flatObject: objectsFlat.join(objectSep), deps: '', hasCppFilesToLink: false,
          });
          if (cmd) link = { kind: 'archive', command: cmd, objects: allObjectsAbs };
        } else {
          const linkObjects = linkFiles.map((f) => quoteIfNeeded(this.linkObjectRelative(target, f)));
          const resObjects = resFiles.map((f) => quoteIfNeeded(this.objectPathRelative(target, f)));
          const linkObjectsFlat = linkFiles.map((f) => quoteIfNeeded(this.linkObjectRelativeFlat(target, f)));
          const linkObjectStr = isOw
            ? (linkObjects.length ? 'file ' : '') + linkObjects.join(' ')
            : linkObjects.join(this.compiler.switches.objectSeparator);
          const resObjectStr = isOw
            ? resObjects.map((o) => 'option resource=' + o).join(' ')
            : resObjects.join(this.compiler.switches.objectSeparator);
          const cmd = generator.generate(this.linkCommandType(target), {
            target, pf: null, file: '', object: linkObjectStr,
            flatObject: linkObjectsFlat.join(isOw ? ' ' : this.compiler.switches.objectSeparator),
            deps: resObjectStr, hasCppFilesToLink: linkFiles.some((f) => f.compilerVar === 'CPP'),
          });
          if (cmd) link = { kind: 'link', command: cmd, objects: allObjectsAbs };
        }
      }

      result.push({
        targetTitle: target.title,
        output: this.expectedOutputFile(target),
        compile,
        link,
      });
    }
    return result;
  }

  /**
   * 文件是否可能产生编译命令（对齐 GetCompileFileCommand 分类：自定义命令 / 可编译类型 / PCH 头文件 / 生成器文件）。
   * A2：把「过期判定」提前到命令生成前（对齐 GetTargetCompileCommands:558「force || IsObjectOutdated → GetCompileFileCommand」）
   * 时需先据此分类——非候选文件保持原有「条目计数」路径且不触发命令生成；makeCompileUnit 与本判定共用同一条件。
   */
  private isCompileCandidate(target: BuildTarget, file: ProjectFile): boolean {
    const custom = file.customBuildCommands?.[target.compilerId];
    if (custom !== undefined && custom.use) return true;
    const ft = fileTypeOf(file.relativeFilename);
    if (isCompilableFileType(ft)) return true;
    if (ft === FileType.Header && this.compiler.switches.supportsPCH) return true;
    return (file.generatedFiles?.length ?? 0) > 0;
  }

  /**
   * 编译单元源文件路径（对齐 GetCompileFileCommand：UseFullSourcePaths → 绝对路径，资源文件再转短路径）。
   *
   * R4 例外：ccache 已启用且工程根路径含非 ASCII 时改用**工程相对路径** —— 绝对路径会把
   * 中文目录的 GBK 字节带进 `# 1 "<源文件>"` linemarker，ccache 因此拒绝缓存；
   * 相对路径 + `-fno-working-directory`（命令生成侧追加）后预处理输出全为 ASCII。
   * 源文件相对路径本身含非 ASCII 时相对化无效，保持原绝对路径（由构建开始告警说明）。
   */
  private compileSourcePath(file: ProjectFile, ft: FileType): string {
    if (!this.compiler.switches.useFullSourcePaths) return file.relativeFilename;
    // 资源文件走 windres（不前置缓存程序、也不加抑制开关）→ 维持 CB 的绝对路径 + 短路径语义
    if (ft !== FileType.Resource && this.ccacheAsciiPathWorkaround() && !hasNonAscii(file.relativeFilename)) {
      return file.relativeFilename;
    }
    return ft === FileType.Resource && process.platform === 'win32'
      ? shortPathWin(file.absolutePath)
      : file.absolutePath;
  }

  /**
   * R4：ccache 非 ASCII 路径规避是否启用（ccache + 工具已解析 + GCC/Clang + 工程根非 ASCII）。
   * 每轮构建惰性求值一次：`build()` 由 warnCompilerCacheMissing 顺带赋值（共用一次设置读取），
   * 其它入口（单文件编译 / Makefile 视图）首次用到时自行求值。
   */
  private ccacheAsciiMemo: boolean | undefined;
  private ccacheAsciiPathWorkaround(): boolean {
    if (this.ccacheAsciiMemo !== undefined) return this.ccacheAsciiMemo;
    let on = false;
    try {
      const cfg = vscode.workspace.getConfiguration('codeblocks');
      const kind = normalizeCompilerCacheKind(cfg.get<string>('build.compilerCache', 'none'));
      if (kind === 'ccache') {
        const explicit = cfg.get<string>('build.compilerCachePath', '') || '';
        on = ccacheNeedsAsciiPaths(
          kind,
          resolveCompilerCachePathCached(kind, explicit) !== undefined,
          isGnuLikeCompilerProgram(this.compiler.programs.C) || isGnuLikeCompilerProgram(this.compiler.programs.CPP),
          this.project.basePath,
        );
      }
    } catch {
      on = false;
    }
    this.ccacheAsciiMemo = on;
    return on;
  }

  /**
   * 构造单个文件的编译单元 —— 对齐 GetCompileFileCommand（directcommands.cpp:262）。
   * 整目标构建（1b 循环）与单文件编译（compileFile）复用本方法，保证两条路径产出的命令字节级一致。
   * - compile=false / compilerVar 为空由调用方先行过滤；
   * - not-compilable：非自定义命令、非可编译类型、非 PCH 头文件、非生成器文件；
   * - no-command：命令展开后为空/纯空白（工具未匹配/程序缺失）。
   */
  private makeCompileUnit(
    target: BuildTarget,
    file: ProjectFile,
    generator: CommandGenerator,
    hasCpp: boolean,
  ): { unit?: CompileUnit; reason: 'ok' | 'not-compilable' | 'no-command' } {
    const custom = file.customBuildCommands?.[target.compilerId];
    const isCustom = custom !== undefined && custom.use;
    const ft = fileTypeOf(file.relativeFilename);
    const isHeader = ft === FileType.Header;
    // 自定义命令文件（custom.ld/custom.xm 等）或可编译类型（源文件/资源文件）才编译；
    // 头文件在编译器 supportsPCH 时也编译为 .gch（对齐 GetCompileFileCommand 的 is_header && supportsPCH）；
    // 生成器文件（编译器工具 gen 属性声明生成文件）也编译（对齐 AddFile localCompile 的 !GenFilesHackMap.empty()）
    // A2：与 isCompileCandidate 同一条件（收集循环已提前分类；此处保留以维持单文件编译路径语义）。
    if (!this.isCompileCandidate(target, file)) {
      return { reason: 'not-compilable' };
    }

    // 绝对对象路径用于增量判断/响应文件基础名，相对对象路径用于命令行（避免含空格路径）
    const objectRel = this.objectPathRelative(target, file);
    const object = this.objectPathFor(target, file);
    const deps = this.depsPathFor(target, file);

    let command: string;
    if (isCustom) {
      // 自定义编译命令：直接展开 $compiler/$file 等内置宏 + $(...) 变量
      command = this.expandCustomCommand(custom.command, generator, target, file, objectRel);
    } else {
      // 源文件路径（对齐 GetCompileFileCommand：UseFullSourcePaths 时绝对路径（资源文件再转短路径），否则相对路径）
      const srcFile = this.compileSourcePath(file, ft);
      // 资源文件走 CompileResourceCmd（windres），其余走 CompileObjectCmd（对齐 GetCompileFileCommand）
      const cmdType = ft === FileType.Resource ? CommandType.CompileResourceCmd : CommandType.CompileObjectCmd;
      command = generator.generate(cmdType, {
        target,
        pf: file,
        file: srcFile,
        object: objectRel,
        // flatObject 恒为扁平命名（对齐 pfd.object_file_flat，与 useFlatObjects 无关）
        flatObject: this.objectPathRelativeFlat(target, file),
        deps,
        hasCppFilesToLink: hasCpp,
      });
    }
    // PCH 头文件：编译前删除旧 .gch（对齐 directcommands.cpp 的 wxRemoveFile，避免陈旧产物）。
    // 只记录路径，不在命令生成阶段删除 —— 本方法也被 Makefile 导出 / 编译命令查看复用，
    // 那里必须无副作用。真正的删除在 runSingleCommand 派发前执行。
    const pchGchPath = isHeader
      ? (path.isAbsolute(objectRel) ? objectRel : path.join(this.project.basePath, objectRel))
      : undefined;
    // 对齐 AddCommandsToArray：展开后为空/纯空白的命令（如 buildCommand=" " 的 no-op）不执行
    if (!command || command.trim() === '') {
      return { reason: 'no-command' };
    }
    return {
      reason: 'ok',
      unit: {
        target,
        file,
        command,
        cwd: this.project.basePath,
        isPch: isHeader,
        pchGchPath,
        // 响应文件基础名对齐 CheckForToLongCommandLine：对象目录 + 源文件名（含扩展）→ <对象目录>/<源文件名>.respFile
        respBase: path.join(path.dirname(object), path.basename(file.relativeFilename)),
      },
    };
  }

  /**
   * 单文件编译 —— 对齐 directcommands.cpp CompileFile：只编译指定源文件
   * （自定义 buildCommand 文件同样支持；增量判断与整目标构建一致）。返回是否成功。
   */
  async compileFile(targetTitle: string, fileRel: string, options: BuildOptions): Promise<boolean> {
    // 设置快照按轮刷新（与整目标构建一致）
    this.cfgSnapshot = undefined;
    this.ccacheAsciiMemo = undefined;
    const target = this.project.buildTargets.find((t) => t.title === targetTitle);
    if (!target) {
      this.output.error(logT('[Code::Blocks] Build target not found: {0}', targetTitle));
      return false;
    }
    // 每目标编译器（对齐 GetCompiler(target->GetCompilerID())）
    this.switchCompiler(target);
    // 对齐 GetProjectFilesSortedByWeight：目标文件列表权威（L6）
    const files = target.files;
    const file = files.find((f) => f.relativeFilename === fileRel);
    if (!file) {
      this.output.error(logT('[Code::Blocks] File is not in target "{0}": {1}', targetTitle, fileRel));
      return false;
    }
    // 对齐 GetBuildTargetForFile（compilergcc.cpp:3119-3145）：文件未归属当前目标（或未归属任何目标）→ 拒绝
    if (!file.buildTargets.includes(targetTitle)) {
      this.output.error(`[Code::Blocks] error: Cannot find target for file: ${fileRel}`);
      return false;
    }
    // CommandsOnly 目标默认不编译文件（对齐扩展默认行为；开启 codeblocks.build.compileCommandsOnlyTargets 时按 CB 空存根编译）
    if (target.targetType === TargetType.CommandsOnly && !this.compileCommandsOnlyTargets()) {
      this.output.warn(logT('[Code::Blocks] CommandsOnly target "{0}" does not compile its files by default (enable the codeblocks.build.compileCommandsOnlyTargets setting to match CB)', targetTitle));
      return false;
    }
    // 单文件编译 Banner —— 对齐 PrintBanner(baBuildFile)（CompileFile:3156）
    this.printBanner('Build file', target);
    if (file.compile === false) {
      this.output.warn(logT('[Code::Blocks] File excluded from compilation (compile="0"), skipped: {0}', fileRel));
      return false;
    }
    if (!file.compilerVar) {
      this.output.warn(`[Code::Blocks] Cannot resolve compiler var for project file: ${fileRel}`);
      return false;
    }

    const generator = new CommandGenerator(this.project, this.compiler);
    const hasCpp = files.some((f) => fileUsesCppCompiler(f));
    const made = this.makeCompileUnit(target, file, generator, hasCpp);
    if (made.reason === 'not-compilable') {
      this.output.info(logT('[Code::Blocks] Skipped (not a compilable file): {0}', fileRel));
      return false;
    }
    if (made.reason === 'no-command') {
      this.output.warn(`[Code::Blocks] Skipping file (no compiler program set): ${fileRel}`);
      return false;
    }
    const unit = made.unit!;

    // 增量判断（对齐 CompileFile 的 IsObjectOutdated 前置检查；deps 目录用关系合并后的有序目录，对齐 DepsSearchStart）
    const object = this.objectPathFor(target, file);
    if (!options.rebuild && this.isUpToDate(file.absolutePath, object, this.getIncludeDirs(target, generator), new Map())) {
      this.output.info(`[Code::Blocks] ${fileRel} ${logT('is up to date')}`);
      return true;
    }

    // 对象父目录缺失则创建（对齐 CompileFile 的 CreateDirRecursively）
    const objectDir = path.dirname(object);
    if (objectDir && !this.ensureDir(objectDir, 'debug')) {
      this.output.error(logT('[Code::Blocks] Failed to create the object directory: {0}', objectDir));
      return false;
    }

    this.output.info(`[Code::Blocks] ${logT('Compiling')}: ${fileRel}`);
    if (this.verboseOutput()) {
      this.output.info(unit.command);
    }
    return this.runSingleCommand(unit.command, unit.cwd, options, unit.respBase, unit.pchGchPath);
  }

  /**
   * 单文件清理 —— 对齐 CB 25.03 OnCleanFile（compilergcc.cpp:3275-3312）：只删除对象文件。
   * （GetCleanSingleFileCommand 在 25.03 中无调用方；.depend 仅全量 Clean 删除）
   */
  cleanFile(targetTitle: string, fileRel: string): void {
    const target = this.project.buildTargets.find((t) => t.title === targetTitle);
    if (!target) return;
    // 每目标编译器（对齐 GetCompiler(target->GetCompilerID())）
    this.switchCompiler(target);
    // 对齐 GetProjectFilesSortedByWeight：目标文件列表权威（L6）
    const files = target.files;
    const file = files.find((f) => f.relativeFilename === fileRel);
    if (!file) return;
    // 对齐 GetBuildTargetForFile：文件未归属当前目标（或未归属任何目标）→ 静默跳过
    if (!file.buildTargets.includes(targetTitle)) return;
    if (!file.compilerVar) {
      this.output.warn(`[Code::Blocks] Cannot resolve compiler var for project file: ${fileRel}`);
      return;
    }
    const objectRel = this.objectPathRelative(target, file);
    if (objectRel && objectRel !== fileRel) {
      const objAbs = this.objectPathFor(target, file);
      if (this.removeFileIfExists(objAbs)) {
        this.output.info(`[Code::Blocks] Deleted: ${objectRel}`);
      } else {
        // D-08：必须用户可见（此前为 debug 级，普通输出通道会丢弃；上层还会先 clear() → 面板空白且零反馈）
        this.output.info(logT('[Code::Blocks] No object files to clean: {0}', fileRel));
      }
    } else {
      this.output.info(logT('[Code::Blocks] No object files to clean: {0}', fileRel));
    }
  }

  /**
   * 构造「已取消」统计对象 —— 取消不是失败：
   * failedCount 不计被强杀的编译进程，success=false 但 cancelled=true 供上层区分。
   */
  private cancelledStats(target: BuildTarget, compiledCount: number, skippedCount: number): BuildTargetStats {
    return {
      success: false,
      cancelled: true,
      compiledCount,
      skippedCount,
      failedCount: 0,
      linkSuccess: false,
      linkSkipped: target.targetType === TargetType.StaticLib,
      hadCommands: compiledCount > 0,
      outputFilename: target.outputFilename,
    };
  }

  /** 构建单个目标（始终返回统计对象，用 success 标记成败） */
  private async buildTarget(target: BuildTarget, options: BuildOptions): Promise<BuildTargetStats> {
    // 每目标编译器（对齐 GetCompiler(target->GetCompilerID())；banner 已在 build() 切换，此处幂等）
    this.switchCompiler(target);
    // M0 探针：目标级键前缀 + 首编译 spawn 延迟基准（目标处理起点）
    this.profPrefix = `${target.title}/`;
    this.profTargetStartMs = Date.now();
    this.profFirstSpawnSeen = false;
    // 本次目标构建的耗时记录（提前 return 路径也要清空，避免汇总显示上次构建的 Top3）
    this.compileTimings = [];
    this.lastCompileTimings = [];
    const macroVars = this.targetMacroVars(target);
    const generator = new CommandGenerator(this.project, this.compiler);

    // 展开 pre/post 命令中的编译宏（$compiler/$options/$includes 等），对齐 Code::Blocks GenerateCommandLine
    // （directcommands.cpp GetPreBuildCommands：GenerateCommandLine(cmd, target, 0, "", ...)）
    const expandScriptMacros = (cmd: string): string =>
      generator.generateFromTemplate(cmd, { target, pf: null, file: '', object: '', flatObject: '', deps: '', noCompilerCache: true });

    // 构建脚本（<Script file>）：Code::Blocks 用 Squirrel 脚本引擎，扩展暂不支持，明确警告跳过
    const buildScripts = [...this.project.buildScripts, ...target.buildScripts];
    for (const s of buildScripts) {
      this.output.warn(logT('[Code::Blocks] Squirrel build scripts are not supported yet, skipped: {0}', s));
    }

    if (target.targetType === TargetType.CommandsOnly && !this.compileCommandsOnlyTargets()) {
      // 默认行为：仅执行目标级 pre/post build 命令（项目级在 build() 层各执行一次，对齐状态机 bsProjectPreBuild/bsProjectPostBuild）
      // （开启 codeblocks.build.compileCommandsOnlyTargets 时对齐 CB：照常编译文件，命令不带选项/include）
      const runAndCheck = async (cmds: string[], phase: 'pre' | 'post'): Promise<boolean | undefined> => {
        if (!cmds.length) return true;
        this.output.info(logT('[Code::Blocks] Running target {0}-build script ({1})...', phase, target.title));
        this.lastCommands.push(...cmds);
        const r = await runScriptCommands(cmds, this.project.basePath, macroVars, (l) => this.output.info(l), this.compilerBinPath(), options.cancel, this.scriptOutputHandler(options, this.project.basePath));
        if (r) return true;
        if (options.cancel?.isCancelled()) return undefined;
        this.output.error(logT('[Code::Blocks] Target "{0}" {1}-build script failed', target.title, phase));
        return false;
      };
      const pre = target.commandsBeforeBuild.map(expandScriptMacros);
      const post = target.commandsAfterBuild.map(expandScriptMacros);
      const preR = await runAndCheck(pre, 'pre');
      if (preR === undefined) return this.cancelledStats(target, 0, 0);
      if (preR === false) {
        return { success: false, compiledCount: 0, skippedCount: 0, failedCount: 0, linkSuccess: false, linkSkipped: true, hadCommands: false, outputFilename: target.outputFilename };
      }
      const postR = await runAndCheck(post, 'post');
      if (postR === undefined) return this.cancelledStats(target, 0, 0);
      if (postR === false) {
        return { success: false, compiledCount: 0, skippedCount: 0, failedCount: 0, linkSuccess: false, linkSkipped: true, hadCommands: false, outputFilename: target.outputFilename };
      }
      // CommandsOnly 目标的「命令」= 目标级 post 命令（对齐 GetTargetLinkCommands ttCommandsOnly 分支把 post 命令作为链接命令产出）
      return { success: true, compiledCount: 0, skippedCount: 0, failedCount: 0, linkSuccess: true, linkSkipped: true, hadCommands: target.commandsAfterBuild.length > 0 };
    }

    // 全量编译（rebuild）对齐 CodeBlocks Rebuild：先删除对象输出目录，再全量编译
    if (options.rebuild) {
      this.cleanTarget(target);
    }

    // 目标级 pre-build 脚本（项目级在 build() 层执行一次，对齐状态机）
    const preCommands = [...target.commandsBeforeBuild].map(expandScriptMacros);

    // 0. pre-build 脚本
    if (preCommands.length) {
      this.output.info(logT('[Code::Blocks] Running target pre-build script ({0})...', target.title));
      this.lastCommands.push(...preCommands);
      const preOk = await this.profTimeAsync(this.profPrefix + logT('target pre-build'), () => runScriptCommands(preCommands, this.project.basePath, macroVars, (l) => this.output.info(l), this.compilerBinPath(), options.cancel, this.scriptOutputHandler(options, this.project.basePath)));
      if (!preOk) {
        // 取消优先判定（被强杀的脚本进程返回失败，但语义是取消）
        if (options.cancel?.isCancelled()) {
          return this.cancelledStats(target, 0, 0);
        }
        this.output.error(logT('[Code::Blocks] Target "{0}" pre-build script failed', target.title));
        return { success: false, compiledCount: 0, skippedCount: 0, failedCount: 0, linkSuccess: false, linkSkipped: target.targetType === TargetType.StaticLib, hadCommands: false, outputFilename: target.outputFilename };
      }
    }

    // 1. 编译所有文件（增量：跳过未变更文件）
    const units: CompileUnit[] = [];
    // 对齐 GetProjectFilesSortedByWeight：目标文件列表权威（L6）
    const files = target.files;
    // 按 weight 排序（对齐 GetProjectFilesSortedByWeight：weight 升序，同 weight 按文件名）
    const sortedFiles = [...files].sort(compareFilesByWeight);
    const hasCpp = sortedFiles.some((f) => fileUsesCppCompiler(f));

    // 头文件依赖扫描（增量编译）：目录集 = 关系合并后的有序 include 目录 + 反引号派生目录（对齐 DepsSearchStart），
    // 再逐个展开宏（含项目自定义变量，对齐 depsAddSearchDir 前的 ReplaceMacros）
    const includeDirs = this.getIncludeDirs(target, generator).map((d) =>
      replaceCbMacros(d, { vars: macroVars, customVars: this.project.customVariables ?? {} }),
    );
    const depsCache = new Map<string, number>();

    // 1a. 链接对象集合（独立于编译，对应 GetTargetLinkCommands：link=true 且可链接类型。
    //     对齐 CodeBlocks GetProjectFilesSortedByWeight(target, false, true) 只过滤 !pf->link，
    //     link 默认值由文件类型决定（.c/.cpp 等可链接，.xm/.ld 等不可链接）——
    //     因此带自定义 buildCommand 的 .c 文件仍须参与链接，
    //     而 custom.ld/custom.xm 因扩展名非可链接类型被 isLinkableFileType 排除；
    //     资源文件（.rc）单独到 resFiles（$link_resobjects），其余到 linkFiles（$link_objects））
    const linkFiles: ProjectFile[] = [];
    const resFiles: ProjectFile[] = [];
    for (const file of sortedFiles) {
      if (file.link === false) continue;
      const ftL = fileTypeOf(file.relativeFilename);
      if (!isLinkableFileType(ftL)) continue;
      // 对齐 GetTargetLinkCommands：$compiler 宏为空（对应文件编译器程序缺失）→ 跳过并提示
      const prog = ftL === FileType.Resource
        ? this.compiler.programs.WINDRES
        : file.compilerVar === 'CPP' ? this.compiler.programs.CPP : this.compiler.programs.C;
      if (!prog) {
        this.output.debug(`[Code::Blocks] Skipping file (no compiler program set): ${file.relativeFilename}`);
        continue;
      }
      if (ftL === FileType.Resource) {
        resFiles.push(file);
      } else {
        linkFiles.push(file);
      }
    }

    // 1b. 编译单元（对应 GetCompileFileCommand：compile=true 且可编译类型或自定义命令）
    let skippedCount = 0;
    // 生成文件单元延后编译（对齐 GetCompileFileCommand 的「生成器命令 → COMPILER_WAIT → 生成文件命令」：
    // 生成器先产出源文件，生成文件才能编译）
    const deferredUnits: CompileUnit[] = [];
    // CB 条目计数强制（对齐 GetTargetCompileCommands:585「GetLinkCommands(target, ret.GetCount() != counter)」）：
    // 编译列表中「过期但无可执行命令」的文件（自定义空命令 / 工具未匹配）在 CB 中同样产生日志条目
    // （directcommands.cpp:350 Skipping 行 / :357 Compiling 行）→ 链接阶段被强制。
    // 此类文件的对象永不产生（如 custom.ld → <对象目录>/custom.o），故每次构建都强制重链接/重新打包（与 CB 一致）。
    const staleNoopFiles: string[] = [];
    // CB else 分支条目（对齐 GetTargetCompileCommands:562-566）：源文件缺失时 IsObjectOutdated 返回 false 但
    // errorStr 非空 → WARNING 条目计入 ret → 同样强制链接（WARNING 文案由 isUpToDate 输出）。
    const missingSourceFiles: string[] = [];
    // M0 探针：收集阶段（全循环 = 增量判定 + 命令生成 + 过滤）
    const profCollectT0 = Date.now();
    // 增量判定与命令生成是同步文件系统扫描（含 #include 依赖递归），大工程会长时间占住宿主主线程；
    // 每 32 个文件让出一次事件循环，构建期间的 UI 与其它扩展保持响应。
    let collectIdx = 0;
    for (const file of sortedFiles) {
      if ((collectIdx++ & 31) === 31) await yieldToHost();
      // 跳过不参与编译的文件（<Option compile="0"/>）
      if (file.compile === false) continue;
      // 对齐 CB：源缺失的编译文件（含 compilerVar 为空者——else 分支在 GetCompileFileCommand 之前判定）计入 WARNING 条目 → 强制。
      // autoGeneratedBy 在 CB 主循环被跳过（directcommands.cpp:553）不产生条目；rebuild 走 force 分支（命令失败中止），无需计入。
      if (!options.rebuild && !file.autoGeneratedBy && !fs.existsSync(file.absolutePath)) {
        missingSourceFiles.push(file.relativeFilename);
      }
      // 对齐 GetCompileFileCommand：compilerVar 为空 → 跳过（Cannot resolve compiler var；CB 返回空数组不产生条目，故不强制链接）
      if (!file.compilerVar) {
        // 对齐 CB else 分支（directcommands.cpp:562-566）：WARNING 在 GetCompileFileCommand 的 compilerVar
        // 判定之前输出（IsObjectOutdated 先于它执行），源缺失时此处补齐文案（强制已由 missingSourceFiles 计入）。
        if (!options.rebuild && !file.autoGeneratedBy && !fs.existsSync(file.absolutePath)) {
          this.output.warn(`WARNING: Can't read file's timestamp: ${file.absolutePath}`);
        }
        this.output.debug(`[Code::Blocks] Cannot resolve compiler var for project file: ${file.relativeFilename}`);
        continue;
      }

      const isHeader = fileTypeOf(file.relativeFilename) === FileType.Header;

      // A2：非编译候选文件（GetCompileFileCommand 分类以外的文件）不生成命令；
      // 过期（对象永不产生）时按条目计数强制重链（对齐 directcommands.cpp:350 Skipping 条目语义）。
      if (!this.isCompileCandidate(target, file)) {
        // autoGeneratedBy 文件在 CB 主循环被跳过（directcommands.cpp:553），不产生条目。
        if (!file.autoGeneratedBy
          && (options.rebuild || !this.profIsUpToDate(file, this.objectPathFor(target, file), includeDirs, depsCache))) {
          staleNoopFiles.push(file.relativeFilename);
        }
        continue;
      }

      // 绝对对象路径用于增量判断，相对对象路径用于命令行（避免含空格路径）
      const object = this.objectPathFor(target, file);

      // A2（对齐 GetTargetCompileCommands:558「force || IsObjectOutdated → GetCompileFileCommand」）：
      // 先判过期，up-to-date 文件不再生成命令（原实现先生成后丢弃，纯浪费 ~0.25–0.31s/次）；
      // （Code::Blocks 对自定义 buildCommand 文件同样执行 IsObjectOutdated 判断）
      if (!options.rebuild && this.profIsUpToDate(file, object, includeDirs, depsCache)) {
        skippedCount++;
        if (this.verboseOutput()) {
          this.output.info(`[Skipping] ${file.relativeFilename} (up to date)`);
        } else {
          this.output.debug(`[Skipping] ${file.relativeFilename} (up to date)`);
        }
        continue;
      }

      // 过期/强制：生成命令（对齐 GetCompileFileCommand）
      const made = this.prof
        ? this.prof.time(logT('{0}command generation', this.profPrefix), () => this.makeCompileUnit(target, file, generator, hasCpp))
        : this.makeCompileUnit(target, file, generator, hasCpp);
      if (made.reason === 'not-compilable' || made.reason === 'no-command') {
        // 此处必为过期/强制（up-to-date 已在上方过滤）：仍产生条目 → 计入强制链接（对齐 IsObjectOutdated=true 语义）。
        // no-command 的 debug 日志同样只在过期/强制分支出现（CB 不生成命令时亦不打印）。
        if (!file.autoGeneratedBy) {
          staleNoopFiles.push(file.relativeFilename);
        }
        if (made.reason === 'no-command' && !isHeader) {
          // 对齐 GetCompileFileCommand：命令为空（工具未匹配/程序缺失）→ 跳过日志（头文件除外）
          this.output.debug(`[Code::Blocks] Skipping file (no compiler program set): ${file.relativeFilename}`);
        }
        continue;
      }
      const unit = made.unit!;

      // 生成文件延后到所有常规编译之后（保证生成器已产出源文件）
      if (file.autoGeneratedBy) deferredUnits.push(unit);
      else units.push(unit);
    }
    // M0 探针：收集阶段结束（增量判定 + 命令生成 + 过滤的合计）
    this.profAdd(logT('{0}collect phase', this.profPrefix), Date.now() - profCollectT0);
    if (this.prof) {
      this.prof.count(logT('{0}collect stats (target file count)', this.profPrefix), sortedFiles.length);
      this.prof.count(logT('{0}collect stats (to compile)', this.profPrefix), units.length + deferredUnits.length);
      this.prof.count(logT('{0}collect stats (skipped)', this.profPrefix), skippedCount);
      this.prof.count(logT('{0}collect stats (stale noop)', this.profPrefix), staleNoopFiles.length);
    }

    // 创建所有对象文件的父目录（对应 CodeBlocks 的 CreateDirRecursively）
    // 否则 GCC 无法创建 Output\obj\plugin\xxx.o 等子目录下的对象文件
    this.prof
      ? this.prof.time(logT('{0}object directory creation', this.profPrefix), () => this.ensureObjectDirs([...units, ...deferredUnits]))
      : this.ensureObjectDirs([...units, ...deferredUnits]);

    // 无需要编译的文件（且输出已存在）→ 目标已最新；但外部依赖更新仍需重链接（对齐 GetTargetLinkCommands：AreExternalDepsOutdated 先于 !force 返回）
    if (units.length === 0 && deferredUnits.length === 0) {
      const outAbs = this.resolveOutputFile(target);
      if (fs.existsSync(outAbs)) {
        // CommandsOnly 已在上方 return，此处目标必为可链接类型
        // 外部依赖缺失同样输出 WARNING（对齐 GetTargetLinkCommands:707-720）
        const missing: string[] = [];
        const externalForce = this.areExternalDepsOutdated(target, outAbs, missing);
        if (missing.length) {
          this.output.warn(`WARNING: Target '${this.project.title}/${target.title}': Unable to resolve ${missing.length} external dependency/ies:`);
          for (const m of missing) this.output.debug(`        ${m}`);
        }
        // 链接输入（.ld 等，保护性增强）比输出新 → 强制重链接（继续进入链接/打包阶段，日志在链接块输出）
        const linkInputForce = this.linkInputsOutdated(target, outAbs) !== null;
        // CB 条目计数强制（对齐 directcommands.cpp:585）：过期但无可执行命令 / 源缺失的编译文件同样产生条目 → 强制链接/打包
        if (!externalForce && !linkInputForce && staleNoopFiles.length === 0 && missingSourceFiles.length === 0) {
          this.output.info(logT('[Code::Blocks] Nothing to be done (all items are up-to-date).'));
          // 目标已最新（hasCommands=false）：仅当 alwaysRunPostBuildSteps 为真时才执行 post-build（对齐 CodeBlocks）
          if (!(await this.runPostBuild(target, macroVars, expandScriptMacros, false, options))) {
            if (options.cancel?.isCancelled()) {
              return this.cancelledStats(target, 0, skippedCount);
            }
            return {
              success: false, compiledCount: 0, skippedCount, failedCount: 0,
              linkSuccess: false, linkSkipped: target.targetType === TargetType.StaticLib,
              hadCommands: false, outputFilename: target.outputFilename,
            };
          }
          return {
            success: true, compiledCount: 0, skippedCount, failedCount: 0,
            linkSuccess: true, linkSkipped: target.targetType === TargetType.StaticLib,
            hadCommands: false, outputFilename: target.outputFilename,
          };
        }
        // 外部依赖或链接输入更新：继续执行链接/打包阶段（重新检查会输出 WARNING / Re-linking 日志）
      }
      // 输出缺失但无新编译：仍尝试链接（对象可能已存在）
    }

    // 并行编译（受配置限制）；生成文件在常规编译全部完成后执行
    const totalUnits = units.length + deferredUnits.length;
    const compileStartMs = Date.now();
    const maxJobs = this.maxJobs();
    const results = await this.runInParallel(units, maxJobs, options, totalUnits);
    // 失败即停：常规编译出现失败时不再派发生成文件单元（对齐 CB OnJobEnd 清队列语义）
    if (deferredUnits.length && !results.includes(undefined)) {
      results.push(...(await this.runInParallel(deferredUnits, maxJobs, options, totalUnits)));
    }
    const compileSec = ((Date.now() - compileStartMs) / 1000).toFixed(1);
    // M0 探针：编译墙钟（并行调度全程；含宿主输出解析，解析单独另行统计）
    this.profTotalCompileMs = Date.now() - compileStartMs;
    this.profAdd(logT('{0}compile wall clock', this.profPrefix), this.profTotalCompileMs);
    this.lastCompileTimings = [...this.compileTimings];

    // 取消检查点：被强杀的编译进程 close 返回失败，但语义是取消而非失败（failedCount 不计）
    if (options.cancel?.isCancelled()) {
      return this.cancelledStats(target, results.filter((r) => r).length, skippedCount);
    }

    const failedCount = results.filter((r) => r === false).length;
    if (failedCount > 0) {
      // 失败即停统计（对齐 CB 清队列）：未派发单元（undefined）不计入失败，仅提示
      const notDispatched = results.filter((r) => r === undefined).length;
      if (notDispatched > 0) {
        this.output.info(`[Code::Blocks] ${logT('Compilation failed: {0} unit(s) not dispatched (fail-fast, CB queue-clear semantics)', notDispatched)}`);
      }
      this.output.error(logT('[Code::Blocks] Target "{0}" compile failed', target.title));
      return {
        success: false,
        compiledCount: results.filter((r) => r === true).length, // 编译成功的文件数（未派发单元不计）
        skippedCount,
        failedCount,
        linkSuccess: false,
        linkSkipped: target.targetType === TargetType.StaticLib,
        hadCommands: totalUnits > 0,
        outputFilename: target.outputFilename,
      };
    }
    // 编译阶段完成耗时（对齐 Code::Blocks 阶段化日志）
    this.output.info(`[Code::Blocks] ${logT('Compiled {0} files ({1}s)', totalUnits, compileSec)}`);

    // 2. 链接（CommandsOnly/static lib 不链接；CommandsOnly 已在上面 return 或按开关跳过链接）
    let linkSuccess = true;
    let linkExecuted = false;
    let archiveExecuted = false;
    if (target.targetType !== TargetType.StaticLib && target.targetType !== TargetType.CommandsOnly) {
      // 对齐 GetTargetLinkCommands：无可链接对象文件 → 跳过链接阶段（即使输出缺失也不链接）
      if (linkFiles.length === 0 && resFiles.length === 0) {
        this.output.info(logT('[Code::Blocks] Linking stage skipped (build target has no object files to link)'));
      } else {
        // 链接对象 = 所有参与链接的标准源文件对象（不论本次是否重编译）
        // （custom.ld → custom.o 是链接脚本、custom.xm → customxm.o 是资源，均不参与链接）
        // 逐对象加引号（对齐 pfDetails::Update:579-583 QuoteStringIfNeeded + GetTargetLinkCommands objectSeparator 拼接）
        const isOw = (target.compilerId || '').toLowerCase() === 'ow';
        const linkObjects = linkFiles.map((f) => quoteIfNeeded(this.linkObjectRelative(target, f)));
        const resObjects = resFiles.map((f) => quoteIfNeeded(this.objectPathRelative(target, f)));
        // 扁平对象列表（对齐 GetTargetLinkCommands 的 FlatLinkFiles：恒为扁平命名，与 useFlatObjects 无关）
        const linkObjectsFlat = linkFiles.map((f) => quoteIfNeeded(this.linkObjectRelativeFlat(target, f)));
        // OpenWatcom 特例（对齐 GetTargetLinkCommands:752-753/785-788）：链接对象前加 "file "、资源对象改 "option resource="、空格拼接
        const linkObjectStr = isOw
          ? (linkObjects.length ? 'file ' : '') + linkObjects.join(' ')
          : linkObjects.join(this.compiler.switches.objectSeparator);
        const resObjectStr = isOw
          ? resObjects.map((o) => 'option resource=' + o).join(' ')
          : resObjects.join(this.compiler.switches.objectSeparator);
        const linkObjectsAbs = linkFiles.map((f) => this.linkObjectAbs(target, f));
        // 资源对象同样参与增量判断（对齐 GetTargetLinkCommands 的时间戳检查遍历所有对象）
        const allObjectsAbs = [...linkObjectsAbs, ...resFiles.map((f) => this.objectPathFor(target, f))];

        // 增量：输出已存在且比所有链接对象新 → 跳过链接（对应 GetTargetLinkCommands 时间戳检查）；
        // 外部依赖检查（对齐 AreExternalDepsOutdated：库/外部依赖/附加输出更新 → 强制重链接）
        const outputAbs = this.resolveOutputFile(target);
        let forceLink = options.rebuild || !this.linkObjectsUpToDate(outputAbs, allObjectsAbs);
        const missing: string[] = [];
        if (this.areExternalDepsOutdated(target, outputAbs, missing)) forceLink = true;
        if (missing.length) {
          this.output.warn(`WARNING: Target '${this.project.title}/${target.title}': Unable to resolve ${missing.length} external dependency/ies:`);
          for (const m of missing) this.output.debug(`        ${m}`);
        }
        // 链接输入（.ld/.lds/.def 等非编译文件）比输出新 → 强制重链接（保护性增强；仿 CB AreExternalDepsOutdated 的 DebugLog 文案）
        const newerLinkInput = this.linkInputsOutdated(target, outputAbs);
        if (newerLinkInput) {
          forceLink = true;
          const rel = path.relative(this.project.basePath, newerLinkInput).replace(/\\/g, '/');
          this.output.info(`[Code::Blocks] ${logT('Re-linking because \'{0}\' is newer', rel)}`);
        }
        // CB 条目计数强制（对齐 GetTargetCompileCommands:585）：过期但无可执行命令的编译文件在 CB 中
        // 产生日志条目 → 每次构建都强制链接（对象永不产生，如 custom.ld 自定义空命令）
        if (staleNoopFiles.length) {
          forceLink = true;
          const names = staleNoopFiles.slice(0, 3).join(logT(', ')) + (staleNoopFiles.length > 3 ? '…' : '');
          this.output.info(`[Code::Blocks] ${logT('Target "{0}" has {1} stale compile file(s) without an executable command ({2}); forcing link (CB entry-count parity)', target.title, staleNoopFiles.length, names)}`);
        }
        // CB 条目计数补全（同 :585）：编译阶段产生过任何条目即强制——真实自定义命令本身也是条目，
        // 其对象永不产生（如 custom.ld 自定义命令），对象时间戳链路无法触发重链；普通工程零影响（对象已更新→本就强制）。
        if (totalUnits > 0) forceLink = true;
        // CB else 分支条目：源缺失的编译文件 → WARNING 条目计入强制（WARNING 已由 isUpToDate 输出）
        if (missingSourceFiles.length) forceLink = true;
        if (forceLink) {
          // 创建输出目录（如 Output\bin），否则链接器无法写 app.elf；失败则中止本目标（对齐 GetTargetLinkCommands 的目录错误提示，用日志替代阻塞弹窗）
          if (!this.ensureDir(path.dirname(outputAbs))) {
            this.output.error(logT('[Code::Blocks] Cannot create output directory, target "{0}" aborted', target.title));
            return {
              success: false,
              compiledCount: totalUnits,
              skippedCount,
              failedCount: 0,
              linkSuccess: false,
              linkSkipped: false,
              hadCommands: true,
              outputFilename: target.outputFilename,
            };
          }

          const linkCommand = generator.generate(this.linkCommandType(target), {
            target,
            pf: null,
            file: '',
            object: linkObjectStr,
            flatObject: linkObjectsFlat.join(isOw ? ' ' : this.compiler.switches.objectSeparator),
            deps: resObjectStr,
            hasCppFilesToLink: linkFiles.some((f) => f.compilerVar === 'CPP'),
          });
          if (linkCommand) {
            this.output.info(linkCommand);
            // 对齐 GetTargetLinkCommands:917 的 Linking <kind>: <output>（kind 映射 853-879）
            this.output.info(`[Code::Blocks] Linking ${this.linkKind(target)}: ${this.expandedOutputFilename(target)}`);
            const linkStartMs = Date.now();
            linkExecuted = true;
            // 链接响应文件基础名对齐 CheckForToLongCommandLine：对象输出目录（空→.objs）+ <title>_link.respFile
            const respBase = linkRespBase(this.project.basePath, target.objectOutput, target.title);
            const linkOk = await this.runCommand(linkCommand, this.project.basePath, options, respBase);
            const linkSec = ((Date.now() - linkStartMs) / 1000).toFixed(1);
            // M0 探针：链接墙钟
            this.profAdd(logT('{0}linking', this.profPrefix), Date.now() - linkStartMs);
            if (!linkOk) {
              // 取消优先判定（被强杀的链接器返回失败，但语义是取消）
              if (options.cancel?.isCancelled()) {
                return this.cancelledStats(target, totalUnits, skippedCount);
              }
              this.output.error(`[Code::Blocks] ${logT('Target "{0}" failed to link', target.title)}`);
              return {
                success: false,
                compiledCount: totalUnits,
                skippedCount,
                failedCount: 0,
                linkSuccess: false,
                linkSkipped: false,
                hadCommands: true,
                outputFilename: target.outputFilename,
              };
            }
            // CB 对齐：链接成功后打印产物体积行（`Output file is <输出文件> with size <大小>`）
            this.reportOutputFile(this.expandedOutputFilename(target), outputAbs);
            if (!buildLogPrefs().plain) {
              this.output.info(`✔️ [Linked] ${path.relative(this.project.basePath, outputAbs)} (${linkSec}s)`);
            }
          } else {
            // 对齐 GetTargetLinkCommands：无链接器程序时提示跳过
            this.output.debug(`[Code::Blocks] Skipping linking (no linker program set): ${outputAbs}`);
          }
        } else {
          this.output.info(`[Code::Blocks] ${logT('Target "{0}" is up to date, linking skipped', target.title)}`);
        }
      }
    } else if (target.targetType === TargetType.StaticLib) {
      // 对齐 GetTargetLinkCommands：无可链接对象文件 → 跳过打包阶段
      if (linkFiles.length === 0 && resFiles.length === 0) {
        this.output.info(logT('[Code::Blocks] Linking stage skipped (build target has no object files to link)'));
      } else {
        // 静态库用 ar 打包（对齐 Code::Blocks LinkStatic 模板，含 $lib_linker 引号与多行命令拆分）
        // 逐对象加引号（同链接阶段，对齐 pfDetails::Update 的 QuoteStringIfNeeded）；
        // $±link_objects prependHack（对齐 GetTargetLinkCommands:724-742）：bcc/dmc 等模板要求对象前加 -/+；
        // OpenWatcom 特例：空格拼接（对齐 GetTargetLinkCommands:795-804）
        const isOw = (target.compilerId || '').toLowerCase() === 'ow';
        const hack = generator.linkObjectsPrependHack();
        const objects = linkFiles.map((f) => hack + quoteIfNeeded(this.linkObjectRelative(target, f)));
        const objectsFlat = linkFiles.map((f) => hack + quoteIfNeeded(this.linkObjectRelativeFlat(target, f)));
        const objectSep = isOw ? ' ' : this.compiler.switches.objectSeparator;
        const staticOut = computeStaticOutput(
          this.expandedOutputFilename(target),
          this.compiler.switches,
          target.prefixAuto,
          target.extensionAuto,
        );
        const staticOutAbs = path.join(this.project.basePath, staticOut);
        const linkObjectsAbs = linkFiles.map((f) => this.linkObjectAbs(target, f));
        // 增量：静态库已存在且比所有对象新 → 跳过打包；外部依赖更新 → 强制重新打包
        let forceArchive = options.rebuild || !this.linkObjectsUpToDate(staticOutAbs, linkObjectsAbs);
        const missing: string[] = [];
        if (this.areExternalDepsOutdated(target, staticOutAbs, missing)) forceArchive = true;
        // 链接输入（.ld 等）比静态库输出新 → 强制重新打包（保护性增强）
        const newerArchiveInput = this.linkInputsOutdated(target, staticOutAbs);
        if (newerArchiveInput) {
          forceArchive = true;
          const rel = path.relative(this.project.basePath, newerArchiveInput).replace(/\\/g, '/');
          this.output.info(`[Code::Blocks] ${logT('Re-archiving because \'{0}\' is newer', rel)}`);
        }
        // CB 条目计数强制（对齐 GetTargetCompileCommands:585）：过期但无可执行命令的编译文件 → 每次构建都强制重新打包
        if (staleNoopFiles.length) {
          forceArchive = true;
          const names = staleNoopFiles.slice(0, 3).join(logT(', ')) + (staleNoopFiles.length > 3 ? '…' : '');
          this.output.info(`[Code::Blocks] ${logT('Target "{0}" has {1} stale compile file(s) without an executable command ({2}); forcing archive (CB entry-count parity)', target.title, staleNoopFiles.length, names)}`);
        }
        // CB 条目计数补全（同 :585）：真实自定义命令本身也是条目 → 编译过任何单元即强制重新打包（对象永不产生时同样成立）
        if (totalUnits > 0) forceArchive = true;
        // CB else 分支条目：源缺失的编译文件 → WARNING 条目计入强制（WARNING 已由 isUpToDate 输出）
        if (missingSourceFiles.length) forceArchive = true;
        if (missing.length) {
          this.output.warn(`WARNING: Target '${this.project.title}/${target.title}': Unable to resolve ${missing.length} external dependency/ies:`);
          for (const m of missing) this.output.debug(`        ${m}`);
        }
        if (forceArchive) {
          // 创建静态库输出目录（如 bin\Debug），否则 ar 无法写 libdep_lib.a；失败则中止本目标
          if (!this.ensureDir(path.dirname(staticOutAbs))) {
            this.output.error(logT('[Code::Blocks] Cannot create output directory, target "{0}" aborted', target.title));
            return {
              success: false,
              compiledCount: totalUnits,
              skippedCount,
              failedCount: 0,
              linkSuccess: false,
              linkSkipped: true,
              hadCommands: true,
              outputFilename: target.outputFilename,
            };
          }
          const arCmd = generator.generate(CommandType.LinkStaticCmd, {
            target,
            pf: null,
            file: '',
            object: objects.join(objectSep),
            flatObject: objectsFlat.join(objectSep),
            deps: '',
            hasCppFilesToLink: false,
          });
          if (arCmd) {
            this.output.info(arCmd);
            // 对齐 GetTargetLinkCommands:917（静态库同走 Linking 行，kind = static library）
            this.output.info(`[Code::Blocks] Linking ${this.linkKind(target)}: ${this.expandedOutputFilename(target)}`);
            const arStartMs = Date.now();
            archiveExecuted = true;
            const respBase = linkRespBase(this.project.basePath, target.objectOutput, target.title);
            const ok = await this.runCommand(arCmd, this.project.basePath, options, respBase);
            const arSec = ((Date.now() - arStartMs) / 1000).toFixed(1);
            // M0 探针：打包墙钟（ar）
            this.profAdd(logT('{0}archiving (ar)', this.profPrefix), Date.now() - arStartMs);
            if (!ok) {
              // 取消优先判定（被强杀的 ar 返回失败，但语义是取消）
              if (options.cancel?.isCancelled()) {
                return this.cancelledStats(target, totalUnits, skippedCount);
              }
              return {
                success: false,
                compiledCount: totalUnits,
                skippedCount,
                failedCount: 0,
                linkSuccess: false,
                linkSkipped: true,
                hadCommands: true,
                outputFilename: target.outputFilename,
              };
            }
            // CB 对齐：静态库打包成功后同样打印体积行
            this.reportOutputFile(staticOut, staticOutAbs);
            if (!buildLogPrefs().plain) {
              this.output.info(`✔️ [Archived] ${staticOut} (${arSec}s)`);
            }
          } else {
            // 对齐 GetTargetLinkCommands：无打包程序时提示跳过
            this.output.debug(`[Code::Blocks] Skipping linking (no linker program set): ${staticOutAbs}`);
          }
        } else {
          this.output.info(`[Code::Blocks] ${logT('Target "{0}" is up to date, archiving skipped', target.title)}`);
        }
      }
    }

    // 3. 目标级 post-build 脚本（对齐 CodeBlocks 状态机 bsTargetPostBuild；项目级在 build() 层执行）
    if (!(await this.runPostBuild(target, macroVars, expandScriptMacros, true, options))) {
      if (options.cancel?.isCancelled()) {
        return this.cancelledStats(target, totalUnits, skippedCount);
      }
      return {
        success: false,
        compiledCount: totalUnits,
        skippedCount,
        failedCount: 0,
        linkSuccess,
        linkSkipped: target.targetType === TargetType.StaticLib,
        hadCommands: totalUnits > 0 || linkExecuted || archiveExecuted,
        outputFilename: target.outputFilename,
      };
    }

    return {
      success: true,
      compiledCount: totalUnits,
      skippedCount,
      failedCount: 0,
      linkSuccess,
      linkSkipped: target.targetType === TargetType.StaticLib,
      hadCommands: totalUnits > 0 || linkExecuted || archiveExecuted,
      outputFilename: target.outputFilename,
    };
  }

  /**
   * 执行目标级 post-build 步骤 —— 对齐 CodeBlocks 状态机 bsTargetPostBuild：
   * 条件：hasCommands（有编译/链接动作）或 alwaysRunPostBuildSteps 标志为真时才执行。
   * 项目级 post-build 在 build() 层执行（bsProjectPostBuild，每次构建一次）。
   */
  private async runPostBuild(
    target: BuildTarget,
    macroVars: Record<string, string>,
    expandScriptMacros: (cmd: string) => string,
    hasCommands: boolean,
    options: BuildOptions,
  ): Promise<boolean> {
    const targetPost = [...target.commandsAfterBuild].map(expandScriptMacros);
    const extraPath = this.compilerBinPath();

    if (targetPost.length && (hasCommands || target.alwaysRunPostBuildSteps)) {
      this.output.info(logT('[Code::Blocks] Running target post-build script ({0})...', target.title));
      this.lastCommands.push(...targetPost);
      const ok = await this.profTimeAsync(logT('{0}target post-build', this.profPrefix), () => runScriptCommands(targetPost, this.project.basePath, macroVars, (l) => this.output.info(l), extraPath, options.cancel, this.scriptOutputHandler(options, this.project.basePath)));
      if (!ok) {
        if (options.cancel?.isCancelled()) return false;
        this.output.error(logT('[Code::Blocks] Target "{0}" post-build script failed', target.title));
        return false;
      }
    }
    return true;
  }

  private linkCommandType(target: BuildTarget): CommandType {
    switch (target.targetType) {
      case TargetType.ConsoleOnly: return CommandType.LinkConsoleExeCmd;
      case TargetType.DynamicLib: return CommandType.LinkDynamicCmd;
      case TargetType.Native: return CommandType.LinkNativeCmd;
      case TargetType.StaticLib: return CommandType.LinkStaticCmd;
      default: return CommandType.LinkExeCmd;
    }
  }

  /** 链接阶段 kind_of_output 文案（对齐 GetTargetLinkCommands:853-879） */
  private linkKind(target: BuildTarget): string {
    switch (target.targetType) {
      case TargetType.ConsoleOnly: return 'console executable';
      case TargetType.DynamicLib: return 'dynamic library';
      case TargetType.StaticLib: return 'static library';
      case TargetType.Native: return 'native';
      default: return 'executable';
    }
  }

  /**
   * 对齐 Code::Blocks 的链接成功体积行（`compilergcc.cpp`）：
   * `Output file is <输出文件> with size <大小>`。
   * plain / enhanced 两种日志模式都输出（plain 是 CB 原文基线，本就缺这一行）；
   * 产物缺失或不可读时只留 debug 提示，不臆造体积。
   * @param displayPath 展示路径（对齐 CB：配置里的相对输出路径）
   * @param absPath 输出文件绝对路径
   */
  private reportOutputFile(displayPath: string, absPath: string): void {
    const size = outputFileSizeText(absPath);
    if (!size) {
      this.output.debug(`[Code::Blocks] ${logT('Cannot read the output file size: {0}', absPath)}`);
      return;
    }
    this.output.info(logT('Output file is {0} with size {1}', displayPath, size));
  }

  /** 编译器 bin 目录（用于把交叉编译器工具加入脚本执行的 PATH） */
  private compilerBinPath(): string {
    // 优先从完整程序路径推导（如 .../toolchain/bin/riscv32-elf-gcc.exe → .../toolchain/bin）
    const c = this.compiler.programs.C;
    if (c && (c.includes('/') || c.includes('\\'))) {
      return path.dirname(c);
    }
    // 回退：masterPath + bin
    if (this.compiler.masterPath) {
      return path.join(this.compiler.masterPath, 'bin');
    }
    return '';
  }

  /** 展开自定义编译命令（custom.ld/custom.xm 等 <Option buildCommand>） */
  private expandCustomCommand(
    cmd: string,
    generator: CommandGenerator,
    target: BuildTarget,
    file: ProjectFile,
    object: string,
  ): string {
    return generator.generateFromTemplate(cmd, {
      target,
      pf: file,
      // 对齐 GetCompileFileCommand 的源文件路径选择：UseFullSourcePaths 时绝对路径，否则相对路径
      file: this.compiler.switches.useFullSourcePaths ? file.absolutePath : file.relativeFilename,
      object,
      // flatObject 恒为扁平命名（对齐 pfd.object_file_flat）
      flatObject: this.objectPathRelativeFlat(target, file),
      deps: this.depsPathFor(target, file),
      hasCppFilesToLink: false,
      // R4：自定义 buildCommand 不注入编译缓存前缀（命令内容由用户在工程内定义，保持逐字展开）
      noCompilerCache: true,
    });
  }

  /**
   * 增量编译判断 —— 对应 CodeBlocks DirectCommands::IsObjectOutdated：
   * 源文件 mtime 与 #include 依赖头文件 mtime 均不晚于对象文件，才认为无需重编译。
   */
  private isUpToDate(
    sourceFile: string,
    objectFile: string,
    includeDirs: string[],
    depsCache: Map<string, number>,
  ): boolean {
    let srcStat: fs.Stats;
    let objStat: fs.Stats;
    try {
      srcStat = fs.statSync(sourceFile);
    } catch {
      // 对齐 IsObjectOutdated：源文件不存在 → 不编译并输出 WARNING；存在但时间戳读取失败 → 回退编译
      if (!fs.existsSync(sourceFile)) {
        this.output.warn(`WARNING: Can't read file's timestamp: ${sourceFile}`);
        return true;
      }
      return false;
    }
    try {
      objStat = fs.statSync(objectFile);
    } catch {
      // 对象文件不存在 → 需要编译
      return false;
    }
    if (objStat.mtimeMs < srcStat.mtimeMs) return false; // 源文件比对象新 → 需编译
    // skip_include_deps：跳过 include 依赖扫描（对齐 CodeBlocks /skip_include_deps 设置）
    if (this.buildSettings().skipIncludeDeps) {
      return true;
    }
    // 扫描 #include 依赖，头文件更新也触发重编译（对应 depsScanForHeaders + depsGetNewest）
    const newestDep = this.depsNewestMtime(sourceFile, includeDirs, depsCache);
    return newestDep <= objStat.mtimeMs;
  }

  /**
   * 预期输出文件路径（Makefile 导出用；B4）：
   * 与 resolveOutputFile 不同，不做存在性回退，而是按平台规则预判真实产物——
   * Windows 下 exe 类目标即使扩展名写了 app（MinGW 链接器实际产出 app.exe）也返回 app.exe，
   * 否则 make 目标（无扩展名）永不满足、每次全量重链接。
   */
  private expectedOutputFile(target: BuildTarget): string {
    if (target.targetType === TargetType.StaticLib) {
      return this.resolveOutputFile(target);
    }
    const out = this.expandedOutputFilename(target);
    const exeType = isExecutableTargetType(target.targetType);
    if (process.platform === 'win32' && exeType && !out.toLowerCase().endsWith('.exe')) {
      return executableCandidates(this.project.basePath, out, process.platform, exeType)[1];
    }
    return executableCandidates(this.project.basePath, out, process.platform, exeType)[0];
  }

  /**
   * 解析目标实际输出文件路径。
   * Windows 下 MinGW 链接器会为无扩展名的 `-o` 输出自动追加 `.exe`
   * （如 .cbp 的 output="bin/Debug/hello"，实际产出 bin/Debug/hello.exe），
   * 因此时间戳判断需先解析出真实存在的文件。
   */
  private resolveOutputFile(target: BuildTarget): string {
    // 输出文件名宏展开（对齐 GetTargetLinkCommands/GetTargetCleanCommands 的 ReplaceMacros）
    const output = this.expandedOutputFilename(target);
    // 静态库实际输出带 lib 前缀 + .a（computeStaticOutput），而非原始 outputFilename
    if (target.targetType === TargetType.StaticLib) {
      return path.join(
        this.project.basePath,
        computeStaticOutput(output, this.compiler.switches, target.prefixAuto, target.extensionAuto),
      );
    }
    return resolveExecutablePath(
      this.project.basePath, output, process.platform, isExecutableTargetType(target.targetType),
    );
  }

  /**
   * 链接增量判断 —— 对应 CodeBlocks DirectCommands::GetTargetLinkCommands 的时间戳检查：
   * 输出文件存在且 mtime 不早于所有链接对象，才认为无需重新链接。
   */
  private linkObjectsUpToDate(outputAbs: string, objectPaths: string[]): boolean {
    try {
      const outStat = fs.statSync(outputAbs);
      for (const o of objectPaths) {
        const objStat = fs.statSync(o);
        if (objStat.mtimeMs > outStat.mtimeMs) return false; // 对象比输出新 → 需链接
      }
      return true;
    } catch {
      // 输出或任一对象不存在 → 需要链接
      return false;
    }
  }

  /** 输出文件名宏展开（对齐 ReplaceMacros(target->GetOutputFilename(), target)）
   *  D-13：Windows 可执行类目标 + `extension_auto` 且输出无扩展名时补 `.exe` —— 让 TCC 等
   *  「`-o` 不补扩展名」的工具链也产出可启动文件（否则 Run/Debug 会失败）。 */
  private expandedOutputFilename(target: BuildTarget): string {
    const expanded = replaceCbMacros(target.outputFilename, {
      vars: this.targetMacroVars(target),
      customVars: this.project.customVariables ?? {},
    });
    return withPlatformExtension(expanded, process.platform, isExecutableTargetType(target.targetType), target.extensionAuto !== false);
  }

  /** 文件 mtime（毫秒，失败返回 0，对齐 depsTimeStamp 语义） */
  private fileMtime(p: string): number {
    if (!p) return 0;
    try {
      return fs.statSync(p).mtimeMs;
    } catch {
      return 0;
    }
  }

  /**
   * 外部依赖过期检查 —— 对齐 AreExternalDepsOutdated（directcommands.cpp:1007）：
   * 1. 输出存在时：链接库（目标+项目+编译器全局）在库目录中找到的 .a/.lib 比输出新 → 强制重链接；
   * 2. external_deps 比 additional_output 或输出新 → 强制重链接；缺失依赖计入 filesMissing（WARNING）。
   */
  private areExternalDepsOutdated(target: BuildTarget, buildOutput: string, filesMissing: string[]): boolean {
    // CB 构建时 CWD 已切到项目目录；扩展在宿主进程做时间戳检查，相对路径须以项目根为基准
    const absFromProject = (p: string): string => (path.isAbsolute(p) ? p : path.join(this.project.basePath, p));
    let timeOutput = 0;
    if (buildOutput) {
      timeOutput = this.fileMtime(buildOutput);
      if (timeOutput > 0) {
        // 库列表：目标 + 项目 + 编译器全局（对齐 AppendArray 顺序）
        const libs = [...target.linkLibs, ...this.project.linkLibs, ...(this.compiler.linkLibs ?? [])];
        const libDirs = [...target.libDirs, ...this.project.libDirs, ...(this.compiler.libDirs ?? [])];
        const macros = this.targetMacroVars(target);
        for (let lib of libs) {
          if (!lib) continue;
          // 用户直接指向带路径的库：不经过库目录直接检查（ReplaceMacros + UnixFilename）
          if (lib.includes('/') || lib.includes('\\')) {
            lib = replaceCbMacros(lib, { vars: macros, customVars: this.project.customVariables ?? {} }).replace(/\\/g, '/');
            if (this.fileMtime(absFromProject(lib)) > timeOutput) return true;
            continue;
          }
          if (!lib.startsWith(this.compiler.switches.libPrefix)) lib = this.compiler.switches.libPrefix + lib;
          if (!lib.endsWith('.' + this.compiler.switches.libExtension)) lib += '.' + this.compiler.switches.libExtension;
          for (const dir of libDirs) {
            const cand = replaceCbMacros(path.join(absFromProject(dir), lib), {
              vars: macros,
              customVars: this.project.customVariables ?? {},
            }).replace(/\\/g, '/');
            if (this.fileMtime(cand) > timeOutput) return true;
          }
        }
      }
    }

    // 外部依赖 / 附加输出（cbp 中为分号分隔列表）
    const macros = this.targetMacroVars(target);
    for (const dep of target.externalDeps) {
      if (!dep) continue;
      const depExp = absFromProject(replaceCbMacros(dep, { vars: macros, customVars: this.project.customVariables ?? {} }));
      const timeExtDep = this.fileMtime(depExp);
      // 依赖缺失：不需重链接，但记录 WARNING
      if (timeExtDep <= 0) {
        filesMissing.push(depExp);
        continue;
      }
      // 检查附加输出文件
      for (const add of target.additionalOutput) {
        if (!add) continue;
        const addExp = absFromProject(replaceCbMacros(add, { vars: macros, customVars: this.project.customVariables ?? {} }));
        const timeAdd = this.fileMtime(addExp);
        if (timeAdd <= 0) {
          filesMissing.push(addExp);
          continue;
        }
        if (timeExtDep > timeAdd) return true;
      }
      // 无输出（commands-only）时继续检查其它依赖
      if (!buildOutput) continue;
      // 输出不存在 → 重链接
      if (timeOutput <= 0) return true;
      // 外部依赖比输出新 → 重链接
      if (timeExtDep > timeOutput) return true;
    }
    return false;
  }

  /** 链接输入扩展名列表（设置 codeblocks.build.linkInputExtensions，默认 xm；显式空数组 [] = 关闭增强） */
  private linkInputExtensions(): string[] {
    const defaults = ['xm'];
    const raw = vscode.workspace.getConfiguration('codeblocks').get<unknown>('build.linkInputExtensions', defaults);
    // 误配容错（避免静默失效）：字符串（'ld, lds' / '.ld' / '*.ld'）按分隔符拆分；
    // 其它非数组值（true/数字/对象/空串）回退默认列表；仅显式空数组 [] 表示关闭（文档约定）。
    let list: unknown[];
    if (Array.isArray(raw)) list = raw;
    else if (typeof raw === 'string' && raw.trim() !== '') list = raw.split(/[;,\s]+/);
    else list = defaults;
    return [...new Set(
      list
        .map((e) => String(e).trim().toLowerCase().replace(/^\*\./, '').replace(/^\./, ''))
        .filter((e) => e.length > 0),
    )];
  }

  /**
   * 链接输入新鲜度检查（保护性增强，非 CodeBlocks 原生行为）：
   * 工程内非编译文件（custom.ld 链接脚本、custom.xm 资源、.icf/.def/.lds 等）不产生对象文件，
   * 改动后无法进入对象时间戳链路，此前仅 external_deps 能触发重链接。这里按扩展名白名单检查其 mtime：
   * 比输出新 → 返回该文件绝对路径（调用方强制重链接/重新打包），否则返回 null。
   * 输出不存在时不判定（既有逻辑必然重链接）。
   * compile=1 且带自定义编译命令（use=1）的文件不在此列：其链接强制由 CB 条目计数规则负责
   * （见 staleNoopFiles/编译单元，对齐 GetTargetCompileCommands:585——对象永不产生 → 每次构建都强制链接）；
   * compile=false 的文件即便带自定义命令仍按 mtime 触发（命令不执行、CB 亦无动作，属保护性增强）。
   */
  private linkInputsOutdated(target: BuildTarget, buildOutput: string): string | null {
    const exts = this.linkInputExtensions();
    if (!exts.length || !buildOutput) return null;
    const timeOutput = this.fileMtime(buildOutput);
    if (timeOutput <= 0) return null;
    let newest: string | null = null;
    let newestTime = 0;
    for (const file of target.files) {
      // 已参与编译/链接链路的文件由对象时间戳与 #include 扫描覆盖，这里只认非编译、非链接对象文件；
      // compile=1 且带自定义编译命令（use=1）的文件由 CB 条目计数规则强制（staleNoopFiles/编译单元），
      // 此处跳过避免双重计入；compile=false 的即便带自定义命令仍按 mtime 触发（命令不执行，保护性增强）
      const ft = fileTypeOf(file.relativeFilename);
      if (isCompilableFileType(ft) || isLinkableFileType(ft)) continue;
      if (file.customBuildCommands?.[target.compilerId]?.use && file.compile) continue;
      if (!exts.includes(fileExt(file.relativeFilename))) continue;
      const abs = path.isAbsolute(file.relativeFilename)
        ? file.relativeFilename
        : path.join(this.project.basePath, file.relativeFilename);
      const t = this.fileMtime(abs);
      if (t > timeOutput && t > newestTime) {
        newest = abs;
        newestTime = t;
      }
    }
    return newest;
  }

  /** 收集目标的 include 搜索目录（关系合并后的有序目录 + 反引号派生目录；对齐 DepsSearchStart 的 GetCompilerSearchDirs） */
  private getIncludeDirs(target: BuildTarget, generator?: CommandGenerator): string[] {
    if (generator) return generator.getCompilerSearchDirs(target.title);
    const dirs = [...this.project.includeDirs, ...target.includeDirs];
    // 对齐 CB GetIncludeDirs:808-811：cwd 类目录参与依赖扫描
    if (this.compiler.includePrjCwd) dirs.push(this.project.basePath);
    if (this.compiler.includeFileCwd) dirs.push('.');
    return dirs;
  }

  /** 递归扫描 #include "..." 依赖树，返回依赖头文件的最大 mtime（毫秒，不含文件自身） */
  private depsNewestMtime(
    fileAbs: string,
    includeDirs: string[],
    cache: Map<string, number>,
    inProgress?: Set<string>,
  ): number {
    // 盘符归一化（e:\ → E:\），让同一文件以不同大小写盘符访问时命中同一缓存条目
    const key = upperDrive(path.resolve(fileAbs));
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const inProg = inProgress ?? new Set<string>();
    if (inProg.has(key)) return 0; // 循环 include，中断递归
    inProg.add(key);

    let newest = 0;
    for (const resolved of this.scanIncludes(key, includeDirs)) {
      try {
        newest = Math.max(newest, fs.statSync(resolved).mtimeMs);
      } catch {
        continue;
      }
      newest = Math.max(newest, this.depsNewestMtime(resolved, includeDirs, cache, inProg));
    }
    inProg.delete(key);
    cache.set(key, newest);
    return newest;
  }

  /**
   * 扫描源文件的 #include 依赖列表。
   * 跨构建持久化缓存：源文件 mtime 与 include 搜索目录均未变时直接复用，避免每次构建重复读文件。
   */
  private scanIncludes(fileAbs: string, includeDirs: string[]): string[] {
    let srcStat: fs.Stats;
    try {
      srcStat = fs.statSync(fileAbs);
    } catch {
      return [];
    }
    const srcMtimeMs = srcStat.mtimeMs;
    const srcSize = srcStat.size;
    const norm = (d: string): string => (process.platform === 'win32' ? d.toLowerCase() : d);
    const dirsKey = includeDirs
      .map((d) => (path.isAbsolute(d) ? path.normalize(d) : path.join(this.project.basePath, d)))
      .map(norm)
      .join('|');
    const entry = depsIncludeCache.get(fileAbs);
    if (entry && entry.srcMtimeMs === srcMtimeMs && entry.srcSize === srcSize && entry.dirsKey === dirsKey) {
      return entry.includes;
    }
    const includes: string[] = [];
    try {
      const raw = fs.readFileSync(fileAbs, 'utf-8');
      // 剥离注释与字符串后再匹配（注释里的 #include 不计依赖；字符串内的 # 不是预处理指令）
      const content = this.stripCommentsAndStrings(raw);
      // 同时匹配双引号与尖括号 include
      const re = /^\s*#\s*include\s*(?:"([^"]+)"|<([^>]+)>)/gm;
      let m: RegExpExecArray | null;
      while ((m = re.exec(content)) !== null) {
        const quoted = m[1];
        const angled = m[2];
        const resolved = this.resolveInclude(quoted ?? angled, fileAbs, includeDirs, quoted === undefined, dirsKey);
        if (resolved) includes.push(resolved);
      }
    } catch {
      // 文件读取失败（如二进制/无权限），忽略其依赖
    }
    depsIncludeCache.set(fileAbs, { srcMtimeMs, srcSize, dirsKey, includes });
    return includes;
  }

  /** 解析 #include 头文件的实际路径：双引号先查源文件目录再查 include 目录；尖括号只查 include 目录 */
  private resolveInclude(
    inc: string,
    fromFile: string,
    includeDirs: string[],
    angleBracket: boolean,
    dirsKey: string,
  ): string | undefined {
    // 命中缓存：同一 SDK 里 50+ 源文件共享同一份头文件图，避免每 include 都做「目录数」次 existsSync
    const cacheKey = `${dirsKey}\u0000${angleBracket ? '<' : '"'}\u0000${path.dirname(fromFile)}\u0000${inc}`;
    const cached = includeResolveCache.get(cacheKey);
    if (cached !== undefined) return cached || undefined;
    let found: string | undefined;
    // 1. 双引号：相对当前源文件所在目录（C 编译器默认行为）
    if (!angleBracket) {
      const cand = path.resolve(path.dirname(fromFile), inc);
      if (fs.existsSync(cand)) found = cand;
    }
    // 2. 相对项目 include 目录（相对路径基于项目根目录解析）
    if (found === undefined) {
      for (const dir of includeDirs) {
        const base = path.isAbsolute(dir) ? dir : path.join(this.project.basePath, dir);
        const cand = path.resolve(base, inc);
        if (fs.existsSync(cand)) {
          found = cand;
          break;
        }
      }
    }
    includeResolveCache.set(cacheKey, found ?? '');
    return found;
  }

  /**
   * 剥离 C 源码中的注释与字符串/字符常量，供 #include 扫描使用：
   * 1. 块注释全局剥离（保留换行，跨行）；
   * 2. #include 行原样保留（引号内是头文件名，不能剥字符串）；
   * 3. 其余行先剥字符串/字符常量（避免字符串里的 # 或 // 被误认）再截行注释。
   */
  private stripCommentsAndStrings(src: string): string {
    // 1. 块注释 → 等宽空格（保留换行）
    const noBlock = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
    const lines = noBlock.split('\n');
    const out: string[] = [];
    for (const rawLine of lines) {
      if (/^\s*#\s*include\b/.test(rawLine)) {
        // #include 行：保留（引号内容即头文件名），仅截行注释
        out.push(rawLine.replace(/\/\/.*$/, ''));
        continue;
      }
      // 其它行：先剥字符串/字符常量，再截行注释
      out.push(this.stripStrings(rawLine).replace(/\/\/.*$/, ''));
    }
    return out.join('\n');
  }

  /** 剥离单行中的字符串/字符常量（替换为等宽空格，处理转义引号） */
  private stripStrings(line: string): string {
    let out = '';
    let i = 0;
    while (i < line.length) {
      const c = line[i];
      if (c === '"' || c === "'") {
        const q = c;
        out += ' ';
        i++;
        while (i < line.length && line[i] !== q) {
          if (line[i] === '\\') i++; // 跳过转义字符
          i++;
        }
        i++;
        continue;
      }
      out += c;
      i++;
    }
    return out;
  }

  /**
   * 删除目标的构建产物 —— 对齐 GetTargetCleanCommands（directcommands.cpp:955-1000）：
   * 逐个删除对象文件与输出文件（不删目录，避免误删 obj 目录里用户自放的文件）。
   * 供 rebuild（先 Clean 再 Build）与 Clean 命令复用。
   */
  cleanTarget(target: BuildTarget): void {
    // 无效编译器目标：跳过对象清理（对齐 GetTargetCleanCommands:966 的 compiler==null 分支与
    // PrintBanner:1788 的 CompilerValid 早退）；输出文件删除在 compiler 检查之外（对齐 981-988）
    const id = target.compilerId || this.project.compilerId;
    const resolved = this.resolveCompiler ? this.resolveCompiler(id) : this.compiler;
    // 对齐 GetTargetCleanCommands（directcommands.cpp:958-977）：仅编译器未注册（nullptr）跳过对象删除；
    // 编译器存在但 masterPath 无效仍删除对象（L18）
    const unresolved = !resolved;
    if (unresolved) {
      this.output.debug(logT('[Code::Blocks] Target "{0}" compiler not registered, skipping object cleanup', target.title));
    } else {
      // 每目标编译器（对齐 GetCompiler(target->GetCompilerID())，needDependencies 随目标编译器取）
      this.switchCompiler(target);
      // Clean Banner —— 对齐状态机 bsTargetClean 的 PrintBanner(baClean)
      this.printBanner('Clean', target);
    }
    let removed = 0;
    if (!unresolved) {
      // 对齐 GetProjectFilesSortedByWeight：目标文件列表权威（L6）
      const files = target.files;
      for (const file of files) {
        if (file.compile === false) continue;
        if (!file.buildTargets.includes(target.title) && file.buildTargets.length > 0) continue;
        const objAbs = this.objectPathFor(target, file);
        if (this.removeFileIfExists(objAbs)) {
          removed++;
          // 详细输出：逐文件删除列表（对齐 Code::Blocks Clean 逐条删除命令）
          if (this.verboseOutput()) {
            this.output.info(`[Clean] ${path.relative(this.project.basePath, objAbs)}`);
          }
        }
        // distclean：同时删除 deps 依赖文件（对齐 GetTargetCleanCommands 的 ret.Add(pfd.dep_file_absolute_native)；
        // Clean 与 Rebuild 均以 distclean=true 执行，compilergcc.cpp bsTargetClean → GetCleanCommands(bt, true)）
        const depAbs = this.depsPathFor(target, file);
        if (this.removeFileIfExists(depAbs)) {
          removed++;
          if (this.verboseOutput()) {
            this.output.info(`[Clean] ${path.relative(this.project.basePath, depAbs)}`);
          }
        }
        // 自动生成文件：同时删除本体（对齐 GetTargetCleanCommands：if (pf->AutoGeneratedBy()) ret.Add(pf->file.GetFullPath())）
        if (file.autoGeneratedBy) {
          if (this.removeFileIfExists(file.absolutePath)) {
            removed++;
            if (this.verboseOutput()) {
              this.output.info(`[Clean] ${path.relative(this.project.basePath, file.absolutePath)}`);
            }
          }
        }
      }
    }
    // 输出文件（含 Windows 无扩展名输出自动追加的 .exe 变体；CommandsOnly 无输出，对齐 GetTargetCleanCommands）
    if (target.targetType !== TargetType.CommandsOnly && target.outputFilename) {
      const out = this.resolveOutputFile(target);
      if (this.removeFileIfExists(out)) {
        removed++;
        if (this.verboseOutput()) {
          this.output.info(`[Clean] ${path.relative(this.project.basePath, out)}`);
        }
      }
      if (process.platform === 'win32' && !out.toLowerCase().endsWith('.exe')) {
        if (this.removeFileIfExists(out + '.exe')) {
          removed++;
          if (this.verboseOutput()) {
            this.output.info(`[Clean] ${path.relative(this.project.basePath, out + '.exe')}`);
          }
        }
      }
      // 动态库：同时删除 import 库（对齐 GetTargetCleanCommands ttDynamicLib → GetStaticLibFilename；
      // import 库默认基础名 = 输出去扩展名（GetDynamicLibImportFilename 的 $(TARGET_OUTPUT_DIR)$(TARGET_OUTPUT_BASENAME)），
      // 强制平台默认前缀/扩展且大小写不敏感，对齐 SetupOutputFilenames）
      if (target.targetType === TargetType.DynamicLib) {
        const out = this.expandedOutputFilename(target);
        const outP = path.parse(out);
        const impBase = target.impLib || path.join(outP.dir, outP.name);
        const imp = path.join(
          this.project.basePath,
          computeStaticOutput(impBase, this.compiler.switches, true, true, true),
        );
        if (this.removeFileIfExists(imp)) {
          removed++;
          if (this.verboseOutput()) {
            this.output.info(`[Clean] ${path.relative(this.project.basePath, imp)}`);
          }
        }
      }
    }
    // 响应文件清理（保护性增强，codeblocks.build.cleanResponseFiles，默认关；CB 从不清理）
    removed += this.cleanResponseFiles(target);
    this.output.info(logT('[Code::Blocks] Cleaned "{0} - {1}": removed {2} file(s)', this.project.title, target.title, removed));
  }

  /**
   * 删除对象输出目录下的响应文件（*.respFile）——保护性增强（设置 codeblocks.build.cleanResponseFiles，默认关；
   * Code::Blocks 从不清理响应文件，默认关保持对齐）。开启后 Clean/Rebuild 一并清理，避免旧响应文件永久遗留。
   * 返回删除数量。
   */
  private cleanResponseFiles(target: BuildTarget): number {
    if (vscode.workspace.getConfiguration('codeblocks').get<boolean>('build.cleanResponseFiles', false) !== true) {
      return 0;
    }
    const objDir = path.join(this.project.basePath, target.objectOutput || '.objs');
    const stale: string[] = [];
    const walk = (dir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return; // 目录不存在等：无可清理
      }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile() && /\.respFile$/i.test(e.name)) stale.push(p);
      }
    };
    walk(objDir);
    let count = 0;
    for (const p of stale) {
      if (this.removeFileIfExists(p)) {
        count++;
        if (this.verboseOutput()) {
          this.output.info(`[Clean] ${path.relative(this.project.basePath, p)}`);
        }
      }
    }
    return count;
  }

  /** 删除存在的文件，返回是否真的删除了 */
  private removeFileIfExists(p: string): boolean {
    try {
      if (!p || !fs.existsSync(p)) return false;
      fs.rmSync(p, { force: true });
      return true;
    } catch (e) {
      this.output.error(logT('[Code::Blocks] Delete failed: {0}: {1}', p, (e as Error).message));
      return false;
    }
  }

  /** 详细输出开关（codeblocks.build.verboseOutput，默认 false；编译器 XML logging=full 时强制，对齐 CB clogFull） */
  private verboseOutput(): boolean {
    return this.buildSettings().verboseOutput || this.compiler.switches.logging === 'full';
  }

  /** 工程作用域的设置读取（多根工作区按工程文件 URI 解析，文件夹级覆盖可生效） */
  private scopeConfig(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration('codeblocks', vscode.Uri.file(this.project.filename));
  }

  /** 本次构建的设置快照（首次读取时填充；build()/compileFile() 入口重置，避免逐文件 getConfiguration） */
  private buildSettings(): { skipIncludeDeps: boolean; verboseOutput: boolean; lowerCompilerPriority: boolean } {
    if (!this.cfgSnapshot) {
      const cfg = this.scopeConfig();
      this.cfgSnapshot = {
        skipIncludeDeps: cfg.get<boolean>('build.skipIncludeDeps', false) === true,
        verboseOutput: cfg.get<boolean>('build.verboseOutput', false) === true,
        lowerCompilerPriority: cfg.get<boolean>('build.lowerCompilerPriority', false) === true,
      };
    }
    return this.cfgSnapshot;
  }

  /** 对象文件的绝对路径（增量判断用） */
  private objectPathFor(target: BuildTarget, file: ProjectFile): string {
    return path.join(this.project.basePath, this.objectPathRelative(target, file));
  }

  /**
   * 相对项目根的对象路径（命令行用，对齐 pfDetails::Update + GetObjName 命名规则）：
   * - 普通源文件：objDir + <相对路径> + name.o（UseFlatObjects 时只有文件名）
   * - 资源文件 .rc：name.res（FileFilters::RESOURCEBIN_EXT）
   * - PCH 头文件：<原名>.<gch>（保留 .h），pch_mode=2 放源文件旁、否则放 obj 目录
   */
  private objectPathRelative(target: BuildTarget, file: ProjectFile): string {
    // 生成器文件的对象 = 第一个生成文件的对象（对齐 pfDetails::Update:468-472）
    if ((file.generatedFiles?.length ?? 0) > 0) {
      const first = this.project.files.find((f) => f.relativeFilename === file.generatedFiles[0]);
      if (first) return this.objectPathRelative(target, first);
    }
    const ft = fileTypeOf(file.relativeFilename);
    if (ft === FileType.Header && this.compiler.switches.supportsPCH) {
      return this.pchObjectRelative(target, file);
    }
    const objDir = target.objectOutput || '.objs';
    const rel = file.relativeToCommonTopLevelPath || file.relativeFilename;
    if (path.isAbsolute(rel)) {
      // 跨卷文件对象路径（对齐 projectfile.cpp:474-492：objOut += 卷名，去卷路径拼接）。
      // CB 的 wxFileName::GetVolume() 不含冒号（SplitVolume 取 posFirstColon 之前）→ CB 输出
      // obj\Debug\D\Source\foo.o；此处同样取卷字母（去冒号）→ 与 CB 一致（非差异）。
      // UNC（root 以 // 开头）：卷 = server/share 两个目录段（对齐 CB objOut += fileVol 的意图；
      // 保护性修正——CB 自身因 AfterFirst 双重拼接会重复 server/share 段，不继承该 bug）。
      const parsedAbs = path.parse(rel);
      const volLetter = (parsedAbs.root ?? '').replace(/[:\\/]/g, '');
      const extAbs = ft === FileType.Resource ? 'res' : this.compiler.switches.objectExtension;
      const nameAbs = this.project.extendedObjNames ? parsedAbs.base + '.' + extAbs : parsedAbs.name + '.' + extAbs;
      if (volLetter) {
        const withoutVol = parsedAbs.dir.slice(parsedAbs.root.length);
        const volSegs = parsedAbs.root.startsWith('//')
          ? parsedAbs.root.split('/').filter((s) => s.length > 0)
          : [volLetter];
        return path.join(objDir, ...volSegs, withoutVol, nameAbs);
      }
      // 无卷信息：回退源文件旁（原行为）
      return path.join(parsedAbs.dir, nameAbs);
    }
    const parsed = path.parse(rel);
    const ext = ft === FileType.Resource ? 'res' : this.compiler.switches.objectExtension;
    const flat = this.compiler.switches.useFlatObjects;
    // extended_obj_names：保留原扩展名再追加（foo.c → foo.c.o，projectfile.cpp SetObjName）
    const name = this.project.extendedObjNames
      ? path.basename(rel) + '.' + ext
      : parsed.name + '.' + ext;
    return path.join(objDir, flat ? '' : path.dirname(rel), name);
  }

  /** PCH 头文件对象路径（对齐 projectfile.cpp:229-243 GetObjName + 410-459 pfDetails::Update） */
  private pchObjectRelative(target: BuildTarget, file: ProjectFile): string {
    const gch = this.compiler.switches.PCHExtension || 'gch';
    if (this.project.pchMode === 2) {
      // pchSourceFile：源文件旁（项目相对原路径 + .gch），不进 obj 目录
      return toUnix(file.relativeFilename) + '.' + gch;
    }
    if (this.project.pchMode === 0) {
      // pchSourceDir：<源文件目录>/<原名>.<gch>/<target>_<扁平化名字>（projectfile.cpp:414-431）
      const src = toUnix(file.relativeFilename);
      const dir = path.dirname(src);
      const fullName = path.basename(src);
      const inner = (target.title + '_' + (file.relativeToCommonTopLevelPath || file.relativeFilename))
        .replace(/[/\\]/g, '_')
        .replace(/\./g, '_');
      return path.join(dir, fullName + '.' + gch, inner);
    }
    // pchObjectDir（默认）：对象输出目录 + <原名>.gch（如 include/all.h.gch）
    const objDir = target.objectOutput || '.objs';
    const rel = toUnix(file.relativeToCommonTopLevelPath || file.relativeFilename);
    return path.join(objDir, rel + '.' + gch);
  }

  /** 链接对象相对路径：项目内直接加入的 .o/.a 用原路径（对齐 pfDetails::Update ftObject/ftStaticLib） */
  private linkObjectRelative(target: BuildTarget, file: ProjectFile): string {
    const ft = fileTypeOf(file.relativeFilename);
    if (ft === FileType.Object || ft === FileType.StaticLib) return file.relativeFilename;
    return this.objectPathRelative(target, file);
  }

  /** 扁平对象路径 —— 对齐 pfd.object_file_flat（GetObjName useFlatObjects 强制扁平：对象目录 + 纯文件名，忽略源目录层级） */
  private objectPathRelativeFlat(target: BuildTarget, file: ProjectFile): string {
    // 生成器文件的对象 = 第一个生成文件的对象（与 objectPathRelative 同规则）
    if ((file.generatedFiles?.length ?? 0) > 0) {
      const first = this.project.files.find((f) => f.relativeFilename === file.generatedFiles[0]);
      if (first) return this.objectPathRelativeFlat(target, first);
    }
    const ft = fileTypeOf(file.relativeFilename);
    if (ft === FileType.Header && this.compiler.switches.supportsPCH) {
      return this.pchObjectRelative(target, file);
    }
    const objDir = target.objectOutput || '.objs';
    const ext = ft === FileType.Resource ? 'res' : this.compiler.switches.objectExtension;
    if (path.isAbsolute(file.relativeFilename)) {
      // 跨卷文件扁平对象（对齐 projectfile.cpp:474-492 + flat=GetFullName：objOut + 卷名 + 文件名；
      // UNC 卷拆 server/share 两段，同 objectPathRelative 的保护性修正）
      const parsedAbs = path.parse(file.relativeFilename);
      const volLetter = (parsedAbs.root ?? '').replace(/[:\\/]/g, '');
      const nameAbs = this.project.extendedObjNames ? parsedAbs.base + '.' + ext : parsedAbs.name + '.' + ext;
      if (volLetter) {
        const volSegs = parsedAbs.root.startsWith('//')
          ? parsedAbs.root.split('/').filter((s) => s.length > 0)
          : [volLetter];
        return path.join(objDir, ...volSegs, nameAbs);
      }
      return path.join(parsedAbs.dir, nameAbs);
    }
    const name = this.project.extendedObjNames
      ? path.basename(file.relativeFilename) + '.' + ext
      : path.parse(file.relativeFilename).name + '.' + ext;
    return path.join(objDir, name);
  }

  /** 链接对象扁平路径（.o/.a 原路径，其余扁平命名；对齐 GetTargetLinkCommands 的 FlatLinkFiles） */
  private linkObjectRelativeFlat(target: BuildTarget, file: ProjectFile): string {
    const ft = fileTypeOf(file.relativeFilename);
    if (ft === FileType.Object || ft === FileType.StaticLib) return file.relativeFilename;
    return this.objectPathRelativeFlat(target, file);
  }

  /** 链接对象绝对路径（增量判断用） */
  private linkObjectAbs(target: BuildTarget, file: ProjectFile): string {
    const ft = fileTypeOf(file.relativeFilename);
    if (ft === FileType.Object || ft === FileType.StaticLib) {
      return path.isAbsolute(file.relativeFilename)
        ? file.relativeFilename
        : path.join(this.project.basePath, file.relativeFilename);
    }
    return this.objectPathFor(target, file);
  }

  /** 对象扩展名：头文件（PCH）用 .gch，其余用 .o（对齐 projectfile.cpp:245 SetExt(PCHExtension)） */
  private objectExtensionFor(file: ProjectFile): string {
    return fileTypeOf(file.relativeFilename) === FileType.Header
      ? this.compiler.switches.PCHExtension
      : this.compiler.switches.objectExtension;
  }

  /** 为所有待编译单元递归创建对象目录（对应 CreateDirRecursively） */
  private ensureObjectDirs(units: CompileUnit[]): void {
    const dirs = new Set<string>();
    for (const u of units) {
      const objDir = path.dirname(this.objectPathFor(u.target, u.file));
      dirs.add(objDir);
    }
    for (const dir of dirs) {
      // 对象目录失败：warn 级（用户可见）+ 继续（对齐 GetCompileFileCommand 的 DebugLog 语义：让编译器报真实错误）。
      // 原为 debug 级 —— 普通输出通道丢弃 debug ⇒ 用户只看到编译器的英文报错，与「输出目录失败」路径体验不一致（D-17）
      this.ensureDir(dir, 'warn');
    }
  }

  /** 递归创建目录，返回是否成功（失败按级别记录：error = 构建中止点，warn/debug = 对齐 CB DebugLog 继续执行） */
  private ensureDir(dir: string, logLevel: 'debug' | 'warn' | 'error' = 'error'): boolean {
    if (!dir) return true;
    try {
      fs.mkdirSync(dir, { recursive: true });
      return true;
    } catch (e) {
      const msg = logT('[Code::Blocks] Cannot create directory {0}: {1}', dir, (e as Error).message);
      if (logLevel === 'error') this.output.error(msg);
      else if (logLevel === 'warn') this.output.warn(msg);
      else this.output.debug(msg);
      return false;
    }
  }

  private depsPathFor(target: BuildTarget, file: ProjectFile): string {
    // 对齐 pfDetails::Update：depsOut（默认 .deps，GetDepsOutput）+ <对象名>.depend
    const depsOut = target.depsOutput || '.deps';
    const rel = file.relativeToCommonTopLevelPath || file.relativeFilename;
    const name = path.parse(rel).name;
    if (path.isAbsolute(rel)) {
      // 跨卷：depsOut + 卷名 + 去卷目录（与对象路径规则一致，projectfile.cpp:474-492）
      const parsedAbs = path.parse(rel);
      const volLetter = (parsedAbs.root ?? '').replace(/[:\\/]/g, '');
      if (volLetter) {
        const withoutVol = parsedAbs.dir.slice(parsedAbs.root.length);
        return path.join(this.project.basePath, depsOut, volLetter, withoutVol, name + '.depend');
      }
    }
    // 与对象路径一致（含目录），避免不同目录同名文件（a/foo.c、b/foo.c）的 deps 互相覆盖
    return path.join(this.project.basePath, depsOut, path.dirname(rel), name + '.depend');
  }

  /**
   * 并行任务数：显式设置为准；0 = 自动（当前主机逻辑核数）；未配置 = 默认 8（见 resolveParallelJobs）。
   *
   * 默认值 2026-10-27 由「0 = 自动」改为 8：逻辑核数 × 2 的超额订阅让编译期 CPU 长期跑满
   * （8 线程机 16 并发、16 核机 32 并发），宿主卡顿/风扇狂转的反馈集中在此。
   * 仍保留 0 = 自动（min(当前主机逻辑核数, 32)）供需要按机器吞吐的场景显式开启。
   *
   * 作用域：按工程文件 URI 读取，多根工作区里工程所在文件夹的覆盖值也能生效
   *（此前不带 URI 只读工作区级值，文件夹级 `codeblocks.parallelJobs` 被静默忽略）。
   * （CB 对照：cbthreadpool.cpp:32-39 线程数 ≤0 → wxThread::GetCPUCount()；
   * 本项为保护性性能增强，显式设置值仍优先、可一键回退。）
   */
  private maxJobs(): number {
    const configured = this.scopeConfig().get<number>('parallelJobs', DEFAULT_PARALLEL_JOBS);
    const requested = resolveParallelJobs(configured);
    const actual = resolveJobBudget(configured);
    if (actual < requested && !this.budgetNoticeShown) {
      this.budgetNoticeShown = true;
      this.output.info(logT(
        '[Code::Blocks] Concurrency limited by the process budget: requested {0} → actual {1} (logical CPUs {2})',
        requested, actual, os.cpus().length,
      ));
    }
    return actual;
  }

  private async runInParallel(units: CompileUnit[], maxJobs: number, options: BuildOptions, totalCount: number): Promise<(boolean | undefined)[]> {
    const results: (boolean | undefined)[] = new Array(units.length).fill(undefined);
    // 失败即停（对齐 CB OnJobEnd：compilergcc.cpp:4005-4017）——首个失败后不再派发新单元，
    // 已在跑的任务自然结束；undefined = 未派发（不计入失败统计）
    const stop = { stopped: false };
    // 按 weight 分组执行：同 weight 并行，跨 weight 串行（对齐 GetCompileCommands 的 COMPILER_WAIT 屏障）
    let groupStart = 0;
    while (groupStart < units.length && !stop.stopped) {
      let groupEnd = groupStart + 1;
      const w = units[groupStart].file.weight;
      while (groupEnd < units.length && units[groupEnd].file.weight === w) groupEnd++;

      // 组内 PCH 头文件先于其它文件编译（COMPILER_WAIT 屏障语义）
      const group = units.slice(groupStart, groupEnd);
      const pchIdx = group.map((u, i) => (u.isPch ? i : -1)).filter((i) => i >= 0);
      const normalIdx = group.map((u, i) => (!u.isPch ? i : -1)).filter((i) => i >= 0);
      const profGroupT0 = this.prof ? Date.now() : 0;
      await this.runGroupSubset(group, pchIdx, groupStart, maxJobs, options, results, totalCount, stop);
      if (!stop.stopped) {
        await this.runGroupSubset(group, normalIdx, groupStart, maxJobs, options, results, totalCount, stop);
      }
      // M0 探针：权重组墙钟（评估组屏障/尾延迟占用）
      if (this.prof) {
        this.prof.add(logT('{0}weight group(w={1}) wall clock', this.profPrefix, w), Date.now() - profGroupT0);
        this.prof.count(logT('{0}weight group(w={1}) unit count', this.profPrefix, w), groupEnd - groupStart);
      }

      groupStart = groupEnd;
    }
    return results;
  }

  /** 编译一组单元（按 maxJobs 并行），结果写回全局 results（baseGlobalIdx + 组内下标；undefined=未派发） */
  private async runGroupSubset(
    group: CompileUnit[], localIdx: number[], baseGlobalIdx: number,
    maxJobs: number, options: BuildOptions, results: (boolean | undefined)[], totalCount: number,
    stop: { stopped: boolean },
  ): Promise<void> {
    if (!localIdx.length) return;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(maxJobs, localIdx.length) }, async () => {
      // 派发空档基准：上一单元结束时刻 → 下一单元开跑时刻（宿主卡顿在此处体现为秒级空转）
      let prevEndMs = 0;
      while (cursor < localIdx.length) {
        // 取消/失败短路检查点：不再启动新的编译单元（已启动的由 cancel() 强杀或自然完成）
        // 对齐 CB OnJobEnd：失败时 m_CommandQueue.Clear()，in-flight 任务自然结束
        if (stop.stopped || options.cancel?.isCancelled()) break;
        const pos = cursor++;
        const li = localIdx[pos];
        const u = group[li];
        const startMs = Date.now();
        if (prevEndMs) {
          const gap = startMs - prevEndMs;
          if (gap > this.dispatchWaitMaxMs) this.dispatchWaitMaxMs = gap;
          this.dispatchWaitMs += gap;
        }
        const ok = await this.runCommand(u.command, u.cwd, options, u.respBase, u.pchGchPath);
        const elapsedMs = Date.now() - startMs;
        prevEndMs = startMs + elapsedMs;
        // profile 模式：超过 3 s 的单元打印完整命令行（最多 3 条）——
        // 用于对比 Code::Blocks 同一文件的编译开关：若开关不同（-O2 / -g3 / 多余 -I），差距就在这里
        if (this.prof && elapsedMs >= 3000 && this.slowUnitReports < 3) {
          this.slowUnitReports += 1;
          this.output.warn(logT('[Code::Blocks] Slow compile unit ({0} ms): {1}', elapsedMs, u.command));
        }
        const elapsedSec = (elapsedMs / 1000).toFixed(1);
        // 详细输出：完整编译命令行（对齐 Code::Blocks clogFull 模式）
        if (this.verboseOutput()) {
          this.output.info(u.command);
        } else {
          this.output.debug(u.command);
        }
        // 单行完成式：无交错、含进度序号与耗时（序号用连字符避免 Output 面板误判为路径链接）
        const idx = baseGlobalIdx + li + 1;
        if (ok) {
          // logging=none 时抑制每文件完成行（对齐 CB clogNone 无 Compiling 行；错误行不受影响）
          if (!buildLogPrefs().plain && this.compiler.switches.logging !== 'none') {
            this.output.info(`✔️ [Compiled] ${idx}-${totalCount} ${u.file.relativeFilename} (${elapsedSec}s)`);
          }
        } else if (options.cancel?.isCancelled()) {
          // 取消导致的失败不是错误：不打印红色 Failed，不参与最慢 Top3 统计
          this.output.warn(`⚠️ [Interrupted] ${idx}-${totalCount} ${u.file.relativeFilename}`);
        } else {
          this.output.error(`✗ [Failed] ${idx}-${totalCount} ${u.file.relativeFilename} (${elapsedSec}s)`);
          stop.stopped = true; // 失败即停：不再派发新单元（对齐 CB 清队列）
        }
        if (ok) {
          this.compileTimings.push({ file: u.file.relativeFilename, ms: elapsedMs });
        }
        results[baseGlobalIdx + li] = ok;
      }
    });
    await Promise.all(workers);
  }

  private async runCommand(command: string, cwd: string, options: BuildOptions, respBase?: string, pchGchPath?: string): Promise<boolean> {
    // 多行命令（模板含 \n）逐条执行，对齐 Code::Blocks AddCommandsToArray
    const lines = command.split('\n').map((s) => s.trim()).filter(Boolean);
    if (lines.length <= 1) {
      return this.runSingleCommand(command, cwd, options, respBase, pchGchPath);
    }
    let ok = true;
    for (const line of lines) {
      // 取消检查点：多行命令逐行之间
      if (options.cancel?.isCancelled()) {
        ok = false;
        break;
      }
      if (!(await this.runSingleCommand(line, cwd, options, respBase, pchGchPath))) ok = false;
    }
    return ok;
  }

  private async runSingleCommand(command: string, cwd: string, options: BuildOptions, respBase?: string, pchGchPath?: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      // 取消检查点：spawn 前（已取消则不再派生新进程）
      if (options.cancel?.isCancelled()) {
        resolve(false);
        return;
      }
      // PCH 旧产物：真正派发前才删除（命令收集 / Makefile 导出不得有副作用）。
      // 与旧实现 `cmd /c if exist … del …` 的静默失败语义一致：删不掉也继续编译。
      if (pchGchPath) {
        try {
          fs.rmSync(pchGchPath, { force: true });
        } catch { /* 忽略：权限/占用时由编译器自己处理陈旧产物 */ }
      }
      const resp = applyResponseFile(command, respBase, cwd);
      if (resp.respFile) {
        this.output.debug(logT('[Code::Blocks] Command line too long, switching to a response file: {0}', resp.respFile));
      }
      command = resp.command;
      // 第六轮 F8：记录实际执行命令（响应文件改写后，对齐 CB 在队列生成期改写后记录 cmd->command）
      this.lastCommands.push(command);
      // M0 探针：首个 spawn 延迟（目标处理起点 → 第一个子进程实际派生；编译或链接，不含 pre/post 脚本）/ spawn 次数
      if (this.prof) {
        if (!this.profFirstSpawnSeen) {
          this.profFirstSpawnSeen = true;
          this.prof.add(logT('{0}first compile/link spawn latency', this.profPrefix), Date.now() - this.profTargetStartMs);
        }
        this.prof.count(logT('{0}spawn count', this.profPrefix));
      }
      // 去 shell：编译/链接命令直接 argv 派生（每单元少一个 cmd.exe）；含 shell 元字符时回退旧路径。
      // 仅 Windows 启用：POSIX 的 shell 会做波浪号/通配符/$VAR 展开与转义处理，直接派生会改变语义；
      // 而「多一层 shell」在 POSIX 上只是一个 fork/exec，不是本版要解决的进程爆炸来源。
      // 见 src/build/shellSplit.ts 的安全边界说明。
      const direct = process.platform === 'win32' ? splitCommandLine(command) : undefined;
      this.spawnCount += 1;
      this.liveSpawns += 1;
      if (this.liveSpawns > this.peakSpawns) this.peakSpawns = this.liveSpawns;
      if (this.prof) {
        if (direct) this.prof.count(logT('{0}spawn without shell', this.profPrefix));
        this.prof.max(logT('spawn peak (live child processes)'), this.liveSpawns);
      }
      let proc: ChildProcess;
      try {
        proc = direct
          ? spawn(direct.program, direct.args, {
              cwd: upperDrive(cwd),
              windowsHide: true,
              env: this.buildEnv,
            })
          : spawn(command, {
              cwd: upperDrive(cwd),
              shell: true,
              // 不弹控制台窗口（Windows 下每个编译单元都会派生 cmd.exe；隐藏可省去窗口创建/销毁开销）
              windowsHide: true,
              // PATH 前置编译器 bin 目录（对齐 CodeBlocks Init 的 PATH 重构），仅 win32 时已由 build() 计算
              env: this.buildEnv,
            });
      } catch (e) {
        this.liveSpawns -= 1;
        this.output.error(`[Code::Blocks] ${logT('Failed to execute')}: ${(e as Error).message}`);
        resolve(false);
        return;
      }
      let slotReleased = false;
      const releaseSlot = (): void => {
        if (slotReleased) return;
        slotReleased = true;
        this.liveSpawns -= 1;
      };

      // 累积原始字节，命令结束时统一解码（UTF-8 严格优先，回退 GBK），
      // 避免流式分块在「UTF-8 / GBK 多字节字符跨 chunk 边界」时误判编码。
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];

      const processLines = (lines: string[]) => {
        // 每行只解析一次：严重级别 / Diagnostic / 文件 URI / 结构化上报共用同一份解析结果
        // （此前最多 4 次 parseLine ⇒ 4 倍正则开销，是大量输出时扩展宿主 CPU 的主要来源之一）
        for (const line of lines) this.processOutputLine(line, cwd, options, (l, sev) => options.onLine?.(l, sev));
      };

      let retriedWithShell = false;
      /** 当前生效的子进程：回退重试后，旧进程迟到的 close/error 必须忽略（否则会提前 resolve/释放槽位） */
      let activeChild: ChildProcess | undefined;
      const wire = (child: ChildProcess): void => {
        activeChild = child;
        // 把编译器进程树降到 BELOW_NORMAL（默认关闭；见 demoteChild）
        this.demoteChild(child);
        // 注册进取消源：cancel() 时强杀整棵进程树（Windows taskkill /T /F，覆盖 cmd.exe→gcc→cc1/as）
        options.cancel?.register(child);
        child.stdout?.on('data', (data: Buffer) => stdoutChunks.push(data));
        child.stderr?.on('data', (data: Buffer) => stderrChunks.push(data));

        child.on('close', (code) => {
          if (child !== activeChild) return; // 已被回退重试取代：忽略迟到的 close
          options.cancel?.unregister(child);
          releaseSlot();
          // M0 探针：宿主输出解析耗时 + 输出字节量
          const profParseT0 = this.prof ? Date.now() : 0;
          // 按完整行逐行判定编码：同一命令输出可能 GBK/UTF-8 混排（路径 GBK + 源码摘录 UTF-8）
          if (stdoutChunks.length) processLines(decodeOutputLines(Buffer.concat(stdoutChunks)));
          if (stderrChunks.length) processLines(decodeOutputLines(Buffer.concat(stderrChunks)));
          if (this.prof) {
            let bytes = 0;
            for (const c of stdoutChunks) bytes += c.length;
            for (const c of stderrChunks) bytes += c.length;
            this.prof.count(logT('{0}output bytes', this.profPrefix), bytes);
            this.prof.add(logT('{0}host output parsing', this.profPrefix), Date.now() - profParseT0);
          }
          const success = code !== null && code >= 0 && code <= this.compiler.switches.statusSuccess;
          resolve(success);
        });
        child.on('error', (err) => {
          if (child !== activeChild) return; // 旧进程的错误已被回退重试接管
          // 裸程序名在 PATH 上只有 .cmd/.bat 时 libuv 不会补扩展（只补 .exe）⇒ 直接派生会 ENOENT。
          // 这类包装器（Scoop shim / 自定义 gcc.cmd）必须由 shell 解释：回退重试一次，行为与旧版一致。
          const code = (err as NodeJS.ErrnoException).code;
          if (direct && !retriedWithShell && (code === 'ENOENT' || code === 'EINVAL')) {
            retriedWithShell = true;
            options.cancel?.unregister(child);
            try {
              const retry = spawn(command, {
                cwd: upperDrive(cwd),
                shell: true,
                windowsHide: true,
                env: this.buildEnv,
              });
              wire(retry);
              return;
            } catch {
              // 回退也失败：走下面的统一失败处理
            }
          }
          options.cancel?.unregister(child);
          releaseSlot();
          this.output.error(`[Code::Blocks] ${logT('Failed to execute')}: ${err.message}`);
          resolve(false);
        });
      };
      wire(proc);
    });
  }

  /**
   * 单行子进程输出的统一处理（编译/链接命令与 pre/post-build 脚本共用）：
   * parseLine 只跑一次，严重级别展示与 Problems / Build Log 结构化诊断共用同一份解析结果。
   */
  private processOutputLine(
    line: string,
    cwd: string,
    options: BuildOptions,
    emitLine?: (line: string, severity: 'error' | 'warning' | 'info') => void,
  ): void {
    if (!line) return;
    const parser = this.parser;
    const parsed = parser.parseLine(line);
    const severity = parsed?.type === CompilerLineType.Error
      ? 'error' as const
      : parsed?.type === CompilerLineType.Warning ? 'warning' as const : 'info' as const;
    emitLine?.(line, severity);
    if (!parsed) return;
    // 链接期错误位置修正（注入的工程索引）：文件落到真实源码、必要时从段名补出行号
    const resolved = parsed.file ? options.resolveFile?.(parsed, cwd) : undefined;
    const effective = resolved?.line && resolved.line !== parsed.line
      ? { ...parsed, line: resolved.line }
      : parsed;
    if (options.onDiagnostic) {
      const diag = parser.toDiagnosticFrom(effective);
      if (diag) {
        const uri = resolved?.file
          ? vscode.Uri.file(resolved.file)
          : parser.resolveFileUriFrom(parsed, cwd);
        options.onDiagnostic(diag, uri);
      }
    }
    if (options.onStructuredDiagnostic) this.emitStructuredDiagnosticFrom(effective, cwd, options, resolved?.file);
  }

  /**
   * pre/post-build 脚本输出行处理器（交给 runScriptCommands 的 onOutputLine）：
   * 保留两空格缩进（与 [script i-N] 命令行区分层次），按解析出的级别写输出通道（error/warning/info，
   * 普通通道带 ❌/⚠ 标记、plain 模式纯文本），并走与编译输出相同的诊断分发（Problems + Build Log）。
   */
  private scriptOutputHandler(options: BuildOptions, cwd: string): (line: string) => void {
    return (line: string) => this.processOutputLine(line, cwd, options, (l, severity) => {
      const indented = `  ${l}`;
      if (severity === 'error') this.output.error(indented);
      else if (severity === 'warning') this.output.warn(indented);
      else this.output.info(indented);
    });
  }

  /** 由已解析结果上报结构化诊断（与 Problems 诊断共用同一次 parseLine） */
  private emitStructuredDiagnosticFrom(
    parsed: ParsedLine | null,
    cwd: string,
    options: BuildOptions,
    resolvedFile?: string,
  ): void {
    if (!options.onStructuredDiagnostic) return;
    if (!parsed) return;
    if (parsed.type !== CompilerLineType.Error && parsed.type !== CompilerLineType.Warning) return;

    // 去掉 message 前缀（error:/warning:/note:/fatal error:），图标已表达严重级别，前缀冗余
    const message = stripMessagePrefix(parsed.message);
    // note 行（如 "note: candidate function"）是错误上下文说明，不作为可导航的独立错误
    if (/^note\b/i.test(message)) return;

    let absFile: string | undefined;
    if (resolvedFile) {
      absFile = resolvedFile;
    } else if (parsed.file) {
      absFile = path.isAbsolute(parsed.file) ? parsed.file : path.join(cwd, parsed.file);
    }
    options.onStructuredDiagnostic({
      severity: parsed.type === CompilerLineType.Error ? 'error' : 'warning',
      message,
      file: absFile,
      line: parsed.line,
      column: parsed.column,
    });
  }

  private async runCommands(commands: string[], cwd: string): Promise<boolean> {
    let ok = true;
    for (const cmd of commands) {
      this.output.info(cmd);
      const r = await this.runCommand(cmd, cwd, {});
      if (!r) ok = false;
    }
    return ok;
  }
}

/** 去掉诊断消息开头的严重级别前缀（error:/warning:/note:/fatal error: 等），图标已表达级别 */
function stripMessagePrefix(message: string): string {
  return message
    .replace(/^error:\s*/i, '')
    .replace(/^warning:\s*/i, '')
    .replace(/^note:\s*/i, '')
    .replace(/^fatal error:\s*/i, '')
    .trim();
}
