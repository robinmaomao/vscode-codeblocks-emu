/**
 * 宏定义导航索引（纯逻辑，无 vscode 依赖）。
 *
 * clangd 对命令行 `-D` 宏不返回定义位置，因此扩展需要自己记录“宏名 → 原始头文件/行号”。
 * 索引按工程隔离：同一宏在不同工程可以有不同定义，文档归属哪个工程就查哪个工程。
 */
import * as path from 'path';
import type { Project } from '../model/types';
import type { MacroDefinitionLocation } from './clangdHeaderContext';

/**
 * 当前行是否为预处理条件指令（宏导航只在这些位置接管）。
 *
 * 只在这里返回 Location，避免把与宏同名的变量/形参/成员劫持到宏定义头；
 * 其它位置返回 undefined，继续交给 clangd。
 */
export function isPreprocessorConditionLine(lineText: string): boolean {
  return /^\s*#\s*(?:if|ifdef|ifndef|elif|elifdef|elifndef)\b/.test(lineText);
}

function normPath(p: string): string {
  return path.normalize(p).replace(/\\/g, '/').replace(/\/+$/, '');
}

function pathKey(p: string): string {
  return normPath(p).toLowerCase();
}

interface IndexedProject {
  key: string;
  roots: string[];
  files: Set<string>;
  definitions: Map<string, MacroDefinitionLocation>;
}

export class MacroNavigationIndex {
  private readonly projects = new Map<string, IndexedProject>();
  private activeProjectKey = '';

  /** 活动工程参与共享文件的歧义消解（对齐 Code::Blocks：活动工程决定共享文件的宏上下文）。 */
  setActiveProject(project: Project | string | undefined): void {
    this.activeProjectKey = typeof project === 'string'
      ? pathKey(project)
      : project
        ? pathKey(project.filename)
        : '';
  }

  /** 替换一个工程的索引；生成失败/无宏时传空数组即可清空该工程。 */
  replaceProject(project: Project, definitions: MacroDefinitionLocation[]): void {
    const key = pathKey(project.filename);
    const roots = [project.commonTopLevelPath || project.basePath]
      .filter((r): r is string => !!r)
      .map((r) => normPath(r));
    const files = new Set((project.files ?? []).map((f) => pathKey(f.absolutePath || f.relativeFilename)));
    const byName = new Map<string, MacroDefinitionLocation>();
    for (const d of definitions) byName.set(d.name, d);
    this.projects.set(key, { key, roots, files, definitions: byName });
  }

  /** 移除一个工程的索引（工程关闭/生成失败）。 */
  clearProject(project: Project | string): void {
    const key = typeof project === 'string' ? pathKey(project) : pathKey(project.filename);
    this.projects.delete(key);
    if (this.activeProjectKey === key) this.activeProjectKey = '';
  }

  clear(): void {
    this.projects.clear();
    this.activeProjectKey = '';
  }

  /** 当前索引覆盖的全部宏定义文件（供外部 watcher 判断工程外 SDK 头的变化）。 */
  definitionFiles(): Set<string> {
    const out = new Set<string>();
    for (const p of this.projects.values()) {
      for (const d of p.definitions.values()) out.add(d.file);
    }
    return out;
  }

  /** 是否为某个已注入宏的定义文件（保存后走宏上下文快路径） */
  isDefinitionFile(file: string): boolean {
    const key = pathKey(file);
    for (const p of this.projects.values()) {
      for (const d of p.definitions.values()) {
        if (pathKey(d.file) === key) return true;
      }
    }
    return false;
  }

  /**
   * 查找文档中某个宏的定义位置。
   *
   * 先按工程 files 精确归属；共享文件或头文件不在 files 中时，按工程根最长匹配。
   * 只返回当前工程索引中的宏，避免多工程同名宏串台。
   */
  lookup(fsPath: string, macroName: string): MacroDefinitionLocation | undefined {
    if (!fsPath || !macroName) return undefined;
    const fileKey = pathKey(fsPath);
    const projects = [...this.projects.values()];

    const exact = projects.filter((p) => p.files.has(fileKey));
    if (exact.length === 1) return exact[0].definitions.get(macroName);
    if (exact.length > 1) {
      const active = exact.find((p) => p.key === this.activeProjectKey);
      if (active) return active.definitions.get(macroName);
      const ranked = [...exact].sort((a, b) => longestRoot(b.roots) - longestRoot(a.roots));
      return ranked[0].definitions.get(macroName);
    }

    const matches = projects
      .flatMap((p) => p.roots.map((root) => ({ project: p, root })))
      .filter(({ root }) => {
        const k = pathKey(root);
        return fileKey === k || fileKey.startsWith(k + '/');
      });
    const active = matches.find(({ project }) => project.key === this.activeProjectKey);
    if (active) return active.project.definitions.get(macroName);
    const roots = matches.sort((a, b) => pathKey(b.root).length - pathKey(a.root).length);
    return roots[0]?.project.definitions.get(macroName);
  }
}

function longestRoot(roots: string[]): number {
  let max = 0;
  for (const r of roots) max = Math.max(max, pathKey(r).length);
  return max;
}
