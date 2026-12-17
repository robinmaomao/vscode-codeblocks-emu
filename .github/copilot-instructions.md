# Originium IDE for Code::Blocks — AI 开发指引

> 本文件是本仓库的常驻 AI 指令（`.github/copilot-instructions.md`）。配套：路径级 `.github/instructions/*.instructions.md`、Skills `.github/skills/*/SKILL.md`、Prompts `.github/prompts/*.prompt.md`、Agents `.github/agents/*.agent.md`、Hooks `.github/hooks/ai-experience.json`。全貌与排障见 `docs/dev/ai-workflow.md`。

## 项目速览

Originium IDE for Code::Blocks 是 Code::Blocks 25.03 核心功能到 VS Code 的原生移植（TypeScript，扩展 ID `robinmaomao.originium-ide`），直接驱动 GCC/GDB，不是 `.cbp` → `tasks.json` 的桥接。

| 路径 | 内容 |
|------|------|
| `src/build/` | 构建内核：`buildEngine.ts`（编译/链接/脚本/诊断管线）、`buildProject.ts`（UI/CLI/MCP 共用）、`scriptRunner.ts`、`outputParser.ts`、`cbChannel.ts`、`diagnosticPath.ts` |
| `src/model/` | `.cbp` / `.workspace` 解析与写入：`parser.ts`、`projectWriter.ts`、`xml.ts`、`xmlText.ts`、`projectTextFile.ts` |
| `src/tools/` | `clangd*.ts`（配置/宏上下文/导航/重启）、编译器/调试器等工具 |
| `src/api/`、`src/lm/`、`src/chat/`、`src/mcp/`、`src/agent/`、`src/cli/` | Agent 控制面：`toolRegistry.ts`、LM Tools、`@codeblocks`、MCP server、`cb-cli`、变更审计/撤销 |
| `src/extension.ts`、`src/features/`、`src/ui/`、`src/i18n/`、`package.nls*.json` | 激活入口、命令拆分、WebView/面板、双语文案 |
| `tests/` | 分层测试：`run-all.js`；`tests/test-*.js`（unit）、`tests/contract/test-*.js`、`tests/e2e/`、`tests/pack/`、`tests/visual/`、`tests/perf/`、`tests/host/` |
| `docs/` | `guide/` 用户文档、`dev/` 开发文档（含 `experience/` 经验库）、`testing/`、`release/` |
| `codeblocks-src/` | Code::Blocks 25.03 源码，只读对齐依据（已 gitignore，仅本地参考，不要修改或提交） |
| `skills/codeblocks-project/SKILL.md` | 随扩展 VSIX 发布的终端用户 Skill（操作 `.cbp` 工程）；与 `.github/skills/` 开发用 Skills 无关 |
| `tools/ai/`、`.github/hooks/` | AI 开发工作流：经验 CLI 与 Agent hooks（不进入 VSIX） |

## 构建与验证命令

Windows + PowerShell 下统一用 `npm.cmd`（直接 `npm` 可能命中 PowerShell 脚本策略）：

```powershell
npm.cmd run compile                                  # tsc → dist/
node tests/run-all.js --group unit --filter <子串>    # 定向单测（按脚本名过滤，如 script / build / clangd）
npm.cmd test                                         # compile + 全量 unit
npm.cmd run test:contract                            # L-1 契约：test-contract + doc-consistency + settings-contract
npm.cmd run test:pack                                # L5：VSIX 打包/隔离安装冒烟
node tests/run-all.js --group e2e --filter e2e-build # 真实工具链构建 E2E（需要 gcc/gdb）
npm.cmd run coverage:matrix                          # 重新生成 docs/testing/coverage-matrix.md
node tests/contract/gen-release-notes.js --check     # 校验 docs/release/pages/*.md 格式
npm.cmd run ai:experience -- check                   # 校验 docs/dev/experience/ 经验库
npm.cmd run package                                  # 生成 originium-ide-<version>.vsix
code.cmd --install-extension originium-ide-<version>.vsix --force
```

- 改代码后至少跑**覆盖该改动的最小定向测试 + `npm.cmd run compile`**；不要只声称「应该没问题」。交付说明写清跑了什么、结果如何。
- 不要用 `npm test` 之外的方式绕过 `pretest` 的编译步骤；测试加载的是 `dist/`，改了 `src/` 先 `compile`。
- 全量 unit 约 246 个脚本；CI 还跑 `test:pack` 与真实工具链 `e2e`，Release 工作流额外跑 `vsce publish`。

## 工作方式（硬约定）

- **先理解再动手**：非平凡改动先进入计划模式（分析 → 方案 → 用户确认 → 实施）；复杂任务先读 `docs/dev/progress.md`、`docs/dev/decisions.md`、`docs/dev/backlog.md`、`docs/dev/cb-porting-lessons.md`、`docs/dev/experience/INDEX.md` 与 `docs/guide/alignment.md`。
- **对齐 Code::Blocks**：行为以 `codeblocks-src/`（CB 25.03）为准；有意保留的差异必须写进 `docs/guide/alignment.md`（必要时在 `docs/dev/decisions.md` 增加 D-xx）。不要修改 `codeblocks-src/`。
- **不擅自提交/发布**：未经用户明确确认，不做 `git add/commit/push/tag`、不发布 Marketplace、不改版本号或发布说明。
- **双语文案**：用户可见文案走 `i18n.t()` / `logT()`；`package.nls.json` 与 `package.nls.zh-cn.json` 键集合一致、英文文件不得出现中文（契约 H1–H4）。改 WebView 必跑 `test-html-syntax.js`、`test-webview-panels.js`、`test-i18n-webview.js`。
- **测试约定**：优先在既有测试文件补聚焦用例；新测试命名 `tests/test-*.js` 自动进入 unit；用 `N pass, M fail` 摘要 + 非 0 退出码；用 `Module._load` stub `vscode`、临时目录、不写仓库夹具、不写真实个人路径/真实工程标识。
- **文档约定**：中文为主，面向用户的 `.md` 配 `.en.md`；相对链接必须可解析（D4）；敏感信息用占位符 `demo_config.h` / `demo_unit.c` / `demo_app.c` / `FEATURE_X` / `D:\work\demo-workspace`（D6）；版本标记同步见 `docs/README.md`「维护约定」；历史归档只做脱敏与链接修正，不改写历史结论。

## 每轮收口：经验必须沉淀（强制）

每轮对话结束前（除非本轮被明确限定为只读问答且无新知识）：

1. 判断本轮是否有可复用经验（新根因 / 反直觉修复 / 检查清单 / 踩坑 / 流程改进）。
2. 有 → 按 `.github/skills/experience-capture/SKILL.md` 在 `docs/dev/experience/` **新增或合并** `EXP-*.md`（六段：现象 / 根因 / 修复 / 验证 / 可复用规则 / 相关；脱敏），然后运行：
   ```powershell
   npm.cmd run ai:experience -- new <slug> --title "一句话标题" --category <build|clangd|project-io|ui|debug|tests-ci|release|workflow>
   npm.cmd run ai:experience -- index
   npm.cmd run ai:experience -- check
   ```
3. 确属 trivial（纯格式、机械调整、只读问答）→ 运行：
   ```powershell
   npm.cmd run ai:experience -- skip --reason "原因"
   ```
4. 涉及进度/决策时同步更新 `docs/dev/progress.md` / `docs/dev/decisions.md`（新决策用下一个 D 编号，当前最大 D-29）。
5. 交付说明包含：改动摘要、验证命令与结果、经验条目 ID（或 skip 原因）。

> 自动化：`.github/hooks/ai-experience.json` 的 `agentStop` 会在「本轮改了仓库文件但未新增/修改 `EXP-*.md`（或校验未通过）」时返回 `decision=block` 并给出上述 exact 命令；`sessionStart` 会注入 `docs/dev/experience/INDEX.md` 最近条目。`stop_hook_active=true` 时放行、同轮最多阻断 2 次；被 block 时按提示补写即可。禁用：`AI_EXPERIENCE_HOOKS=off` 或 `.cb-tools/ai-sessions/disabled`。
