/**
 * XML 属性值编解码 —— 对齐 Code::Blocks 的 TinyXML 写出行为。
 *
 * 事实来源：
 * - `codeblocks-src/src/base/tinyxml/tinyxml.cpp` 的 `TiXmlBase::EncodeString`
 *   （转义 `& < > " '` 与 `< 0x20` 控制字符；`&#x...;` 原样透传）；
 * - `TiXmlAttribute::Print`（原始值含 `"` 时改用单引号包裹）。
 *
 * 文本手术在原始 `.cbp` / `.workspace` 文本上按属性值定位：模型里保存的是**解码后**的路径
 * （`A&B`），磁盘文本里是**编码后**的 `A&amp;B`。两边混用会导致找不到节点或写出非法 XML。
 */

import type { TextEncoding } from '../tools/encoding';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** XML 声明中的 charset 名称（与落盘编码保持一致） */
export function xmlCharset(encoding: TextEncoding = 'utf-8'): string {
  return encoding === 'gbk' ? 'GBK' : 'UTF-8';
}

/** 生成 canonical 文件头；编码必须与最终写出的字节一致 */
export function xmlDeclaration(encoding: TextEncoding = 'utf-8'): string {
  return `<?xml version="1.0" encoding="${xmlCharset(encoding)}" standalone="yes" ?>`;
}

/**
 * 把已有 XML 声明的 encoding 改为实际写盘编码。
 * canonical 内容通常已由序列化器写好；这里用于「按目标文件原编码回写」的兜底。
 */
export function ensureXmlDeclarationEncoding(text: string, encoding: TextEncoding): string {
  const match = /^(\s*<\?xml\b)([\s\S]*?)(\?>)/i.exec(text);
  if (!match || match.index === undefined) return text;
  const [whole, open, body, close] = match;
  const label = xmlCharset(encoding);
  let nextBody: string;
  if (/\bencoding\s*=/i.test(body)) {
    nextBody = body.replace(/(\bencoding\s*=\s*)(["'])[^"']*\2/i, `$1$2${label}$2`);
  } else {
    // 无 encoding 时插在 standalone 之前，保持 XML 声明的伪属性顺序
    const standalone = /\s+standalone\s*=/i.exec(body);
    nextBody = standalone
      ? `${body.slice(0, standalone.index)} encoding="${label}"${body.slice(standalone.index)}`
      : `${body.replace(/\s+$/, '')} encoding="${label}"`;
  }
  const next = `${open}${nextBody}${close}`;
  return text.slice(0, match.index) + next + text.slice(match.index + whole.length);
}

/**
 * 转义 XML 属性值（与 TinyXML `EncodeString` 一致）。
 *
 * - `& < > " '` → 命名实体；
 * - `< 0x20` 控制字符 → `&#xHH;`（大写十六进制）；
 * - 已存在的 `&#x...;` 字符引用原样透传（TinyXML 行为）。
 */
export function escapeXmlAttr(value: string): string {
  const text = String(value ?? '');
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = text.charCodeAt(i);

    if (ch === '&' && text[i + 1] === '#' && (text[i + 2] === 'x' || text[i + 2] === 'X')) {
      const semicolon = text.indexOf(';', i + 3);
      if (semicolon !== -1) {
        out += text.slice(i, semicolon + 1);
        i = semicolon;
        continue;
      }
    }

    switch (ch) {
      case '&': out += '&amp;'; break;
      case '<': out += '&lt;'; break;
      case '>': out += '&gt;'; break;
      case '"': out += '&quot;'; break;
      case "'": out += '&apos;'; break;
      default:
        if (code < 0x20) out += `&#x${code.toString(16).toUpperCase().padStart(2, '0')};`;
        else out += ch;
    }
  }
  return out;
}

/**
 * 反转义 XML 属性值（命名实体 + 十进制/十六进制数字实体）。
 * 未知实体与不完整引用原样保留（单次扫描，不会把 `&amp;lt;` 二次解码成 `<`）。
 */
export function unescapeXmlAttr(value: string): string {
  return String(value ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, entity: string) => {
    const decode = (code: number): string => (
      Number.isFinite(code) && code >= 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : whole
    );
    if (entity.startsWith('#x')) return decode(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith('#')) return decode(Number.parseInt(entity.slice(1), 10));
    return NAMED_ENTITIES[entity] ?? whole;
  });
}

/**
 * 按 TinyXML `TiXmlAttribute::Print` 的规则格式化一个属性：
 * 原始值含 `"` 时用单引号包裹（值内部的引号仍写成 `&quot;`）。
 */
export function formatXmlAttr(name: string, value: string): string {
  const quote = String(value ?? '').includes('"') ? "'" : '"';
  return `${name}=${quote}${escapeXmlAttr(value)}${quote}`;
}

/** 写一个自闭合元素：`<Name a="b" />`（斜杠前保留空格，与 TiXmlPrinter 一致） */
export function formatXmlSelfClosing(indent: string, name: string, attrs: Array<[string, string]> = []): string {
  const attrText = attrs.map(([key, value]) => ` ${formatXmlAttr(key, value)}`).join('');
  return `${indent}<${name}${attrText} />`;
}

/** XML 文本节点转义（TinyXML 对文本与属性值使用同一套编码） */
export function escapeXmlText(value: string): string {
  return escapeXmlAttr(value);
}
