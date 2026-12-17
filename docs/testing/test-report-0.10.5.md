# 测试执行报告（0.10.5 · 滚动更新）

> 生成时间：2026-12-17 ｜ 执行环境：Windows 11 x64 ｜ Node v24.22.3 ｜ w64devkit GCC 16.2 / GDB 18.1
> 方案见 [测试方案](./strategy.md)；覆盖台账见 [测试覆盖矩阵](./coverage-matrix.md)；性能数据见 [性能基准](./performance-baseline.md)。
> 本版发布说明见 [release/0.10.5.md](../release/0.10.5.md)；上一版报告见 [0.10.4 测试报告（归档）](./archive/test-report-0.10.4-archive.md)。

## 1. 分层结果

| 层 | 命令 | 本轮结果 | 说明 |
|----|------|----------|------|
| L-1 契约 | `npm run test:contract` | **3/3** | 契约 44 项 + 文档一致性 7 项 + 设置契约 803 断言 |
| 无头层（unit） | `npm test` | **TOTAL=247 FAIL=0 SKIP=1** | SKIP=`tests/test-writer.js`（手工工具）；新增 `test-script-output-diagnostics`、`test-ai-experience` |
| L5 打包 | `npm run test:pack` | **1/1（17 断言）** | VSIX 0.10.5 内容清单 / 打包 / 隔离安装与卸载 |
| L1 端到端 | `npm run test:e2e -- --filter e2e-build` | **48 pass / 0 fail** | 构建链路定向回归（含脚本输出流式与缩进断言） |
| L3 真实工程 E2E | CI `e2e` 作业 | 随 CI 运行 | 依赖 runner 上的 MinGW 工具链；缺失时自动跳过 |
| 真实安装 | `code --install-extension originium-ide-0.10.5.vsix --force` | 通过 | 安装后核对 `bundle/extension.js` 含本版修复代码 |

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
| `test-script-output-diagnostics` | **22 pass** | 脚本 error/warning/info 行按级别写入输出通道并保留两空格缩进；普通通道 ❌/⚠️ 分级标记；Problems 收到绝对路径 URI 与行列；Build Log 收到结构化诊断（去前缀消息）；普通文本 / `In file included from …` 上下文 / 源码摘录行不产生诊断；`onLine` 不重复收到脚本行；`resolveFile` 以项目目录调用；`buildProjectTarget` 摘要诊断；`maxReportedErrors=1` 预算截断（摘要 1 error + 1 warning，Problems 仍发布 3 条） |
| `test-script-runner-exit` | **72 pass** | 新增第 14 节：失败即停（第一条非 0 后第二条不执行）；`pause` / `read x` 立即 EOF 返回（< 3s）且无后台残留。第 15 节：`onOutputLine` 收到未缩进原始行、`onLog` 保留 `[script i-N]` 命令行头且不重复缩进行；缺省时旧行为（缩进两空格）保留 |
| `test-build-*` / `test-e2e-build` | 11 文件全过 / 48 pass | 构建引擎抽取 `processOutputLine` 后编译/链接输出的严重级别、Problems、Build Log 结构化诊断无回归；脚本输出流式缩进与命令头断言保持 |
| `test-doc-consistency` | **7 pass** | D1–D6 随版本标记、链接、覆盖台账同步更新；本版文档无敏感标识 |
| `test-ai-experience` | **47 pass** | 工作区级 AI 开发工作流：`tools/ai/experience.js` CLI（new/index/check/skip/status、占位符/隐私/坏链接/INDEX 漂移/ID 断号）、三个 Agent hooks（`sessionStart` 注入、`userPromptSubmitted` 基线、`agentStop` 阻断/放行/skip/disabled/no-baseline/max-blocks/blocked-invalid/transcript 归档）、`.github/**` 配置守卫 |

## 4. 真实工具链验证

- **交互等待不再挂起**：真实 `riscv32-elf-xmaker.exe -b <缺失输入文件>` 在 stdin 为打开管道时无限阻塞（工具内部 `system("pause")`）；`stdio: ['ignore', 'pipe', 'pipe']` 下约 200ms 返回并输出 `Open file … error`，`success=false`，`trailingBackground` 非 true。
- **失败即停**：`node -e "process.exit(3)"` 后接的标记命令未生成标记文件、未打印 `[script 2-2]`。
- **真实工程诊断**：配置头（如 `demo_config.h`）里的 3 条 `#error` 由 pre-build 的编译器预处理命令输出，进入输出通道（❌ 级别标记）、Build Log 摘要与 Problems，URI 指向真实绝对路径且行列可跳转。

## 5. 结论

0.10.5 的构建脚本失败即停、stdin 空设备与脚本输出诊断解析通过定向/全量无头、契约、e2e 构建与打包冒烟验证；真实打包工具在缺失输入文件时立即返回，真实工程的 `#error` 进入 Build Log 与 Problems 并可跳转。命令/设置/视图/键位数量无变化，Makefile 模式与 `plainCbLog` 既有语义保持不变。
