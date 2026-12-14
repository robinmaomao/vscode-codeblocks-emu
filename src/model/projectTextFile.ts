/**
 * `.cbp` / `.workspace` 文本文件 I/O —— 编码与 BOM 原样保持。
 *
 * 读取时记录 UTF-8 / GBK 与 BOM 状态；写入时按同一元数据编码并原子落盘。
 * 新文件由调用方显式传 `utf-8` + 无 BOM。
 */
import * as fs from 'fs';
import { decodeTextWithEncoding, encodeText, TextEncoding } from '../tools/encoding';
import { writeFileAtomicSync } from './atomicWrite';
import { ensureXmlDeclarationEncoding } from './xml';

export interface ProjectTextMeta {
  encoding: TextEncoding;
  /** 原文件是否带 UTF-8 BOM */
  bom: boolean;
}

export interface ProjectTextFile extends ProjectTextMeta {
  text: string;
}

const GBK_CHARSETS = new Set(['gbk', 'gb2312', 'gb18030', 'cp936']);

/** 纯 ASCII 文本无法靠字节区分 UTF-8 / GBK，此时尊重 XML 声明的 charset */
function asciiDeclaredGbk(text: string): boolean {
  if (/[^\x00-\x7F]/.test(text)) return false;
  const match = /^\s*<\?xml\b[^>]*\bencoding\s*=\s*(["'])([^"']+)\1/i.exec(text);
  return !!match && GBK_CHARSETS.has(match[2].toLowerCase());
}

/** 读取工程文本并识别编码/BOM；文件不可读时抛出原始 fs 错误 */
export function readProjectTextFile(file: string): ProjectTextFile {
  const info = decodeTextWithEncoding(fs.readFileSync(file));
  // 纯 ASCII 的旧 GBK 工程：字节与 UTF-8 相同，按声明保留 GBK，避免 canonical 改写声明
  if (!info.bom && info.encoding === 'utf-8' && asciiDeclaredGbk(info.text)) {
    return { ...info, encoding: 'gbk' };
  }
  return info;
}

/** 读取工程文本元数据；文件不存在/不可读时返回 undefined（新文件场景） */
export function tryReadProjectTextFile(file: string): ProjectTextFile | undefined {
  try {
    return readProjectTextFile(file);
  } catch {
    return undefined;
  }
}

/** 按元数据编码并原子写回（BOM 只对 UTF-8 生效） */
export function writeProjectTextFile(file: string, text: string, meta: ProjectTextMeta): void {
  writeFileAtomicSync(file, encodeText(text, meta.encoding, { bom: meta.bom }));
}

/**
 * canonical 覆盖写：沿用目标文件原编码/BOM，并让 XML 声明与实际字节一致。
 * 新文件默认 UTF-8 无 BOM。
 */
export function writeCanonicalProjectFile(file: string, text: string): void {
  const existing = tryReadProjectTextFile(file);
  const meta: ProjectTextMeta = existing
    ? { encoding: existing.encoding, bom: existing.bom }
    : { encoding: 'utf-8', bom: false };
  writeProjectTextFile(file, ensureXmlDeclarationEncoding(text, meta.encoding), meta);
}
