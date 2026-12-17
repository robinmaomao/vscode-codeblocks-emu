---
name: cb-porting
description: "Code::Blocks 25.03 行为移植：从 codeblocks-src 定位源码语义、对齐实现、补测试、记录有意差异到 alignment/decisions/experience。Use when porting or aligning Code::Blocks behavior (build scripts, compiler flags, project loader, dialogs, debugger, plugins)."
argument-hint: "Code::Blocks 行为/源文件/函数（如 compilergcc.cpp OnJobEnd）"
---

# Code::Blocks 移植工作流

## 何时使用

- 新增/修正与 Code::Blocks 对齐的行为（编译选项、脚本执行、工程文件读写、调试、对话框）。
- 用户说「CB 里是这样」「对齐 Code::Blocks」「移植某个功能」。
- 怀疑扩展与 CB 语义不一致时。

## 流程

1. **定位 CB 源码**：`codeblocks-src/` 是 CB 25.03 本地只读镜像（gitignore）。先找入口再读语义：
   - 编译/链接/脚本：`codeblocks-src/src/plugins/compilergcc/compilergcc.cpp`（`CompilerGCC::OnJobEnd` 约 4005–4029 行、`m_CommandQueue.Clear()`）、`codeblocks-src/src/sdk/pipedprocess.cpp`（`PipedProcess::Launch` → `wxExecute`）。
   - 工程文件：`codeblocks-src/src/plugins/projectimporter/`、`src/sdk/projectloader.cpp`（`ExportTargetAsProject`）、`src/sdk/tinyxml/`。
   - 对话框：`codeblocks-src/src/plugins/compilergcc/` 与 `*.xrc`；既有移植方法见 `docs/dev/cb-porting-lessons.md`。
   - 用 `grep`/`rg` 搜符号与字符串，记录「文件:行号」作为证据。
2. **提取语义**：它什么时候清队列/失败即停/排序/省略默认值/改写扩展名？边界条件（空值、编码、平台差异）是什么？
3. **对齐实现**：在扩展对应模块改动（TS 源码）；保持「有意差异最小化」，不要为了对齐引入 CB 的缺陷（如 `use_console_runner` 丢数据）。
4. **测试**：
   - 定向单测：`node tests/run-all.js --group unit --filter <模块>`
   - 需要真实工具链时：`node tests/run-all.js --group e2e --filter e2e-build` 或用真实编译器/工具做最小复现。
   - 断言要覆盖「对齐点」与「有意差异」。
5. **文档**：
   - 更新 `docs/guide/alignment.md`（对齐依据 / 有意差异）。
   - 必要时在 `docs/dev/decisions.md` 记录 D-xx 决策（当前最大 D-29，新决策用下一个）。
   - 按 `experience-capture` skill 写/更新 `docs/dev/experience/EXP-*.md`（现象/根因/修复/验证/规则）。
6. 汇报：CB 源码证据（文件:行）+ 改动摘要 + 验证结果 + 经验条目 ID。

## 约束

- 不修改 `codeblocks-src/`，不提交它（已 gitignore）。
- 不擅自提交/推送；不绕过 `codeblocks.agent.allowScripts` 与工作区信任。
- 用户可见文案走 `i18n.t()` / `logT()`；新命令/设置要同步 `package.json`、NLS 与契约测试。
