/**
 * compile_commands.json 导出 —— 供 clangd IntelliSense 使用（写到工作区外缓存）。
 *
 * 复用 BuildEngine 的编译命令生成（与 Code::Blocks 对齐的宏展开），
 * 并对每条命令做 clang 兼容化（剔除 clang 不认识的 GCC 专属/自定义 flag、
 * 追加 -isystem 系统 include 路径），供 clangd 的 clang 前端解析。
 * 文件写到扩展缓存目录，不污染工程、也不覆盖用户自有的 compile_commands.json。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Project } from '../model/types';
import { Compiler } from '../compiler/compiler';
import { BuildEngine } from './buildEngine';
import { CbOutput } from './cbChannel';
import { writeFileAtomic } from '../tools/clangd';
import { tokenizeCommand, quoteIfNeeded, CommandToken } from './commandTokens';

export interface CompileCommandEntry {
  directory: string;
  command: string;
  file: string;
}

/** 同一工程的编译命令：entries = 已做 clang 兼容化的 clangd 条目；raw = 原始构建命令（供 clangd 宏上下文预处理） */
export interface CollectedCompileCommands {
  entries: CompileCommandEntry[];
  raw: CompileCommandEntry[];
}

/** clang 无法解析的 GCC 专属 / 自定义 flag（从命令行中剔除） */
const CLANG_INCOMPATIBLE_FLAGS = [
  '-msave-restore',
  '-mjump-tables-in-text',
  '-mpure-code',
  '-mcmse',
  '-mlong-calls',
];

/** 对单条编译命令做 clang 兼容化：剔除不兼容 flag + 追加 -isystem */
function bakeCommand(command: string, systemIncludes: string[]): string {
  const parts = tokenizeCommand(command)
    .filter((t: CommandToken) => {
      if (t.value.startsWith('-march=')) return false;
      if (CLANG_INCOMPATIBLE_FLAGS.includes(t.value)) return false;
      return true;
    })
    .map((t: CommandToken) => t.raw);
  for (const inc of systemIncludes) {
    parts.push('-isystem', quoteIfNeeded(inc));
  }
  return parts.join(' ');
}

/** 收集单个项目的编译单元：raw 保留原始构建命令，entries 为 clang 兼容化后的 clangd 条目 */
export function collectClangdEntriesDetailed(
  project: Project,
  compiler: Compiler,
  output: CbOutput,
  systemIncludes: string[],
): CollectedCompileCommands {
  const engine = new BuildEngine(project, compiler, output);
  const raw = engine.collectCompileCommands().map((e) => ({
    directory: e.directory,
    file: e.file,
    command: e.command,
  }));
  return {
    raw,
    entries: raw.map((e) => ({ ...e, command: bakeCommand(e.command, systemIncludes) })),
  };
}

/** 收集单个项目的编译单元（已做 clang 兼容化） */
export function collectClangdEntries(
  project: Project,
  compiler: Compiler,
  output: CbOutput,
  systemIncludes: string[],
): CompileCommandEntry[] {
  return collectClangdEntriesDetailed(project, compiler, output, systemIncludes).entries;
}

/** 把合并后的编译单元写入 compile_commands.json，返回路径与条数（内容未变则跳过写入） */
export function writeClangdDatabase(entries: CompileCommandEntry[], outDir: string): { outPath: string; count: number; skipped: boolean } {
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'compile_commands.json');
  const content = JSON.stringify(entries, null, 2) + '\n';

  // 内容未变则跳过写入，避免 clangd 无谓地重建索引
  try {
    if (fs.readFileSync(outPath, 'utf-8') === content) {
      return { outPath, count: entries.length, skipped: true };
    }
  } catch {
    // 文件不存在，正常写入
  }

  // 原子写：clangd 监听该文件，直接覆盖可能让它读到半个 JSON（索引短暂报错/清空）
  writeFileAtomic(outPath, content);
  return { outPath, count: entries.length, skipped: false };
}