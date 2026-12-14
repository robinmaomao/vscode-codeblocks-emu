/**
 * 命令行 token 化 —— 构建命令、compile_commands.json 与 clangd 头文件宏上下文共用。
 *
 * 保留 token 的原始文本（含引号）用于**原样写回**；同时提供去引号后的值用于比较。
 * 不能用「去引号 → 重新加引号」的实现：`-DMSG="hello world"` 会被拆成 `-DMSG=` 与
 * `hello world` 两个参数（宏值丢失，`hello world` 还被当成输入文件）。保留原文即可逐字复用，
 * 含空格的路径（`-I"C:/Program Files/sdk"`）也天然正确。
 */
export interface CommandToken {
  /** 原始文本（含引号） */
  raw: string;
  /** 去引号后的值（仅用于 flag 判定） */
  value: string;
}

/** 按空白切分命令行，保留每个 token 的原始文本 */
export function tokenizeCommand(command: string): CommandToken[] {
  const tokens: CommandToken[] = [];
  const len = command.length;
  let i = 0;
  while (i < len) {
    while (i < len && /\s/.test(command[i])) i++;
    if (i >= len) break;
    const start = i;
    let value = '';
    let inQuotes = false;
    while (i < len) {
      const ch = command[i];
      // 转义引号（Code::Blocks 会把含空格的选项整体加引号并转义内部引号：\"..."）→ 字面引号
      if (ch === '\\' && command[i + 1] === '"') {
        value += '"';
        i += 2;
        continue;
      }
      if (ch === '"') {
        inQuotes = !inQuotes;
        i++;
        continue;
      }
      if (!inQuotes && /\s/.test(ch)) break;
      value += ch;
      i++;
    }
    tokens.push({ raw: command.slice(start, i), value });
  }
  return tokens;
}

/** 含空白或 cmd 元字符则加引号 */
export function quoteIfNeeded(t: string): string {
  return /[\s&|<>^()]/.test(t) ? `"${t}"` : t;
}
