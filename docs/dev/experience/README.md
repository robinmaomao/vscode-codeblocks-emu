# 开发经验库（Experience Base）

> 跨版本复用的「现象 → 根因 → 修复 → 验证 → 可复用规则」经验卡。**每轮对话结束前必须收口**：新增或合并条目并重建索引；确属 trivial 的轮次用 `skip` 说明原因。

## 这是什么 / 不是什么

| 文档 | 用途 |
|------|------|
| **本目录 `EXP-*.md`** | 可复用的经验卡：一类问题的根因模式、验证方法、检查清单；每条独立成文件，可被 `INDEX.md` 与 `sessionStart` hook 检索 |
| [progress.md](../progress.md) | 当前进度快照、构建命令、关键踩坑速查（滚动更新） |
| [decisions.md](../decisions.md) | 遗留问题决策清单（D-xx 编号与处置结论） |
| [cb-porting-lessons.md](../cb-porting-lessons.md) | Code::Blocks 对话框移植专题（Build options / Properties） |
| [docs/release/](../../release/00-index.md) | 逐版本发布说明与 GitHub Release 页面（讲「这一版改了什么」） |
| [ai-workflow.md](../ai-workflow.md) | AI 开发工作流：指令 / Skills / Prompts / Agents / Hooks 全貌与排障 |

经验卡讲的是**以后遇到同类问题怎么想、怎么查、怎么防**；发布说明讲的是**这一版交付了什么**。两者互相链接，不重复维护。

## 条目规范

- 文件名：`EXP-NNNN-<kebab-slug>.md`（如 `EXP-0001-pre-build-script-stdin-pause.md`）；ID 四位递增、全局唯一、永不复用。
- frontmatter（必填）：

```yaml
---
id: EXP-0001
title: 一句话标题
date: 2026-12-17
version: 0.10.5
category: build
tags: [pre-build, script, stdin, fail-fast]
---
```

- 允许的 `category`：`build`｜`clangd`｜`project-io`｜`ui`｜`debug`｜`tests-ci`｜`release`｜`workflow`。
- 必备章节（缺一不可、不可留占位符）：
  - `## 现象` —— 用户/日志能看到什么；贴关键日志行（脱敏）。
  - `## 根因` —— 一句话说清机制层面的原因，而不是「代码写错了」。
  - `## 修复` —— 改了哪些文件/符号、为什么这样改；有意差异写清楚。
  - `## 验证` —— 跑了哪些命令/真实工具/断言数，修复前后对比。
  - `## 可复用规则` —— 下次可以直接照做的 3–6 条检查项。
  - `## 相关` —— 发布说明、测试报告、决策编号、提交/PR 等链接。
- **脱敏**（`docs/README.md`「敏感信息约定」与契约 D6）：不写真实工程名/文件名/宏名/个人目录；占位符用 `demo_config.h`、`demo_unit.c`、`demo_app.c`、`FEATURE_X`、`D:\work\demo-workspace`。
- 相对链接必须可解析（契约 D4）；`INDEX.md` 由 CLI 生成，不手工编辑。

## 每轮收口流程（`experience-capture` skill）

1. 判断本轮是否值得沉淀：新根因 / 反直觉修复 / 可复用检查清单 / 踩坑 / 流程改进 → 记录；纯格式、机械重命名、配置微调 → `skip`。
2. 先查 `INDEX.md` 与现有条目：同类问题**合并到已有条目**（更新日期/版本/补充新场景）优于新建重复条目。
3. 新建条目：
   ```powershell
   npm.cmd run ai:experience -- new <slug> --title "一句话标题" --category build --tags a,b
   ```
   会分配下一个 `EXP-NNNN`、写入六段骨架并刷新 `INDEX.md`。
4. 把六段内容写实（把 `（待补充）` 全部替换），做脱敏检查。
5. 重建索引并校验：
   ```powershell
   npm.cmd run ai:experience -- index
   npm.cmd run ai:experience -- check
   ```
6. 必要时同步 `docs/dev/progress.md`（进度/踩坑速查）与 `docs/dev/decisions.md`（新决策 D-xx），并在相关发布说明/决策里链接本条目。
7. 确属 trivial 的轮次（只读问答、格式调整、无新知识）：
   ```powershell
   npm.cmd run ai:experience -- skip --reason "只读问答，无可复用结论"
   ```

## 自动化：hooks 如何强制与归档

仓库级 `.github/hooks/ai-experience.json`（VS Code 1.151+ Agent hooks，Preview，`chat.useHooks` 默认 `true`，需工作区受信任）：

| 事件 | 脚本 | 行为 |
|------|------|------|
| `sessionStart` | `tools/ai/hooks/session-start.js` | 把 `INDEX.md` 最近 8 条经验与收口提醒注入会话上下文 |
| `userPromptSubmitted` | `tools/ai/hooks/round-start.js` | 记录本轮基线：prompt 摘要、git HEAD/status、`EXP-*.md` 逐文件哈希 |
| `agentStop` | `tools/ai/hooks/round-stop.js` | 归档本轮到本机 `.cb-tools/ai-sessions/archive/`；若本轮有业务改动但 `EXP-*.md` 未新增/修改（或校验未通过），返回 `decision=block` 并在 reason 中给出 exact 命令强制补写；同一轮最多阻断 2 次，`stop_hook_active` 直接放行防死循环 |

- 只改 `docs/dev/experience/README.md` 或 `INDEX.md` **不算**更新经验条目（必须新增/修改 `EXP-*.md` 并通过 `check`）。
- 纯问答/分析轮次（无仓库文件改动）只归档、不阻断。
- 禁用：环境变量 `AI_EXPERIENCE_HOOKS=off`、创建 `.cb-tools/ai-sessions/disabled`，或在 VS Code 关闭 `chat.useHooks`。
- 本地归档（`transcript` 等可能含真实路径，**不入库**）：`.cb-tools/ai-sessions/`（已 gitignore）；原始 transcript ≤ 5 MB 才复制，归档保留 90 天。

## 排查

- hook 是否触发：VS Code 输出通道 `GitHub Copilot Chat Hooks`；或查看 `.cb-tools/ai-sessions/INDEX.md` 是否新增记录。
- 手动模拟 hook（PowerShell）：
  ```powershell
  '{"session_id":"manual-test","prompt":"demo"}' | node tools/ai/hooks/round-start.js
  '{"session_id":"manual-test","stop_hook_active":false}' | node tools/ai/hooks/round-stop.js
  node tools/ai/hooks/session-start.js
  ```
- 查看状态：`npm.cmd run ai:experience -- status`。
- hooks 未生效（旧版 VS Code / 未受信任工作区 / 关闭了 `chat.useHooks`）：手动用 `/retro` prompt 或按上面「每轮收口流程」执行，经验库与校验逻辑完全一致。
