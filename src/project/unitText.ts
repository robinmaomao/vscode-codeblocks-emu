/**
 * `.cbp` 单元文本手术（保留原文件格式与全部子节点）
 *
 * 对齐 Code::Blocks 的 TinyXML DOM 语义，但只做最小修改：
 * - 按**精确标签名**定位 `<Unit>`（不会误命中 `<UnitsGlob>`）；
 * - 属性值先解码再比较（`&amp;` / `&#38;` / 单引号均可）；
 * - 未命中的字节（未知节点、注释、缩进、CRLF）保持不变。
 *
 * 对应 CB 源码：
 * - `projectmanagerui.cpp` 的 `pf->Rename()` 成功分支（改 filename）；
 * - `projectloader.cpp` 的 `SaveUnit`（compile/link 的缺省语义）；
 * - `cbproject.cpp` 的 `AddFile`（新增 `<Unit>`）。
 */
import { escapeXmlAttr, formatXmlAttr } from '../model/xml';
import {
  detectIndent,
  detectNewline,
  expandSelfClosingXmlElement,
  getXmlAttribute,
  insertXmlChildBefore,
  insertXmlChildrenAtEnd,
  removeXmlElement,
  scanXmlChildTags,
  scanXmlTags,
  setXmlAttributeValue,
  XmlTagToken,
} from '../model/xmlText';

/** 正则转义（仍供少量调用方使用） */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 路径归一化：POSIX 分隔、去掉 `./` 前缀与尾部斜杠 */
export function normalizeUnitPath(p: string): string {
  return String(p ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
}

function samePath(a: string, b: string): boolean {
  const na = normalizeUnitPath(a);
  const nb = normalizeUnitPath(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/** 查找 filename 匹配的 `<Unit>`（只认 `<Project>` 的直接子节点；大小写按平台） */
export function findUnitTags(raw: string, relativeFilename: string): XmlTagToken[] {
  const project = scanXmlTags(raw, 'Project')[0];
  // 完整 .cbp 只认 Project 的直接子节点；片段输入（测试/工具）退化为全文档扫描
  const candidates = project && project.closeStart !== undefined
    ? scanXmlChildTags(raw, project)
    : scanXmlTags(raw, 'Unit');
  const out: XmlTagToken[] = [];
  for (const tag of candidates) {
    if (tag.tagName !== 'Unit') continue;
    const name = getXmlAttribute(tag, 'filename');
    if (name !== undefined && samePath(name, relativeFilename)) out.push(tag);
  }
  return out;
}

/**
 * 把 `<Unit filename="oldRel" ...>` 的 filename 换成 newRel。
 * 只改**开标签**中的属性值，子节点与其它属性保持不变。
 * @returns replaced = 是否命中并替换
 */
export function renameUnitInCbpText(raw: string, oldRel: string, newRel: string): { text: string; replaced: boolean } {
  const tags = findUnitTags(raw, oldRel);
  if (!tags.length) return { text: raw, replaced: false };
  let text = raw;
  // 从后往前改，保证前面的偏移量仍然有效
  for (let i = tags.length - 1; i >= 0; i--) {
    text = setXmlAttributeValue(text, tags[i], 'filename', newRel);
  }
  return { text, replaced: true };
}

/** 统计某 relativeFilename 在 .cbp 中的 `<Unit>` 引用次数（重复参考防护） */
export function countUnitReferences(raw: string, rel: string): number {
  return findUnitTags(raw, rel).length;
}

/** 删除 filename 匹配的 `<Unit>`；整行只有该元素时连同行尾换行一起删除 */
export function removeUnitFromCbpText(raw: string, relativeFilename: string): { text: string; removed: boolean } {
  const tags = findUnitTags(raw, relativeFilename);
  if (!tags.length) return { text: raw, removed: false };
  let text = raw;
  for (let i = tags.length - 1; i >= 0; i--) {
    const result = removeXmlElement(text, tags[i]);
    text = result.text;
  }
  return { text, removed: true };
}

/** `<Option>` 的书写顺序（对齐 projectloader.cpp SaveUnit） */
function optionRank(tag: XmlTagToken): number {
  const has = (name: string): boolean => tag.attrs.some((a) => a.name === name);
  if (has('compilerVar')) return 0;
  if (has('compile')) return 1;
  if (has('link')) return 2;
  if (has('weight')) return 3;
  if (has('virtualFolder')) return 4;
  if (has('glob')) return 5;
  if (has('compiler') && has('buildCommand')) return 6;
  if (has('target')) return 7;
  return 8;
}

function directOptions(raw: string, unit: XmlTagToken): XmlTagToken[] {
  return scanXmlChildTags(raw, unit).filter((tag) => tag.tagName === 'Option');
}

/** 成对 `<Unit>` 去掉全部子节点后收回自闭合写法 */
function collapseUnitIfEmpty(raw: string, unitStart: number): { text: string; changed: boolean } {
  const unit = scanXmlTags(raw, 'Unit').find((tag) => tag.start === unitStart);
  if (!unit || unit.selfClosing || unit.closeStart === undefined || unit.closeEnd === undefined) {
    return { text: raw, changed: false };
  }
  const children = scanXmlChildTags(raw, unit);
  if (children.length > 0) return { text: raw, changed: false };
  const inner = raw.slice(unit.openEnd, unit.closeStart);
  if (inner.trim()) return { text: raw, changed: false };

  const open = raw.slice(unit.start, unit.openEnd).replace(/\s*>\s*$/, ' />');
  return {
    text: raw.slice(0, unit.start) + open + raw.slice(unit.closeEnd),
    changed: true,
  };
}

/** 在成对 Unit 中按 CB 顺序插入一个 Option */
function insertUnitOption(raw: string, unit: XmlTagToken, optionXml: string, targetRank: number): string {
  const options = directOptions(raw, unit);
  const before = options.find((option) => optionRank(option) > targetRank);
  if (before) return insertXmlChildBefore(raw, before, optionXml);
  return insertXmlChildrenAtEnd(raw, unit, [optionXml]);
}

/**
 * 设置 `<Unit>` 的 `compile` / `link`（D-09）：
 * - 启用 = 删除该选项（缺省即启用，对齐 CB）；
 * - 禁用 = 写入/改成 "0"；
 * - 无其它子节点时收回自闭合写法。
 */
export function setUnitOptionInCbpText(
  raw: string,
  relativeFilename: string,
  opt: 'compile' | 'link',
  enable: boolean,
): { text: string; changed: boolean } {
  const tags = findUnitTags(raw, relativeFilename);
  if (!tags.length) return { text: raw, changed: false };

  let text = raw;
  let changed = false;
  // 从后往前处理，保证前面的偏移量仍然有效
  for (let i = tags.length - 1; i >= 0; i--) {
    const unit = tags[i];
    const options = directOptions(text, unit);
    const matches = options.filter((option) => option.attrs.some((attr) => attr.name === opt));

    if (enable) {
      if (!matches.length) continue;
      for (let j = matches.length - 1; j >= 0; j--) {
        text = removeXmlElement(text, matches[j]).text;
      }
      text = collapseUnitIfEmpty(text, unit.start).text;
      changed = true;
      continue;
    }

    if (matches.length) {
      // 只保留一个选项并写 0；重复项删除（CB 只写一个）
      for (let j = matches.length - 1; j >= 1; j--) {
        text = removeXmlElement(text, matches[j]).text;
      }
      text = setXmlAttributeValue(text, matches[0], opt, '0');
      changed = true;
      continue;
    }

    const optionXml = `<Option ${formatXmlAttr(opt, '0')} />`;
    if (unit.selfClosing) {
      text = expandSelfClosingXmlElement(text, unit, [optionXml]);
    } else {
      text = insertUnitOption(text, unit, optionXml, opt === 'compile' ? 1 : 2);
    }
    changed = true;
  }
  return { text, changed };
}

/**
 * 在 `<Project>` 内插入新的 `<Unit>`：
 * - 优先插到 `<Extensions>` 之前（CB 的写出顺序）；
 * - 否则插到 `</Project>` 之前。
 */
export function insertUnitsIntoProjectText(raw: string, units: string[]): string {
  const fragments = units.filter((unit) => String(unit ?? '').trim());
  if (!fragments.length) return raw;

  const project = scanXmlTags(raw, 'Project')[0];
  if (!project) return raw;

  if (project.selfClosing) {
    return expandSelfClosingXmlElement(raw, project, fragments);
  }
  if (project.closeStart === undefined) return raw;

  const children = scanXmlChildTags(raw, project);
  const extensions = children.find((tag) => tag.tagName === 'Extensions');
  if (extensions) return insertXmlChildBefore(raw, extensions, fragments.join(detectNewline(raw)));
  return insertXmlChildrenAtEnd(raw, project, fragments);
}

/** 生成 `<Unit>` 片段（不含行首缩进，由插入函数统一缩进） */
export function buildUnitXml(
  rel: string,
  ext: string,
  targets: string[] | null,
  isWin32: boolean = process.platform === 'win32',
): string {
  let compilerVar = 'CPP';
  if (ext === '.c') compilerVar = 'CC';
  else if (ext === '.rc' && isWin32) compilerVar = 'WINDRES';

  const opts: string[] = [];
  if (compilerVar !== 'CPP') opts.push(`<Option compilerVar="${escapeXmlAttr(compilerVar)}" />`);
  if (targets && targets.length) {
    for (const t of targets) opts.push(`<Option target="${escapeXmlAttr(t)}" />`);
  }
  const filename = escapeXmlAttr(rel);
  if (opts.length === 0) return `<Unit filename="${filename}" />`;
  return `<Unit filename="${filename}">\n${opts.map((o) => `\t${o}`).join('\n')}\n</Unit>`;
}

/** 读取 Unit 的 filename（解码后）；不存在返回 undefined */
export function unitFilename(tag: XmlTagToken): string | undefined {
  return getXmlAttribute(tag, 'filename');
}

/** 读取 Unit 所在行缩进（测试/调试用） */
export function unitIndent(raw: string, tag: XmlTagToken): string {
  return detectIndent(raw, tag.start);
}
