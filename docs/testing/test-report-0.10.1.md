# 测试执行报告（0.10.1 · 滚动更新）

> 生成时间：2026-11-30 ｜ 执行环境：Windows 11 x64 ｜ Node v24.22.3 ｜ w64devkit GCC 16.2 / GDB 18.1
> 方案见 [测试方案](./strategy.md)；覆盖台账见 [测试覆盖矩阵](./coverage-matrix.md)；性能数据见 [性能基准](./performance-baseline.md)。
> 本版发布说明见 [release/0.10.1.md](../release/0.10.1.md)；上一版报告见 [0.10.0 测试报告（归档）](./archive/test-report-0.10.0-archive.md)。

## 1. 分层结果

| 层 | 命令 | 本轮结果 | 说明 |
|----|------|----------|------|
| L-1 契约 | `npm run test:contract` | **3/3** | 契约 44 项 + 文档一致性 6 项 + 设置契约 795 断言 |
| 无头层（unit） | `npm test` | **TOTAL=238 FAIL=0 SKIP=1** | SKIP=`tests/test-writer.js`；新增 `test-clangd-external-refresh` **54** 断言 |
| L1 端到端 | `npm run test:e2e` | **7/7** | 沿用 0.10.0（本版仅改 clangd 刷新与文档）：边界 39 pass / 2 skip、构建矩阵 48、ccache 21、CLI 构建 7、CLI 调试 8、调试 141 pass / 1 skip、链接期诊断 9、工具链 42 pass / 2 skip |
| L3 视觉 | `npm run test:visual` | **26/26** | 沿用 0.10.0（未改 UI）：dark/light 各一套 |
| L4 性能 | `npm run test:perf` | **13/13** | 沿用 0.10.0（未进入构建热路径）：13 项微基准 + 真实构建；0 warn / 0 fail |
| L5 打包 | `npm run test:pack` | **1/1（17 断言）** | VSIX 0.10.1 打包 / 安装冒烟（含 Agent Skill） |
| 产物 | `npm run compile` / `bundle` / `bundle:search` / `bundle:agent` | 通过 | tsc + esbuild 无告警 |
| L2 宿主 | `npm run test:host` | **1/1（40 用例）** | 真实 VS Code 1.102.0 宿主；40 pass / 0 fail / 0 skip |

### 1.1 clangd 外部改动刷新专项（本版重点）

| 用例 | 结果 | 覆盖点 |
|---|---|---|
| `test-clangd-external-refresh` | **57 pass** | 扩展名判定、刷新真值表、保存宽限、去抖合并、焦点节流、日志开关、watcher 注册/释放、`.clangd` 变化触发重启、`restartOnConfigChange=false` 不重启、同步抛错/异步拒绝不产生未处理异常 |
| `test-clangd-restart-decision` | **21 pass** | 重启判定真值表、执行层留痕、有限重试、配置重启判定 |
| `test-clangd-restart` | **29 pass** | 去抖 / 最小间隔 / 单飞 / 尾随补跑 |
| `test-clangd-startup-restore` | **6 pass** | 启动恢复期间仅配置变化跳过重启 |
| clangd 23.1.3 实测 | 通过 | 外部改头文件 + `didChangeWatchedFiles` 无新诊断；`didSave` 后刷新；写 `.clangd` 后立即/大于 5s 的 `didSave` 均无新诊断，重启后生效 |
| 构建期行为 | 通过 | 构建中外部改动只登记，结束补跑一次；重启请求同样延迟且合并 |

### 1.2 Agent 变更历史基线（0.10.0，沿用）

| 用例 | 结果 | 覆盖点 |
|---|---|---|
| `test-agent-history` | **51 pass** | 写目标解析、dryRun 不快照、`.cbp` / `.workspace` 快照、latest-per-file、冲突/缺失/损坏、保留条数/保留期、写前错误不误记、审计脱敏、只读拒绝审计、索引篡改防护、索引损坏恢复 |
| `host/suite/agent-history.tests.js` | **2 pass** | 真实 `project_edit` → 工作区历史 → 字节级撤销；两个历史命令已注册 |
| `test-chat-participant` | **14 pass** | `/history` `/undo` 解析（含既有命令） |
| `test-agent-skill` | **14 pass** | chatSkills 路径、安装命令、覆盖保护 |
| `test-lm-tool-confirmation` | **11 pass** | 既有写入/运行/调试/导出确认 |
| `test-agent-policy` | **42 pass** | 只读白名单、总闸、`allowScripts` 总闸 |
| `host/suite/agent.tests.js` | **37 pass** | 真实宿主 11 个 LM Tools、取消、摘要、调试桥 |

## 2. 覆盖台账

| 契约项 | 总数 | 已覆盖 | 覆盖率 |
|--------|------|--------|--------|
| 命令 | 141 | 141 | 100% |
| 视图 | 6 | 6 | 100% |
| 设置项 | 99 | 99 | 100% |
| 快捷键 | 34 | 34 | 100% |
| 语言/语法 | 6 | 6 | 100% |
| DAP 能力 | 30 | 30 | 100% |

> 完整清单见 [测试覆盖矩阵](./coverage-matrix.md)（`npm run coverage:matrix` 生成）。
> 命令缺口 0 个，设置缺口 0 个。

## 3. 本版变更与回归范围

| 项 | 说明 |
|---|---|
| 主题 | 0.10.1：clangd 外部改动诊断刷新（外部改写 / 窗口焦点兜底 / 配置变化重启） |
| 代码 | 新增 `src/tools/clangdExternalRefresh.ts`（扩展名判定 / 刷新真值表 / 本地保存宽限 / 去抖合并）；修改 `src/extension.ts`（watcher 生命周期、`didSave` 刷新、焦点兜底、配置 watcher、构建期延迟、错误路径）、`src/tools/clangdRestart.ts`（配置重启判定）、`package.json` / NLS / i18n / 菜单 |
| 新增断言 | `test-clangd-external-refresh` **57**（刷新真值表、去抖、保存宽限、焦点节流、日志开关、watcher 注册/释放、配置重启、错误路径）；设置结构/契约 96→99；命令 140→141 |
| 行为变化 | 新增 `codeblocks.clangd.refreshOnExternalChange` / `restartOnConfigChange`（默认均 `true`）、`codeblocks.clangd.logExternalRefresh`（默认 `false`，只控制焦点兜底日志）与命令 `codeblocks.refreshClangdDiagnostics`；配置实际写入后重启 clangd（启动恢复期间跳过）；构建中刷新/重启只登记，结束补跑一次 |
| 文档 | 更新 settings / usage / README / settings 计数 / 覆盖矩阵 / 本报告；新增 `docs/release/0.10.1.md` 与发布页 |
| 0.10.0 基线 | Agent 变更审计/撤销与更名内容见 [0.10.0 测试报告（归档）](./archive/test-report-0.10.0-archive.md) |

## 4. 缺陷与处置

| # | 来源 | 问题 | 处置 |
|---|------|------|------|
| 1 | 实测 | clangd 收到 `workspace/didChangeWatchedFiles` 不会重跑已打开文件诊断；vscode-clangd 也不注册源文件 watcher | C/C++ 文件 watcher → 一次 `textDocument/didSave`（`onDocumentDidSave` → `reparseOpenFilesIfNeeded`） |
| 2 | 实测 | 配置写入后诊断不刷新：clangd 不监听 `.clangd` / `config.yaml`，内容未变时 `didSave` 复用 preamble/AST | 配置实际变化 / 外部编辑 `.clangd` → 合并重启（`restartOnConfigChange`）；启动恢复期间跳过 |
| 3 | 复查 | watcher 错误路径可能产生未处理拒绝（扩展停用后输出通道已销毁） | `sendClangdReparse` 捕获同步抛错，异步失败走带 try/catch 的日志 helper |
| 4 | 复查 | 递归 watcher 常驻；Linux 大小写敏感导致 `.CPP/.HPP` 漏事件 | 按「扩展已安装 + 开关」动态创建/销毁；watch glob 显式包含大写变体 |
| 5 | 复查 | 只按 `visibleTextEditors` 判断打开文件会漏掉后台/不可见标签 | 刷新判定改用 `workspace.textDocuments` |
| 6 | 复查 | 扩展自身写 `config.yaml` 会触发自己的 watcher，形成重复重启 | 记录自写时间，2s 宽限内忽略 |
| 7 | 并发 | 构建与 clangd 整库重索引同时跑会拉高 CPU 峰值 | 构建中刷新/重启只登记，`flushPendingClangdRestart` 结束补跑；重启合并器单飞 + 5s 最小间隔 |
| 8 | 上游 | 后台索引不监听外部改动，跳转/符号可能陈旧 | 文档明确说明；需要时手动重启 clangd |
