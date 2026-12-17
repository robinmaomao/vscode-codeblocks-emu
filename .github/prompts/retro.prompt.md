---
description: "复盘本轮对话与工作区改动，把可复用经验沉淀到 docs/dev/experience 并同步进度/决策文档。Use when the user asks to 复盘/retro/记录经验, or at the end of a round before finishing."
argument-hint: "可选：本轮主题/重点"
agent: "agent"
---

按 `.github/skills/experience-capture/SKILL.md` 完成本轮经验收口：

1. 查看 `git status --short` 与 `git diff --stat`（必要时 `git diff`），归纳本轮改了哪些文件、解决了什么问题。
2. 读取 `docs/dev/experience/INDEX.md` 与相关 `EXP-*.md`，判断是**合并到已有条目**还是**新建条目**。
3. 新建条目用：
   ```powershell
   npm.cmd run ai:experience -- new <kebab-slug> --title "一句话标题" --category <build|clangd|project-io|ui|debug|tests-ci|release|workflow> --tags a,b
   ```
4. 填写六段（现象 / 根因 / 修复 / 验证 / 可复用规则 / 相关），把 `（待补充）` 全部替换；按 `docs/README.md`「敏感信息约定」脱敏（占位符 `demo_config.h`、`demo_unit.c`、`FEATURE_X`、`D:\work\demo-workspace`）。
5. 运行：
   ```powershell
   npm.cmd run ai:experience -- index
   npm.cmd run ai:experience -- check
   ```
   两条都要通过。
6. 如涉及进度/决策，更新 `docs/dev/progress.md` 或 `docs/dev/decisions.md`（新决策用下一个 D 编号，当前最大 D-29）。
7. 汇报：经验条目 ID/文件（或 skip 原因）、验证命令与结果。若本轮确属 trivial，运行 `npm.cmd run ai:experience -- skip --reason "原因"` 并在汇报里说明。

不要修改 `.github/hooks/ai-experience.json` 或校验脚本以绕过检查；不要提交/推送（除非用户明确要求）。
