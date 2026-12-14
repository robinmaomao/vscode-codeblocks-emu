/**
 * 轻量 XML 结构扫描器 —— 供 `.cbp` / `.workspace` 的“定点改写”使用。
 *
 * 目标不是实现完整 DOM，而是：
 * - 只扫描标签（引号、注释、CDATA、处理指令感知），避免正则误匹配
 *   （例如 `<Unit` 不能命中 `<UnitsGlob`）；
 * - 保留未命中区域的每一个字节（缩进、换行、属性顺序、未知节点）；
 * - 提供按属性值查找、改属性值、删除元素、在父节点末尾插入子节点的最小操作。
 *
 * 对应 Code::Blocks 用 TinyXML DOM 定位节点的语义；格式化仍由调用方决定。
 */
import { escapeXmlAttr, unescapeXmlAttr } from './xml';

export interface XmlAttributeToken {
  name: string;
  /** 解码后的值 */
  value: string;
  /** 磁盘上的原始值（含实体） */
  rawValue: string;
  /** 引号字符；布尔属性为空串 */
  quote: '"' | "'" | '';
  /** 值在文本中的起止位置（不含引号） */
  valueStart: number;
  valueEnd: number;
}

export interface XmlTagToken {
  tagName: string;
  /** `<` 的位置 */
  start: number;
  /** 开标签结束后的位置（`>` 或 `/>` 之后） */
  openEnd: number;
  /** 非自闭合元素的 `</Tag>` 起点；自闭合/无闭合为空 */
  closeStart?: number;
  /** `</Tag>` 结束后的位置 */
  closeEnd?: number;
  selfClosing: boolean;
  attrs: XmlAttributeToken[];
}

export interface XmlCloseTagToken {
  start: number;
  end: number;
}

const NAME_RE = /[A-Za-z_:]/;

function isNameChar(ch: string): boolean {
  return /[A-Za-z0-9_:.\-]/.test(ch);
}

function skipWhitespace(text: string, index: number, end: number): number {
  while (index < end && /\s/.test(text[index])) index++;
  return index;
}

/** 跳过注释/CDATA/处理指令/DOCTYPE；返回新位置（未识别时返回 -1） */
function skipNonElement(text: string, index: number, end: number): number {
  if (text.startsWith('<!--', index)) {
    const close = text.indexOf('-->', index + 4);
    return close === -1 || close + 3 > end ? end : close + 3;
  }
  if (text.startsWith('<![CDATA[', index)) {
    const close = text.indexOf(']]>', index + 9);
    return close === -1 || close + 3 > end ? end : close + 3;
  }
  if (text.startsWith('<?', index)) {
    const close = text.indexOf('?>', index + 2);
    return close === -1 || close + 2 > end ? end : close + 2;
  }
  if (text.startsWith('<!', index)) {
    // DOCTYPE / 其它声明：按引号感知的 '>' 结束（不处理内部子集，.cbp 不使用）
    let i = index + 2;
    let quote = '';
    while (i < end) {
      const ch = text[i];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        return i + 1;
      }
      i++;
    }
    return end;
  }
  return -1;
}

function parseAttributes(text: string, start: number, openEnd: number): XmlAttributeToken[] {
  const attrs: XmlAttributeToken[] = [];
  let i = start;
  while (i < openEnd) {
    i = skipWhitespace(text, i, openEnd);
    if (i >= openEnd || text[i] === '>' || text[i] === '/') break;

    const nameStart = i;
    while (i < openEnd && isNameChar(text[i])) i++;
    const name = text.slice(nameStart, i);
    if (!name) { i++; continue; }

    i = skipWhitespace(text, i, openEnd);
    if (text[i] !== '=') {
      // 布尔属性（XML 不合法，但容错读取）
      attrs.push({ name, value: '', rawValue: '', quote: '', valueStart: i, valueEnd: i });
      continue;
    }
    i++;
    i = skipWhitespace(text, i, openEnd);

    const quote = text[i];
    if (quote !== '"' && quote !== "'") {
      // 未加引号：读到空白/`>` 为止
      const valueStart = i;
      while (i < openEnd && !/[\s>]/.test(text[i])) i++;
      attrs.push({
        name,
        rawValue: text.slice(valueStart, i),
        value: unescapeXmlAttr(text.slice(valueStart, i)),
        quote: '',
        valueStart,
        valueEnd: i,
      });
      continue;
    }

    const valueStart = i + 1;
    const valueEnd = text.indexOf(quote, valueStart);
    if (valueEnd === -1) break;
    attrs.push({
      name,
      rawValue: text.slice(valueStart, valueEnd),
      value: unescapeXmlAttr(text.slice(valueStart, valueEnd)),
      quote,
      valueStart,
      valueEnd,
    });
    i = valueEnd + 1;
  }
  return attrs;
}

/**
 * 从 `from` 开始查找与开标签配对的 `</tagName>`；`from` 必须位于外层开标签之后。
 * 按同名标签深度计数，避免把嵌套的 `<Unit>`（插件数据）当成外层结束标签。
 */
export function findXmlCloseTag(text: string, tagName: string, from = 0, to = text.length): XmlCloseTagToken | undefined {
  let depth = 1;
  let i = from;
  while (i < to) {
    const lt = text.indexOf('<', i);
    if (lt === -1 || lt >= to) return undefined;
    const skipped = skipNonElement(text, lt, to);
    if (skipped !== -1) { i = skipped; continue; }

    if (text.startsWith('</', lt)) {
      let j = skipWhitespace(text, lt + 2, to);
      const nameStart = j;
      while (j < to && isNameChar(text[j])) j++;
      if (text.slice(nameStart, j) === tagName) {
        const gt = text.indexOf('>', j);
        if (gt !== -1 && gt < to) {
          depth--;
          if (depth === 0) return { start: lt, end: gt + 1 };
          i = gt + 1;
          continue;
        }
      }
      i = j;
      continue;
    }

    if (!NAME_RE.test(text[lt + 1] ?? '')) { i = lt + 1; continue; }

    let j = lt + 1;
    while (j < to && isNameChar(text[j])) j++;
    const name = text.slice(lt + 1, j);
    if (name !== tagName) { i = j; continue; }

    // 同名开标签：引号感知地找到 `>`；非自闭合则深度 +1
    let k = j;
    let quote = '';
    let openEnd = -1;
    while (k < to) {
      const ch = text[k];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        openEnd = k + 1;
        if (text[k - 1] !== '/') depth++;
        break;
      }
      k++;
    }
    if (openEnd === -1) return undefined;
    i = openEnd;
  }
  return undefined;
}

/** 扫描文本中的元素开标签；可限定标签名与范围。偏移量始终相对整段 `text`。 */
export function scanXmlTags(
  text: string,
  tagName?: string,
  rangeStart = 0,
  rangeEnd = text.length,
): XmlTagToken[] {
  if (tagName === '') return [];
  const out: XmlTagToken[] = [];
  let i = rangeStart;
  while (i < rangeEnd) {
    const lt = text.indexOf('<', i);
    if (lt === -1 || lt >= rangeEnd) break;

    const skipped = skipNonElement(text, lt, rangeEnd);
    if (skipped !== -1) { i = skipped; continue; }

    if (text.startsWith('</', lt) || text.startsWith('<!', lt) || text.startsWith('<?', lt)) {
      i = lt + 1;
      continue;
    }
    if (!NAME_RE.test(text[lt + 1] ?? '')) { i = lt + 1; continue; }

    let j = lt + 1;
    while (j < rangeEnd && isNameChar(text[j])) j++;
    const name = text.slice(lt + 1, j);
    if (tagName && name !== tagName) { i = j; continue; }

    // 找开标签结束位置（`>` 可能出现在引号里）
    let k = j;
    let quote = '';
    let selfClosing = false;
    let openEnd = -1;
    while (k < rangeEnd) {
      const ch = text[k];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>' ) {
        selfClosing = text[k - 1] === '/';
        openEnd = k + 1;
        break;
      }
      k++;
    }
    if (openEnd === -1) break;

    const tag: XmlTagToken = {
      tagName: name,
      start: lt,
      openEnd,
      selfClosing,
      attrs: parseAttributes(text, j, openEnd),
    };
    if (!selfClosing) {
      const close = findXmlCloseTag(text, name, openEnd, rangeEnd);
      if (close) {
        tag.closeStart = close.start;
        tag.closeEnd = close.end;
      }
    }
    out.push(tag);
    // 继续扫描标签内部，才能找到嵌套的其它标签；下一个 `<` 从 openEnd 开始
    i = openEnd;
  }
  return out;
}

/** 按解码后的属性值查找元素（大小写比较由调用方通过 normalize 决定） */
export function findXmlTagByAttr(
  text: string,
  tagName: string,
  attrName: string,
  value: string,
  compare: (a: string, b: string) => boolean = (a, b) => a === b,
  rangeStart = 0,
  rangeEnd = text.length,
): XmlTagToken | undefined {
  for (const tag of scanXmlTags(text, tagName, rangeStart, rangeEnd)) {
    const attr = tag.attrs.find((a) => a.name === attrName);
    if (attr && compare(attr.value, value)) return tag;
  }
  return undefined;
}

/** 读取解码后的属性值（不存在返回 undefined） */
export function getXmlAttribute(tag: XmlTagToken, name: string): string | undefined {
  return tag.attrs.find((a) => a.name === name)?.value;
}

/**
 * 把元素上的属性值替换为新值；属性不存在时在开标签末尾插入。
 * 返回新文本（不修改入参）。
 */
export function setXmlAttributeValue(text: string, tag: XmlTagToken, name: string, value: string): string {
  const attr = tag.attrs.find((a) => a.name === name);
  if (attr) {
    return text.slice(0, attr.valueStart) + escapeXmlAttr(value) + text.slice(attr.valueEnd);
  }
  const insertAt = tag.openEnd - 1; // 紧邻 `>`
  const before = text.slice(0, insertAt);
  const trimmed = before.replace(/[ \t]+$/, '');
  const space = trimmed.length === before.length ? ' ' : '';
  return trimmed + space + `${name}="${escapeXmlAttr(value)}"` + before.slice(trimmed.length) + text.slice(insertAt);
}

/** 元素在磁盘上占据的起止（含行首缩进/行尾换行，仅当整行只包含该元素时） */
function elementLineSpan(text: string, tag: XmlTagToken): { start: number; end: number } {
  const end = tag.closeEnd ?? tag.openEnd;
  const lineStart = text.lastIndexOf('\n', tag.start) + 1;
  const before = text.slice(lineStart, tag.start);
  let lineEnd = text.indexOf('\n', end);
  if (lineEnd === -1) lineEnd = text.length;
  const after = text.slice(end, lineEnd);
  if (/^[ \t]*$/.test(before) && /^[ \t\r]*$/.test(after)) {
    return { start: lineStart, end: Math.min(text.length, lineEnd + (lineEnd < text.length ? 1 : 0)) };
  }
  return { start: tag.start, end };
}

/** 删除一个完整元素（自闭合或成对）；整行只有该元素时连同行尾换行一起删除 */
export function removeXmlElement(text: string, tag: XmlTagToken): { text: string; removed: boolean } {
  if (!tag.selfClosing && tag.closeEnd === undefined) return { text, removed: false };
  const span = elementLineSpan(text, tag);
  return { text: text.slice(0, span.start) + text.slice(span.end), removed: true };
}

/** 检测换行风格（原文优先 CRLF） */
export function detectNewline(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

/** 检测某位置所在行的缩进 */
export function detectIndent(text: string, index: number): string {
  const lineStart = text.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  return (text.slice(lineStart, index).match(/^[ \t]*/) ?? [''])[0];
}

/** 猜测缩进单位：优先已有 tab；否则取最长公共/最小正空格缩进（默认 4 空格） */
export function detectIndentUnit(text: string): string {
  const lines = text.split(/\r?\n/);
  if (lines.some((line) => /^\t+/.test(line))) return '\t';
  let min = 0;
  for (const line of lines) {
    const m = line.match(/^( +)\S/);
    if (!m) continue;
    const width = m[1].length;
    if (width > 0 && (min === 0 || width < min)) min = width;
  }
  return ' '.repeat(min > 0 && min <= 8 ? min : 4);
}

/**
 * 在父元素结束标签前插入子节点文本（自动补齐缩进与换行）。
 * `parent` 必须是成对元素（有 closeStart）。
 */
export function insertXmlChild(text: string, parent: XmlTagToken, childXml: string, indentUnit?: string): string {
  if (parent.closeStart === undefined) return text;
  const newline = detectNewline(text);
  const unit = indentUnit ?? detectIndentUnit(text);
  const parentIndent = detectIndent(text, parent.closeStart);
  let childIndent = parentIndent + unit;

  // 已有子节点时沿用其缩进（保留用户手写的空格风格）
  const inner = text.slice(parent.openEnd, parent.closeStart);
  const firstChild = inner.match(/(?:^|\r?\n)([ \t]+)</);
  if (firstChild) childIndent = firstChild[1];

  const insertAt = parent.closeStart - parentIndent.length >= 0
    && text.slice(parent.closeStart - parentIndent.length, parent.closeStart) === parentIndent
    ? parent.closeStart - parentIndent.length
    : parent.closeStart;

  const before = text.slice(0, insertAt);
  const needsNewline = before.length > 0 && !before.endsWith('\n');
  const payload = `${needsNewline ? newline : ''}${childXml.split(/\r?\n/).map((line) => `${childIndent}${line}`).join(newline)}${newline}`;
  return before + payload + text.slice(insertAt);
}

/** 把自闭合元素展开为成对元素，并在其中插入子节点 */
export function expandSelfClosingXmlElement(
  text: string,
  tag: XmlTagToken,
  childrenXml: string[],
  indentUnit?: string,
): string {
  if (!tag.selfClosing) return text;
  const newline = detectNewline(text);
  const unit = indentUnit ?? detectIndentUnit(text);
  const indent = detectIndent(text, tag.start);
  const open = text.slice(tag.start, tag.openEnd).replace(/\s*\/>\s*$/, '>');
  const body = childrenXml.map((child) => indentFragment(child, indent + unit, unit, newline)).join(newline);
  const replacement = `${open}${newline}${body}${newline}${indent}</${tag.tagName}>`;
  return text.slice(0, tag.start) + replacement + text.slice(tag.openEnd);
}

/**
 * 查找父元素的**直接子元素**（不进入嵌套元素）。
 * 依赖扫描器返回的文档顺序与 `closeStart` 计算深度。
 */
export function scanXmlChildTags(text: string, parent: XmlTagToken): XmlTagToken[] {
  if (parent.closeStart === undefined) return [];
  const all = scanXmlTags(text, undefined, parent.openEnd, parent.closeStart);
  const stack: Array<XmlTagToken & { closeStart: number }> = [];
  const children: XmlTagToken[] = [];
  for (const tag of all) {
    while (stack.length && tag.start >= stack[stack.length - 1].closeStart) stack.pop();
    if (stack.length === 0) children.push(tag);
    if (!tag.selfClosing && tag.closeStart !== undefined) {
      stack.push(tag as XmlTagToken & { closeStart: number });
    }
  }
  return children;
}

/**
 * 把“相对缩进片段”（用 `\t` 表示层级）套用目标文件的缩进单位。
 * 片段首行不带缩进；后续行每多一个前导 tab 就多一级目标缩进。
 */
function indentFragment(fragment: string, baseIndent: string, indentUnit: string, newline: string): string {
  return fragment
    .split(/\r?\n/)
    .map((line) => {
      const match = line.match(/^(\t*)/);
      const depth = match ? match[1].length : 0;
      return baseIndent + indentUnit.repeat(depth) + line.slice(depth);
    })
    .join(newline);
}

/** 在指定子元素之前插入子节点文本（自动沿用该子元素的缩进） */
export function insertXmlChildBefore(text: string, before: XmlTagToken, childXml: string): string {
  const newline = detectNewline(text);
  const indent = detectIndent(text, before.start);
  const unit = detectIndentUnit(text);
  const lineStart = text.lastIndexOf('\n', Math.max(0, before.start - 1)) + 1;
  const at = /^[ \t]*$/.test(text.slice(lineStart, before.start)) ? lineStart : before.start;
  const beforeText = text.slice(0, at);
  const prefix = beforeText.length > 0 && !beforeText.endsWith('\n') ? newline : '';
  const payload = indentFragment(childXml, indent, unit, newline);
  return beforeText + prefix + payload + newline + text.slice(at);
}

/** 在父元素结束标签前插入子节点文本（自动补齐缩进与换行） */
export function insertXmlChildrenAtEnd(text: string, parent: XmlTagToken, childrenXml: string[], indentUnit?: string): string {
  if (parent.closeStart === undefined) return text;
  const newline = detectNewline(text);
  const unit = indentUnit ?? detectIndentUnit(text);
  const parentIndent = detectIndent(text, parent.closeStart);
  const indent = parentIndent + unit;
  const at = parent.closeStart - parentIndent.length >= 0
    && text.slice(parent.closeStart - parentIndent.length, parent.closeStart) === parentIndent
    ? parent.closeStart - parentIndent.length
    : parent.closeStart;
  const before = text.slice(0, at);
  const prefix = before.length > 0 && !before.endsWith('\n') ? newline : '';
  const payload = childrenXml
    .map((child) => indentFragment(child, indent, unit, newline))
    .join(newline);
  return before + prefix + payload + newline + text.slice(at);
}
