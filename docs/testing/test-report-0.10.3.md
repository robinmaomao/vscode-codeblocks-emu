# 测试执行报告（0.10.3 · 滚动更新）

> 生成时间：2026-12-14 ｜ 执行环境：Windows 11 x64 ｜ Node v24.22.3 ｜ w64devkit GCC 16.2 / GDB 18.1
> 方案见 [测试方案](./strategy.md)；覆盖台账见 [测试覆盖矩阵](./coverage-matrix.md)；性能数据见 [性能基准](./performance-baseline.md)。
> 本版发布说明见 [release/0.10.3.md](../release/0.10.3.md)；上一版报告见 [0.10.2 测试报告（归档）](./archive/test-report-0.10.2-archive.md)。

## 1. 分层结果

| 层 | 命令 | 本轮结果 | 说明 |
|----|------|----------|------|
| L-1 契约 | `npm run test:contract` | **3/3** | 契约 44 项 + 文档一致性 6 项 + 设置契约 803 断言 |
| 无头层（unit） | `npm test` | **TOTAL=243 FAIL=0 SKIP=1** | SKIP=`tests/test-writer.js`；新增 `test-clangd-header-macro-context`、`test-project-encoding`、`test-xml-text`、`test-writer-cb-order` |
| L5 打包 | `npm run test:pack` | **1/1（17 断言）** | VSIX 0.10.3 内容清单 / 打包 / 隔离安装与卸载 |
| 真实安装 | `code --install-extension originium-ide-0.10.3.vsix --force` | **通过** | 安装后 `--list-extensions --show-versions` 为 `robinmaomao.originium-ide@0.10.3` |
| L1 端到端 | `npm run test:e2e` | 未重跑 | 本版改 `.cbp` 写入与 clangd 头文件宏上下文，不进入构建/调试链路；最近一次通过记录沿用 0.10.0 |
| L2 宿主 | `npm run test:host` | 未重跑 | 未改扩展激活与 WebView；最近一次通过记录沿用 0.10.0（40/40） |
| L3 视觉 | `npm run test:visual` | 未重跑 | 未改 UI；最近一次通过记录沿用 0.10.0（26/26） |
| L4 性能 | `npm run test:perf` | 未重跑 | 未改构建/搜索链路；最近一次通过记录沿用 0.10.0（13/13） |

### 1.1 工程文件写入专项（本版重点）

| 用例 | 结果 | 覆盖点 |
|---|---|---|
| `test-xml-text` | **18 pass** | 五实体与控制字符、十六进制透传、属性引号切换、精确 `<Unit>` 匹配（不命中注释/CDATA/`<UnitsGlob>`）、直接子节点排除 `PluginData` 嵌套、结束标签深度定位、改名/删除/插入/展开与 CRLF/空格缩进 |
| `test-writer-cb-order` | **26 pass** | 项目 Option 顺序、`execution_dir` 省略、Build 脚本前后位置、目标 Option 顺序、参数单引号、`CommandsOnly` 不写输出、Unit 文件名排序、`UnitsGlob` 原位、Extensions 排序/空元素过滤、未知节点与注释、自闭合统一、末尾换行 |
| `test-unit-path-xml-escape` | **21 pass** | 单/双引号、实体、数字实体、嵌套 Unit、preserve 仅新增/删除一行且其余字节相同 |
| `test-project-encoding` | **36 pass** | GBK / UTF-8 BOM 识别与回写、ASCII 文件的 GBK 声明保持、XML 声明随实际编码、`saveProject` 编码保持、preserve 保留 BOM/声明、workspace GBK/BOM 写盘与依赖定点写回、新文件 UTF-8 无 BOM |
| `test-workspace-writer` | **22 pass** | 依赖写回、单引号、实体、单行与 CRLF |
| `test-writer-unknown-nodes` | **10 pass** | 未知节点透传与缩进不叠加 |
| `test-recursive-add` | **20 pass** | 递归添加路径与 Unit 写回 |

### 1.2 clangd 头文件宏上下文专项（本版重点）

| 用例 | 结果 | 覆盖点 |
|---|---|---|
| `test-clangd-header-macro-context` | **32 pass** | 任意名称公共前置头识别、无公共前置头回退、条件宏过滤与依赖补齐、include guard 排除、冲突宏跳过、上下文头不含 `#include`、编译命令改造、`-D`/`-include` 继承与冲突、多工程上下文分组/重叠跳过、真实 gcc 预处理验证 `#if` 分支、缓存幂等 |
| `test-clangd-config` | **121 pass** | 头文件回退片段 + 每工程宏上下文片段（PathMatch / `-include` / 空 flags 过滤） |

## 2. 覆盖台账

| 契约项 | 总数 | 已覆盖 | 覆盖率 |
|--------|------|--------|--------|
| 命令 | 142 | 142 | 100% |
| 视图 | 6 | 6 | 100% |
| 设置项 | 100 | 100 | 100% |
| 快捷键 | 34 | 34 | 100% |
| 语言/语法 | 6 | 6 | 100% |
| DAP 能力 | 30 | 30 | 100% |

> 完整清单见 [测试覆盖矩阵](./coverage-matrix.md)（`npm run coverage:matrix` 生成）。
> 命令缺口 0 个，设置缺口 0 个。

## 3. 本版变更与回归范围

| 项 | 说明 |
|---|---|
| 主题 | 0.10.3：`.cbp` / `.workspace` 写入路径规范化 + clangd 自动头文件宏上下文 |
| 代码 | 新增 `src/model/xmlText.ts` / `src/model/projectTextFile.ts` / `src/tools/clangdHeaderContext.ts`；重写 `src/model/xml.ts`；canonical 序列化对齐 `ProjectLoader::ExportTargetAsProject`；Unit / workspace 依赖改为扫描器定点改写；工程文件写入统一保留 UTF-8/GBK + BOM；header fallback 自动 `-include` 生成宏上下文 |
| 新增断言 | `test-clangd-header-macro-context` **32**；`test-project-encoding` **36**；`test-xml-text` **18**；`test-writer-cb-order` **26**；`test-unit-path-xml-escape` 扩至 **21** |
| 行为变化 | canonical 保存按 CB 规则重排元素与 Unit、省略默认值；`preserve` 保持最小 diff；未知节点/注释继续保留；所有工程文件写入保留原编码/BOM，canonical 声明同步实际编码；头文件单独分析时自动获得源文件公共前置头的条件宏（设置 `codeblocks.clangd.headerMacroContext=off` 可关闭） |
| 有意差异 | CB 丢弃未知节点/注释；不复刻 `def_file` 的 `imp_lib` 条件笔误；扩展保留原文件编码/BOM，CB 固定 UTF-8 |
| 文档 | 更新架构 / 移植经验 / 决策（D-23、D-24、D-25）/ 进度 / 使用说明 / 设置参考 / 覆盖矩阵；新增 `docs/release/0.10.3.md` 与发布页 |
| 0.10.2 基线 | 内置搜索排除项修复见 [0.10.2 测试报告（归档）](./archive/test-report-0.10.2-archive.md) |

## 4. 缺陷与处置

| # | 来源 | 问题 | 处置 |
|---|---|---|---|
| D-23 | 代码审查 | `.cbp` / `.workspace` 写回顺序、默认值、转义与未知节点处理与 CB 不一致；正则定点改写会误命中 `<UnitsGlob>`、嵌套 `<Unit>` | 统一 TinyXML 编解码 + 结构扫描器；canonical 对齐 `ExportTargetAsProject`；Unit / 依赖定点改写；未知节点保留 |
| D-24 | 用户报告（头文件灰显） | 源文件通过公共前置头（如 `include.h -> config.h`）获得宏，header fallback 只带 `global.h`，单独打开头文件时 `#if FUNC_X` 宏未定义 → inactive regions 变灰 | 自动识别公共前置头 → 工程编译器 `-E -dM` 展开 → 只生成头文件条件表达式使用的宏上下文（排除 guard/冲突/内建宏）→ `-include` 注入；不包含前置头，避免递归；新增 `codeblocks.clangd.headerMacroContext`（auto/off） |
| D-25 | 代码审查 | UI canonical 保存固定 UTF-8、XML 声明固定 `UTF-8`、UTF-8 BOM 回写丢失，与 API/CLI 的编码保持不一致 | 新增 `model/projectTextFile.ts`；所有 `.cbp`/`.workspace` 写入沿用原 UTF-8/GBK + BOM；canonical 声明同步实际编码；新文件 UTF-8 无 BOM |

## 5. 结论

- 本轮自动化层通过：contract **3/3**、unit **243/0/1**、pack **17 断言**；发布页格式 **30 pass**。
- 工程文件写入专项 **153** 断言覆盖编解码、标签定位、Unit / workspace 定点改写、canonical 顺序与 GBK/BOM 编码保持；clangd 头文件宏上下文专项 **153** 断言覆盖识别、宏过滤、上下文生成、多工程隔离与配置片段。
- 真实安装验证：0.10.2 → 0.10.3 覆盖安装成功，扩展列表版本号正确。
