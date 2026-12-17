---
name: root-cause-triage
description: "根因排查：先复现取证（真实二进制/日志/最小脚本），再一句话根因、最小修复与回归测试。Use when diagnosing hangs, CI failures, build errors, flaky tests or any unexplained bug before patching."
argument-hint: "现象/错误日志/复现步骤"
---

# 根因排查（Root Cause Triage）

## 何时使用

- 构建卡住（如 `still running`）、CI 失败、测试不稳定、行为与 Code::Blocks 不一致。
- 用户贴出日志或报错，要求「先分析结论再修」。

## 流程

1. **复现与证据**（不靠猜）：
   - 用真实工具/二进制/最小脚本复现（例：`riscv32-elf-xmaker.exe -b <缺失输入文件>` 复现 stdin 阻塞）。
   - 对照 Code::Blocks 源码（`codeblocks-src/`）确认预期语义；记录「文件:行号」。
   - 看日志/输出通道/调试日志（VS Code：`debug-logs/<sessionId>/main.jsonl`；本项目：输出通道、`.cb-tools/` 报告）。
2. **收敛根因**：把机制写成一句话（例：「后续工具调用 `system("pause")`，而子进程 stdin 是父进程持有、从不关闭的管道」）；排除其他假设（写清排除依据）。
3. **最小修复**：
   - 优先改根因所在层（`src/build/scriptRunner.ts` 的 `spawn` 配置等），不修补表象。
   - 检查所有同类调用点（grep 全仓），避免只修一处。
   - 保持既有语义（`plainCbLog`、超时、错误码、契约）。
4. **回归测试**：
   - 在既有 `tests/test-*.js` 追加聚焦小节（`check(...)` 断言），或新建 `tests/test-<kebab>.js`。
   - 同时覆盖「修复前失败/修复后通过」的边界与防误伤（普通/上下文行、取消、预算）。
   - 运行最小定向测试 + `npm.cmd run compile`；必要时全量 unit / contract / e2e。
5. **沉淀**：按 `experience-capture` skill 写/合并 `docs/dev/experience/EXP-*.md`（根因、可复用规则）；涉及决策写入 `docs/dev/decisions.md`。
6. **汇报**：现象 → 一句话根因 → 修复文件/符号 → 验证命令与结果 → 经验条目 ID。

## 反例

- 只改测试期望让 CI 变绿，不修根因。
- 没复现就猜「编译器卡死」；实际是子进程 stdin / 后台进程 / 编码问题。
- 修复后不跑定向测试就声称完成；忘记检查其他调用点。
- 把真实工程路径/宏名写进经验卡（D6 会拦截）。
