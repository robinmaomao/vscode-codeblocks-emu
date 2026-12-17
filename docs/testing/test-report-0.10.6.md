# 测试执行报告（0.10.6 · 滚动更新）

> 生成时间：2026-12-17 ｜ 执行环境：Windows 11 x64 ｜ Node v24.22.3 ｜ w64devkit GCC 16.2 / GDB 18.1 ｜ clangd 22.1.6
> 方案见 [测试方案](./strategy.md)；覆盖台账见 [测试覆盖矩阵](./coverage-matrix.md)；性能数据见 [性能基准](./performance-baseline.md)。
> 本版发布说明见 [release/0.10.6.md](../release/0.10.6.md)；上一版报告见 [0.10.5 测试报告（归档）](./archive/test-report-0.10.5-archive.md)。

## 1. 分层结果

| 层 | 命令 | 本轮结果 | 说明 |
|----|------|----------|------|
| L-1 契约 | `npm run test:contract` | **3/3** | 契约 44 项 + 文档一致性 7 项 + 设置契约 803 断言 |
| 无头层（unit） | `npm test` | **TOTAL=247 FAIL=0 SKIP=1** | SKIP=`tests/test-writer.js`（手工工具）；clangd 定向 13/13 |
| L5 打包 | `npm run test:pack` | **1/1（17 断言）** | VSIX 0.10.6 内容清单 / 打包 / 隔离安装与卸载 |
| L1 端到端 | `npm run test:e2e -- --filter e2e-build` | **48 pass / 0 fail** | 构建链路定向回归 |
| L3 真实工程 E2E | CI `e2e` 作业 | 随 CI 运行 | 依赖 runner 上的 MinGW 工具链；缺失时自动跳过 |
| 真实安装 | `code --install-extension originium-ide-0.10.6.vsix --force` | 通过 | 安装后核对 `bundle/extension.js` 含 `runMacroDump(cmd, cwd, definitionMode)` 修复 |

## 2. 覆盖台账

| 契约项 | 总数 | 已覆盖 | 覆盖率 |
|--------|------|--------|--------|
| 命令 | 142 | 142 | 100% |
| 视图 | 6 | 6 | 100% |
| 设置项 | 100 | 100 | 100% |
| 快捷键 | 34 | 34 | 100% |
| 语言/语法 | 6 | 6 | 100% |
| DAP 能力 | 30 | 30 | 100% |

## 3. 本版新增/更新测试

| 测试 | 结果 | 覆盖点 |
|------|------|--------|
| `test-clangd-header-macro-context` | **68 pass** | 新增 7b 节：配置头触发 `#error` 时 `-E -dM` 退出码非 0 但 stdout 有宏表；`createProjectHeaderMacroContext` 的 `reason` 为空并生成 `-DDEMO_A_EN=1` / `-DDEMO_B_EN=1`；不注入 include guard；`-dD` 仍解析出最终 `#define` 行号（第 9 / 13 行）；用生成的 `-D` 预处理实际分支与真实编译一致；缺头文件负例（`stdout` 为空）仍返回 `preprocessor-failed` 且不生成 `-D` |
| `test-clangd-*` 其余 12 个脚本 | 全过 | 配置生成、宏导航、宏刷新、重启合并、外部改动、inactive regions 等无回归 |
| `test-ai-experience` | **47 pass** | 经验库 `EXP-0006` 与 `INDEX.md` 经 `ai:experience -- check` 校验 |
| `test-doc-consistency` | **7 pass** | 版本标记、链接、覆盖台账同步更新；新文档无敏感标识 |

## 4. 真实工具链验证

- **真实 GCC 退出码**：配置头触发 `#error` 时 `riscv32-elf-gcc … -include <prelude> -E -dM -x c -` 退出码 1，但 stdout 仍有完整宏表（约 178 KB）；缺头文件等致命错误 stdout 为空（退出码 1）。
- **真实工程宏上下文**：`createProjectHeaderMacroContext` 返回 `macroCount=251`、`definitions=251`、`conflicts=0`、`budgetDropped=0`（约 5.8 KB，低于 24 KB 上限），包含 `-DBT_SCO_SMIC_EN=1`、`-DBT_SCO_DMIC_EN=1`、`-DFLASH_QUAD_READ=0` 等宏。
- **clangd 22.1.6 活跃分支**：修复前 `textDocument/inactiveRegions` 包含 820/824/828/832 行且无诊断；注入 `-D` 后 824/828/832 行不再出现在 inactive regions 中，clangd 发布与 GCC 一致的 3 条 `#error` 诊断。

## 5. 结论

0.10.6 修复 `runMacroDump` 的退出码判定：`-E -dM`/`-dD` 在配置头 `#error` 时退出码非 0 但 stdout 完整，仍接受为有效转储；致命错误（stdout 为空）保持失败。clangd 头文件活跃分支与真实编译一致，正常工程与既有 clangd 设置语义不变。命令/设置/视图/键位数量无变化。
