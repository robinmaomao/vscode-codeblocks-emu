# 测试执行报告（0.10.4 · 滚动更新）

> 生成时间：2026-12-15 ｜ 执行环境：Windows 11 x64 ｜ Node v24.22.3 ｜ w64devkit GCC 16.2 / GDB 18.1 ｜ clangd 23.1.3
> 方案见 [测试方案](./strategy.md)；覆盖台账见 [测试覆盖矩阵](./coverage-matrix.md)；性能数据见 [性能基准](./performance-baseline.md)。
> 本版发布说明见 [release/0.10.4.md](../release/0.10.4.md)；上一版报告见 [0.10.3 测试报告（归档）](./archive/test-report-0.10.3.md)。

## 1. 分层结果

| 层 | 命令 | 本轮结果 | 说明 |
|----|------|----------|------|
| L-1 契约 | `npm run test:contract` | **3/3** | 契约 44 项 + 文档一致性 6 项 + 设置契约 803 断言 |
| 无头层（unit） | `npm test` | **TOTAL=245 FAIL=0 SKIP=1** | SKIP=`tests/test-writer.js`（手工工具）；宏导航/宏刷新测试随快路径更新 |
| L5 打包 | `npm run test:pack` | **1/1（17 断言）** | VSIX 0.10.4 内容清单 / 打包 / 隔离安装与卸载 |
| 真实安装 | `code --install-extension originium-ide-0.10.4.vsix --force` | 未重跑 | 本轮为本地人工审核前验证；发布前补做 |
| L1 端到端 | `npm run test:e2e` | 未重跑 | 本版只改 clangd 宏上下文/导航，不进入构建/调试链路 |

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
| `test-clangd-header-macro-context` | **61 pass** | 公共前置头识别、条件宏筛选、`-D` 转换（空宏/函数宏/空格表达式）、`-dD` 行号、真实 GCC 条件分支、不再生成 context 文件；缓存统计（重复生成 0 次编译器调用、改宏定义头立即重跑）、`-dD` 惰性、任意扩展名（`.def`）定义文件、`extraWatchFiles` 失效、源文件新增 `#include` 后重识别前置头、`-D` 预算降级（按使用次数保留） |
| `test-clangd-config` | **126 pass** | 头文件回退片段、`-D` YAML 单引号（含 `#`/`:`）、非 `-D` flag 保持原样、PathMatch 覆盖全部头文件扩展名、空 flags 过滤、不再出现 `-include context` |
| `test-clangd-macro-navigation` | **22 pass** | 多工程同名宏、最长根匹配、共享文件活动工程消歧、位置更新/清理、`isDefinitionFile`、`isPreprocessorConditionLine`（条件行接管、变量/`#define`/`#include` 不接管） |
| `test-clangd-macro-refresh` | **41 pass** | 保存/外部 watcher 接线、flags 指纹 vs 位置指纹、关闭/关工程清理、provider 语言与条件行限制、快应用与“是否定义文件”解耦、去抖分级 120/250/500ms、非 C 扩展名定义文件逐文件 watcher、宏相关根含 include/系统头目录、快照源文件触发、立即重启（200ms / minInterval 0）、应用单飞尾随、`-dM` 缓存键含头文件指纹 |
| `test-clangd-restart` | **36 pass** | 合并窗口/最小间隔、单飞尾随、有限重试、客户端状态门；新增「单次请求覆盖 `debounceMs`/`minIntervalMs`」并验证覆盖值不影响后续请求的默认窗口 |
| `test-i18n-dict` | **11 pass** | 新增日志文案的中文词条与占位符一致性 |
| `test-doc-consistency` | **7 pass** | D1–D5 之外新增 D6 敏感信息：扫描 docs/README/CHANGELOG 中的真实工程名/文件名/宏名/个人路径，命中给出「文件:行 + 命中词 + 应使用的占位符」；`--self-test` 21 项含 D6 三条注入用例 |

## 4. 真实 clangd 验证

使用本机 `clangd 23.1.3` 打开临时目录中的头文件（占位文件名 `module.h`，宏只来自 clangd 配置里的 `-D`，不 include 配置头）：

```yaml
CompileFlags:
  Add:
    - '-DFEATURE_X=1'
```

结果（探针 4/4）：

- `textDocument/definition`（`#if FEATURE_X` 中的 `FEATURE_X`）= 空，确认 `-D` 不产生定义位置 ⇒ 由扩展 `DefinitionProvider` 回指原头文件。
- `textDocument/hover` 返回 `macro FEATURE_X`，宏值正确。
- `FEATURE_X=1` 时 `#else` 分支不参与分析；改成 `-DFEATURE_X=0` 并**重启 clangd** 后，`#else` 分支变为活跃并出现该分支的诊断 ⇒ 证实“宏变化必须重启，didSave 不足”。
- 宏的原始位置由扩展 `clangdMacroNavigation` + `DefinitionProvider` 返回（纯逻辑测试覆盖多工程/共享文件/行号更新，且只在预处理条件行接管）。

## 5. 结论

0.10.4 的 A+B 改造（`-D` 注入 + 原头文件导航）与宏修改实时刷新通过定向/全量无头、契约、打包与宿主集成测试；真实 clangd 探针确认 `-D` 不产生定义位置、hover 保真、改宏值必须重启。触发面已与具体文件名/扩展名解耦：任意扩展名的宏定义文件、工程外 SDK 头、以及改了 `#include` 的源文件都会触发刷新。发布前仍需人工审核并补做真实安装与 Marketplace 包验证（本轮未提交 GitHub）。

### 5.1 宏修改即时刷新（本机实测）

`dist/tools/clangdHeaderContext.js` 在 60 个头文件 + `<stdint.h>`/`<string.h>` 前置头的临时工程上，用真实 GCC 计时：

| 场景 | 耗时 | 说明 |
|------|------|------|
| 首次生成（冷） | 679 ms | 前置头识别 + 2 次 `-dM` |
| 无变化重算（热） | 41 ms | 前置头/逐文件条件宏/`-dM` 全部命中缓存 |
| 保存宏定义头后 | 237 ms | 头文件指纹失效 → 只重跑 1 次 `-dM`（baseline 仍命中），`-D` 立即变为新值 |
| `-dD` | 0 次 | 宏定义均在工程头文件内找到，不再调用编译器 |

端到端链路：保存 → 120ms 去抖 → 快路径重算（约 0.2–0.8s，取决于前置头大小）→ 写 `config.yaml` → 200ms 后立即重启 clangd → 重新索引打开文件。实测从保存到 inactive regions 更新约 1–2 秒（`iostream` 级前置头取上限）。

### 5.2 触发面泛化（不依赖具体文件名）

| 场景 | 判定依据 | 结果 |
|------|----------|------|
| 宏定义在 `demo_config.h` | 已跟踪定义文件 | 120ms 去抖 + 快应用 |
| 宏定义在 `board.def`（非 C 扩展名） | `-dD` 解析到任意文件 + 逐文件 watcher | 同样快应用；外部改写也能触发 |
| 宏定义在工程外 SDK 目录 | 定义文件集合 + include 根目录 | 保存/改写触发；`extraWatchFiles` 使 `-dM` 失效 |
| 源文件新增 `#include "demo_config.h"` | 快照源文件 + 逐源前置头缓存（mtime/size） | 立即重识别前置头，无需全量生成 |
| 任意工程头 | 快照签名有效 | 250ms 去抖 + 快应用（不再强制全量） |
| 宏数量超出 `-D` 长度预算 | 按“被多少头文件使用”降序保留 | 仍注入最常用部分，并打印丢弃数量 |
