# AI 开发工作流（工作区级）

> 目标：用 AI 提效开发本扩展，并在**每轮对话结束后自动沉淀经验**（`docs/dev/experience/`），供后续轮次直接借鉴。
> 边界：全部是仓库内的工作区资产（`.github/**`、`tools/ai/**`、`docs/dev/experience/**`），**不修改扩展运行时**、不改变 VSIX 内容（`.vscodeignore` 已排除 `.github/**` 与 `tools/**`）；不升版本号、不发 Marketplace。

## 1. 资产地图

| 层 | 位置 | 作用 | 触发 |
|----|------|------|------|
| 常驻指令 | [.github/copilot-instructions.md](../../.github/copilot-instructions.md) | 项目速览、构建/验证命令、硬约定、每轮收口规则 | 每个会话自动加载 |
| 路径级 instructions | `.github/instructions/*.instructions.md` | `build-engine`、`clangd-tools`、`docs-release`、`tests-ci`、`agent-api` 五个领域的护栏 | 按 `applyTo` / description 匹配 |
| Skills | `.github/skills/*/SKILL.md` | `experience-capture`（收口）、`cb-porting`（CB 移植）、`root-cause-triage`（根因排查）、`release-workflow`（发版） | `/` 斜杠或模型按描述加载 |
| Prompts | `.github/prompts/*.prompt.md` | `/retro`、`/release`、`/triage-ci`、`/port-cb` 单任务入口 | 用户斜杠调用 |
| Agents | `.github/agents/*.agent.md` | `code-review`、`test-triage`、`experience-curator` 角色化子代理 | Agent 选择器 / 子代理委派 |
| Hooks | [.github/hooks/ai-experience.json](../../.github/hooks/ai-experience.json) + `tools/ai/hooks/*.js` | 确定性归档、经验库校验、阻断补写、经验注入 | 会话 / 轮次生命周期 |
| 经验库 | [docs/dev/experience/README.md](./experience/README.md)（`INDEX.md` + `EXP-*.md`） | 跨版本「现象 → 根因 → 修复 → 验证 → 可复用规则」经验卡 | `sessionStart` 注入 + 人工/AI 查阅 |
| 经验 CLI | [tools/ai/experience.js](../../tools/ai/experience.js)（共享核心 `tools/ai/lib/core.js`） | `new` / `index` / `check` / `skip` / `status` | `npm run ai:experience -- <cmd>` |

## 2. 生命周期

```mermaid
sequenceDiagram
  participant U as 用户
  participant VS as VS Code Copilot
  participant H as Agent hooks（tools/ai/hooks）
  participant R as 仓库（docs/dev/experience）
  participant L as 本机归档（.cb-tools/ai-sessions）

  U->>VS: 新会话
  VS->>H: sessionStart
  H-->>VS: hookSpecificOutput.additionalContext（INDEX 最近 8 条 + 收口提醒）
  U->>VS: 提问
  VS->>H: userPromptSubmitted
  H->>L: state/<sessionId>.json（prompt 摘要、git HEAD/status、EXP 哈希快照）
  VS->>VS: 按 instructions / skills 改代码、跑测试
  VS->>R: 结束前新增/合并 EXP-*.md + index + check
  VS->>H: agentStop
  H->>L: archive/<date>/<time>-<sid>.json（+ transcript ≤5MB）
  alt 有业务改动 且 EXP-*.md 未新增/修改（或 check 失败）
    H-->>VS: decision=block + reason（exact 命令）
    VS->>R: 补写经验条目 → index → check
  else 已更新且通过 / 无业务改动 / skip / stop_hook_active / 达阻断上限
    H-->>VS: {}
  end
```

## 3. Hook 契约（VS Code 1.151 Agent hooks Preview）

- 配置：`.github/hooks/ai-experience.json`，`version: 1`，事件键用 camelCase（`sessionStart` / `userPromptSubmitted` / `agentStop`，VS Code 内部映射为 `SessionStart` / `UserPromptSubmit` / `Stop`）；命令 `node tools/ai/hooks/<script>.js`，`timeoutSec: 20`，默认工作目录为仓库根。
- 输入（stdin JSON，VS Code snake_case；脚本同时兼容 camelCase）：`session_id`、`timestamp`、`cwd`、`prompt`（仅 prompt 事件）、`transcript_path`、`stop_hook_active`、`hook_event_name`。
- 输出（stdout 仅一个 JSON 对象，**永远 exit 0**）：
  - `Stop` 阻断：`{"hookSpecificOutput":{"hookEventName":"Stop","decision":"block","reason":"..."}}`
  - `SessionStart` 注入：`{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"..."}}`
  - 其余：`{}`。任何异常都降级为 `{}`（Stop hook 的报错会被 VS Code 当作阻断原因，故脚本最外层 try/catch）。
- 判定顺序（`tools/ai/hooks/round-stop.js`）：
  1. `AI_EXPERIENCE_HOOKS=off` 或 `.cb-tools/ai-sessions/disabled` 存在 → 放行（`disabled`，不归档）。
  2. 无 baseline（`userPromptSubmitted` 未触发/首次）→ 以当前状态初始化并放行（`no-baseline`）。
  3. `stop_hook_active === true` → 放行（`stop-hook-active`，防死循环）。
  4. 当前会话存在 `skip.json` → 消费并放行（`skipped`）。
  5. 无 git 或本轮无业务改动（排除 `docs/dev/experience/**` 与 `.cb-tools/**`）→ 放行（`no-git` / `no-change`）。
  6. 有业务改动且 `EXP-*.md` 未新增/修改 → 阻断（`blocked`，reason 列改动文件 + exact 命令）。
  7. `EXP-*.md` 已新增/修改但 `check` 未通过 → 阻断并附校验错误（`blocked-invalid`）。
  8. 已更新且校验通过 → 放行（`updated`）。
  9. 同一轮最多阻断 2 次（`blockedCount`），之后强制放行（`max-blocks`）。
- 经验「已更新」判定：`userPromptSubmitted` 时快照 `docs/dev/experience/EXP-*.md` 逐文件 SHA-1；`agentStop` 时任一 EXP 文件新增或哈希变化才算更新（只改 `README.md` / `INDEX.md` 不算）。

## 4. 本地归档（不入库）

```
.cb-tools/ai-sessions/            # 已在 .gitignore；可能含真实路径，仅本机保留
  current.json                    # 最近一轮的 sessionId（供 skip 使用）
  skip.json                       # skip 标记（由 npm run ai:experience -- skip --reason 写入）
  state/<sessionId>.json          # 本轮基线（prompt 摘要、git HEAD/status、EXP 哈希快照、blockedCount）
  archive/<YYYY-MM-DD>/<HHmmss>-<sid>.json           # 每轮归档（outcome、改动文件、diffStat 等）
  archive/<YYYY-MM-DD>/<HHmmss>-<sid>.transcript.jsonl  # 可选：transcript ≤ 5 MB 才复制
  INDEX.md                        # 本地归档索引
```

- 归档保留 90 天（`round-stop` 自动清理更早日期目录）。
- 原始 transcript、含真实路径/工程名的内容只留在本机；入库经验条目必须脱敏（CLI `check` 与契约 D6 双重扫描）。

## 5. 日常用法

| 场景 | 做法 |
|------|------|
| 普通开发轮次 | 正常提需求；结束前按 `experience-capture` 写/合并 `EXP-*.md` 并 `index`/`check`；被 hook block 时按 reason 补写 |
| 手动复盘 | 输入 `/retro`（`retro.prompt.md`） |
| 只读问答/机械调整 | `npm.cmd run ai:experience -- skip --reason "只读问答"` |
| 发版 | `/release 0.10.6` 或按 `release-workflow` skill 清单执行 |
| CI 失败 | `/triage-ci <run-id>` 或 `gh run view <run-id> --log-failed` 后按 `root-cause-triage` 排查 |
| CB 行为移植 | `/port-cb <行为/源文件>` 或按 `cb-porting` skill |
| 代码评审 / 排障 / 整理经验 | 在 Agent 选择器切换 `Code Review (read-only)` / `Test Triage` / `Experience Curator` |

## 6. 命令速查

```powershell
npm.cmd run ai:experience -- status
npm.cmd run ai:experience -- new <slug> --title "一句话标题" --category build --tags a,b
npm.cmd run ai:experience -- index
npm.cmd run ai:experience -- check        # 等价 npm.cmd run ai:experience:check
npm.cmd run ai:experience -- skip --reason "原因"
```

## 7. 禁用与排障

- **关闭 hooks**：VS Code 设置 `"chat.useHooks": false`（工作区已显式设为 `true`）；或环境变量 `AI_EXPERIENCE_HOOKS=off`；或创建 `.cb-tools/ai-sessions/disabled` 文件。
- **确认是否触发**：VS Code 输出通道 `GitHub Copilot Chat Hooks`；或查看 `.cb-tools/ai-sessions/INDEX.md` 是否新增行；或看 `debug-logs/<sessionId>/main.jsonl`。
- **前置条件**：VS Code 1.151+（Agent hooks 为 Preview，`chat.useHooks` 默认开启）且工作区受信任；旧版 VS Code 不会加载 hooks，此时用 `/retro` 手动执行同样流程。
- **手动模拟 hook**（PowerShell）：
  ```powershell
  '{"session_id":"manual-test","prompt":"demo"}' | node tools/ai/hooks/round-start.js
  '{"session_id":"manual-test","stop_hook_active":false}' | node tools/ai/hooks/round-stop.js
  node tools/ai/hooks/session-start.js
  ```
- **常见 `check` 报错**：缺章节/占位符未替换、`category` 非法、`tags` 为空、`INDEX.md` 不同步、相对链接不存在、敏感标识（按提示改占位符）。

## 8. 测试与维护

- 单测：`node tests/run-all.js --group unit --filter ai-experience`（`tests/test-ai-experience.js` 覆盖 CLI 与三个 hook 的正常/阻断/放行/非法输入/无 git/skip/次数上限分支，以及 hooks 配置与 `.github/**` frontmatter 守卫）。
- 契约：`npm.cmd run test:contract`（D4 链接、D6 隐私、D3 命令存在性；新增 npm 脚本 `ai:experience` / `ai:experience:check` 已在 `package.json` 声明）。
- 修改 hook 协议或经验模板时同步：`.github/hooks/ai-experience.json`、`tools/ai/**`、`docs/dev/experience/README.md`、`tests/test-ai-experience.js`、本文件。
