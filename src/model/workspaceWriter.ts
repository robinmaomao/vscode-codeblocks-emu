/**
 * .workspace 依赖写回（C1）—— 结构扫描器定点改写（保留用户文件格式与未知节点）。
 *
 * 格式（对齐 Code::Blocks workspaceloader.cpp）：
 *   <CodeBlocks_workspace_file><Workspace title="...">
 *     <Project filename="app/app.cbp" active="1"><Depends filename="lib/lib.cbp" /></Project>
 *   </Workspace></CodeBlocks_workspace_file>
 *
 * 纯函数（无 vscode 依赖），供 extension.ts 依赖编辑与回归测试共用。
 */
import { formatXmlAttr } from './xml';
import {
  expandSelfClosingXmlElement,
  getXmlAttribute,
  insertXmlChildBefore,
  insertXmlChildrenAtEnd,
  removeXmlElement,
  scanXmlChildTags,
  scanXmlTags,
  XmlTagToken,
} from './xmlText';

/** 路径归一化（斜杠 + 去 `./` 前缀 + 大小写不敏感，供比较用） */
function norm(s: string): string {
  return String(s).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

function findProjectTag(text: string, projectFilename: string): XmlTagToken | undefined {
  const want = norm(projectFilename);
  return scanXmlTags(text, 'Project').find((tag) => {
    const name = getXmlAttribute(tag, 'filename');
    return name !== undefined && norm(name) === want;
  });
}

function dependsXml(deps: string[]): string[] {
  return deps.map((dep) => `<Depends ${formatXmlAttr('filename', dep)} />`);
}

/**
 * 设置指定工程在 .workspace 中的 <Depends> 列表：
 * - 已有 <Depends> 整元素删除后按原缩进重写（保留其它节点与缩进风格）；
 * - 自闭合 `<Project ... />` 无依赖时展开为带子节点的形式；
 * - deps 为空 → 删除全部 <Depends>；
 * - 未找到工程节点 → 返回 null（文件视为未修改）。
 */
export function setProjectDependencies(text: string, projectFilename: string, deps: string[]): string | null {
  const project = findProjectTag(text, projectFilename);
  if (!project) return null;

  const children = scanXmlChildTags(text, project);
  const existingDepends = children.filter((tag) => tag.tagName === 'Depends');
  if (!existingDepends.length && deps.length === 0) return text;

  if (project.selfClosing) {
    // 自闭合节点没有子节点；deps 为空时上面已提前返回
    return expandSelfClosingXmlElement(text, project, dependsXml(deps));
  }

  // 从后往前删除，保证偏移量有效
  let next = text;
  for (let i = existingDepends.length - 1; i >= 0; i--) {
    next = removeXmlElement(next, existingDepends[i]).text;
  }

  if (deps.length === 0) return next;

  const updatedProject = scanXmlTags(next, 'Project').find((tag) => tag.start === project.start);
  if (!updatedProject || updatedProject.closeStart === undefined) return next;

  const remainingChildren = scanXmlChildTags(next, updatedProject);
  const lines = dependsXml(deps);
  if (remainingChildren.length > 0) {
    return insertXmlChildBefore(next, remainingChildren[0], lines.join('\n'));
  }
  return insertXmlChildrenAtEnd(next, updatedProject, lines);
}

/**
 * 依赖图环路检测：若在 deps[from] 中加入 to 是否会形成环
 * （self-check：to == from；或 to 沿依赖可达 from → 加边成环）。
 */
export function wouldCreateCycle(deps: Record<string, string[]>, from: string, to: string): boolean {
  const nf = norm(from);
  const nt = norm(to);
  if (nf === nt) return true;
  const adj = new Map<string, string[]>();
  for (const [k, vs] of Object.entries(deps ?? {})) {
    adj.set(norm(k), (vs ?? []).map(norm));
  }
  const stack = [nt];
  const seen = new Set<string>();
  while (stack.length) {
    const cur = stack.pop() as string;
    if (cur === nf) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const nx of adj.get(cur) ?? []) stack.push(nx);
  }
  return false;
}
