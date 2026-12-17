---
name: experience-capture
description: "每轮收口：把本轮开发经验沉淀到 docs/dev/experience（新增/合并 EXP-*.md、重建 INDEX、校验脱敏），或在确属 trivial 时 skip。Use when ending a round after code/doc changes, when the agentStop hook blocks for a missing experience entry, or when the user asks to 复盘/记录经验/沉淀."
argument-hint: "本轮改了什么（可选，默认自动看工作区 diff）"
---

# 经验收口（Experience Capture）

## 何时使用

- 每轮对话**结束前**（有代码/文档/测试/流程改动时）。
- `agentStop` hook 返回 `decision=block`（reason 列出本轮改动文件）时。
- 用户说「复盘」「记录经验」「沉淀一下」「/retro」。

## 判断是否值得沉淀

| 记录 | 跳过（`skip`） |
|------|----------------|
| 新根因、反直觉修复 | 纯格式 / 缩进 / 机械重命名 |
| 可复用的检查清单或排障方法 | 只读问答且无新结论 |
| 踩坑（工具/平台/契约陷阱） | 单纯的依赖版本升级 |
| 流程改进（发版、测试、CI） | 中间过程性编辑（未形成结论） |

先看 `docs/dev/experience/INDEX.md` 与相关条目：**同类问题合并到已有条目**（补日期/版本/新场景）优于新建重复条目。

## 流程

1. 新建条目（自动分配下一个 `EXP-NNNN`、写六段骨架并刷新索引）：
   ```powershell
   npm.cmd run ai:experience -- new <kebab-slug> --title "一句话标题" --category <build|clangd|project-io|ui|debug|tests-ci|release|workflow> --tags tag1,tag2
   ```
   （`--version` 默认取 `package.json` version；`--date` 默认今天。）
2. 填写六段（把 `（待补充）` 全部替换）：
   - `## 现象`：用户看到什么/日志关键行（脱敏）。
   - `## 根因`：机制层面一句话 + 关键细节。
   - `## 修复`：改了哪些文件/符号、为什么这样改、有意差异。
   - `## 验证`：跑过的命令、真实工具对比、断言数；**不能编造未跑的验证**。
   - `## 可复用规则`：3–6 条下次可直接照做的检查项。
   - `## 相关`：发布说明/测试报告/决策编号/其他 EXP 的相对链接（必须存在）。
3. 脱敏：
   - 不写真实工程名/文件名/宏名/个人目录；用 `demo_config.h`、`demo_unit.c`、`demo_app.c`、`FEATURE_X`、`D:\work\demo-workspace`。
   - 禁止词表见 `docs/README.md`「敏感信息约定」与 `tests/contract/test-doc-consistency.js` 的 `PRIVACY_DENY`。
4. 重建索引并校验：
   ```powershell
   npm.cmd run ai:experience -- index
   npm.cmd run ai:experience -- check
   ```
   两条都必须通过；失败时按 `文件:行 + 原因` 修复。
5. 同步其他文档（按需）：
   - `docs/dev/progress.md`：当前进度/关键踩坑速查。
   - `docs/dev/decisions.md`：新决策用下一个 D 编号（当前最大 D-29），写清方案与边界。
   - 发布说明/测试报告：如属于某版本，链接本 EXP。
6. 收尾汇报：写出条目 ID/文件名（或 skip 原因）与验证命令结果。

## 确属 trivial

```powershell
npm.cmd run ai:experience -- skip --reason "只读问答，无可复用结论"
```

`skip` 只为当前会话写标记；`agentStop` 会消费并放行。不要用它逃避有价值的沉淀。

## 被 hook block 之后

1. 读 reason 里的改动文件列表。
2. 若其中确有可复用迁移：按上面流程新建/更新条目。
3. 若确实 trivial：`skip --reason "..."`。
4. 若 `check` 报错：按错误逐项修（常见：缺章节、category 非法、INDEX 不同步、链接不存在、敏感标识）。
5. 同一轮最多阻断 2 次；不要尝试改 `.github/hooks/ai-experience.json` 绕过。

## 反例

- 只写「修了一个 bug」没有根因与可复用规则。
- 把整段对话/大段 diff 贴进条目（应提炼成可检索的结论；原始归档在 `.cb-tools/ai-sessions/`）。
- 写真实项目路径/宏名/内部代号（D6 会拦截）。
- 新建 `EXP-0006` 却忘记 `index`（`check` 会报 INDEX 不同步）。
