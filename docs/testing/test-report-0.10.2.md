# 测试执行报告（0.10.2 · 滚动更新）

> 生成时间：2026-12-01 ｜ 执行环境：Windows 11 x64 ｜ Node v24.22.3 ｜ w64devkit GCC 16.2 / GDB 18.1
> 方案见 [测试方案](./strategy.md)；覆盖台账见 [测试覆盖矩阵](./coverage-matrix.md)；性能数据见 [性能基准](./performance-baseline.md)。
> 本版发布说明见 [release/0.10.2.md](../release/0.10.2.md)；上一版报告见 [0.10.1 测试报告（归档）](./archive/test-report-0.10.1-archive.md)。

## 1. 分层结果

| 层 | 命令 | 本轮结果 | 说明 |
|----|------|----------|------|
| L-1 契约 | `npm run test:contract` | **3/3** | 契约 44 项 + 文档一致性 6 项 + 设置契约 795 断言 |
| 无头层（unit） | `npm test` | **TOTAL=239 FAIL=0 SKIP=1** | SKIP=`tests/test-writer.js`；新增 `test-search-exclude-migration`，`test-watcher-exclude` 扩至 **80** 断言 |
| L1 端到端 | `npm run test:e2e` | **7/7** | 沿用 0.10.0（本版只改排除项写入与迁移，不进入构建/调试链路） |
| L3 视觉 | `npm run test:visual` | **26/26** | 沿用 0.10.0（未改 UI） |
| L4 性能 | `npm run test:perf` | **13/13** | 沿用 0.10.0（`files.watcherExclude` 写入路径与内容未变） |
| L5 打包 | `npm run test:pack` | **1/1（17 断言）** | VSIX 0.10.2 打包 / 安装冒烟（含 Agent Skill） |
| 产物 | `npm run compile` / `bundle` / `bundle:search` / `bundle:agent` | 通过 | tsc + esbuild 无告警 |
| L2 宿主 | `npm run test:host` | **1/1（40 用例）** | 真实 VS Code 1.102.0 宿主；40 pass / 0 fail / 0 skip |

### 1.1 搜索排除项迁移专项（本版重点）

| 用例 | 结果 | 覆盖点 |
|---|---|---|
| `test-search-exclude-migration` | **11 pass** | 旧版 7 条成对条目被清理、用户条目保留、写入集合 ⊆ 原有键（只删不加）、`files.watcherExclude` 零改写、`globalState` 门控、通知含示例、二次激活零写入、单边条目不动 |
| `test-watcher-exclude` | **80 pass** | 旧版形状判定（含拒绝名单）、成对识别、删除语义（只删 `true` / 删空 → `undefined` / 纯函数）、`EXCLUDE_SETTING_KEYS` 已移除、7 个构建/清理入口、迁移时序（工程检测前 + 打开后静默补一轮）、诊断命令注册 |
| `test-i18n-dict` | **11 pass** | 新增/变更文案全部有中文词条，无孤儿键 |
| `test-settings-coverage` | **104 pass** | 设置读点与编译产物接线未被本次重构破坏 |

### 1.2 既有基线（0.10.1 / 0.10.0，沿用）

| 用例 | 结果 | 覆盖点 |
|---|---|---|
| `test-clangd-external-refresh` | **57 pass** | 外部改动去抖刷新、本地保存宽限、焦点节流、配置变化重启 |
| `test-clangd-startup-restore` | **6 pass** | 启动恢复期间仅配置变化跳过重启（夹具目录已脱敏为 `proj-a` / `proj-b`） |
| `test-agent-history` | **51 pass** | 写目标解析、快照、冲突保护、保留策略、审计脱敏 |
| `test-agent-policy` | **42 pass** | 只读白名单、脚本总闸 |
| `host/suite/agent.tests.js` | **37 pass** | 真实宿主 11 个 LM Tools |

## 2. 覆盖台账

| 契约项 | 总数 | 已覆盖 | 覆盖率 |
|--------|------|--------|--------|
| 命令 | 142 | 142 | 100% |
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
| 主题 | 0.10.2：内置搜索不再被自动写入的构建产物排除项隐藏（`search.exclude` 只删不加 + 旧数据一次性迁移） |
| 代码 | `src/build/watcherExclude.ts` 新增 `asExcludePatterns` / `isLegacyAutoGlob` / `pairedLegacySearchGlobs` / `removeExcludePatterns`；`src/extension.ts` 用 `applyWatcherExcludes` 取代双键写入，新增 `runSearchExcludeCleanup` / `cleanupLegacySearchExcludes` / `restoreExcludeRemovals` / `checkSearchExclusions` 与命令 `codeblocks.checkSearchExclusions` |
| 新增断言 | `test-search-exclude-migration` **11**；`test-watcher-exclude` 79→**80**；命令 141→142 |
| 行为变化 | 扩展**不再向 `search.exclude` 追加任何条目**；旧版写入的条目在升级后自动清理一次（可撤销）；新增诊断命令；`files.watcherExclude` 宽 glob 与 7 个构建/清理入口保持不变（rg 风暴防护无回退） |
| 文档 | 更新 settings / usage / README / CHANGELOG / decisions（D-22）/ 覆盖矩阵 / 本报告；新增 `docs/release/0.10.2.md` 与发布页；移除文档与测试夹具中的真实工程与目录描述 |
| 0.10.1 基线 | clangd 外部改动刷新内容见 [0.10.1 测试报告（归档）](./archive/test-report-0.10.1-archive.md) |

## 4. 缺陷与处置

| # | 来源 | 问题 | 处置 |
|---|---|---|---|
| D-22 | 用户报告（内置搜索） | 用户级 `search.exclude` 被写入产物 glob，所有工作区的 `Output/bin/map.txt`、生成头文件搜不到 | 只写 `files.watcherExclude`；旧条目成对识别后一次性清理（可撤销）；新增 `codeblocks.checkSearchExclusions` |

## 5. 结论

- 全部自动化层通过（contract 3/3、unit 239/0/1、pack 17 断言）；搜索排除项相关回归共 **91** 断言覆盖写入、迁移与诊断三条路径。
- 构建期监视防护未变化：`files.watcherExclude` 在测试中确认零改写，7 个构建/清理入口仍先行排除。
