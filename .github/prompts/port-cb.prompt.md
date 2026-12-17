---
description: "Code::Blocks 行为移植：定位 codeblocks-src 语义、给出对齐方案与测试点，再按确认实施。Use when the user asks to port/align Code::Blocks behavior."
argument-hint: "Code::Blocks 行为/源文件/函数（如 compilergcc.cpp OnJobEnd）"
agent: "plan"
---

按 `.github/skills/cb-porting/SKILL.md` 处理 Code::Blocks 行为对齐（目标：`$ARGUMENTS`）：

1. 在 `codeblocks-src/` 中检索相关源码与调用链（给出 `文件:行号` 证据）；对照 `docs/guide/alignment.md`、`docs/dev/cb-porting-lessons.md`、`docs/dev/decisions.md` 看是否已有结论/有意差异。
2. 输出分析结论：CB 的语义、边界条件、与扩展当前实现的差异、建议改动点（TS 文件/符号）与测试点。
3. 等待用户确认后再实施（若为 plan 模式则先产出计划）；实施时遵守 `src/build`、`src/tools/clangd*`、`src/api` 等路径级 instructions。
4. 实施后运行最小定向测试 + `npm.cmd run compile`，并按 `experience-capture` 写/合并经验条目，更新 `alignment.md`/`decisions.md`。
5. 汇报：CB 证据、改动摘要、验证结果、经验条目 ID。不要修改 `codeblocks-src/`。
