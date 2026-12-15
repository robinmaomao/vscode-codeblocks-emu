/**
 * clangd 头文件相关扩展名的唯一来源。
 *
 * 宏分析（哪些文件算头文件）与写入 `config.yaml` 的 `PathMatch` 必须使用同一集合，
 * 否则 `.inc` / `.ipp` / `.tpp` / `.h++` 等头文件会“参与宏分析却收不到 -D 宏”。
 */

/** 参与头文件回退/宏上下文的扩展名（小写，含点） */
export const HEADER_FILE_EXTENSIONS = [
  '.h', '.hh', '.hpp', '.hxx', '.h++', '.inl', '.inc', '.ipp', '.tpp', '.tcc', '.cuh',
] as const;

/** `PathMatch` 正则中的扩展名分支（不含点，已转义 `+`） */
export const HEADER_PATH_MATCH_EXTENSIONS = HEADER_FILE_EXTENSIONS
  .map((ext) => ext.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');

/** 是否为头文件扩展名（大小写不敏感） */
export function isHeaderExtension(ext: string): boolean {
  const e = ext.toLowerCase();
  return (HEADER_FILE_EXTENSIONS as readonly string[]).includes(e);
}
