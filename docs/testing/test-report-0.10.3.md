# 测试执行报告（0.10.3 · 滚动更新）

> 生成时间：2026-12-14 ｜ 执行环境：Windows 11 x64 ｜ Node v24.22.3 ｜ w64devkit GCC 16.2 / GDB 18.1
> 方案见 [测试方案](./strategy.md)；覆盖台账见 [测试覆盖矩阵](./coverage-matrix.md)；性能数据见 [性能基准](./performance-baseline.md)。
> 本版发布说明见 [release/0.10.3.md](../release/0.10.3.md)；上一版报告见 [0.10.2 测试报告（归档）](./archive/test-report-0.10.2-archive.md)。

## 1. 分层结果

| 层 | 命令 | 本轮结果 | 说明 |
|----|------|----------|------|
| L-1 契约 | `npm run test:contract` | **3/3** | 契约 44 项 + 文档一致性 6 项 + 设置契约 795 断言 |
| 无头层（unit） | `npm test` | **TOTAL=241 FAIL=0 SKIP=1** | SKIP=`tests/test-writer.js`；新增 `test-xml-text`、`test-writer-cb-order` |
| L5 打包 | `npm run test:pack` | **1/1（17 断言）** | VSIX 0.10.3 内容清单 / 打包 / 隔离安装与卸载 |
| 真实安装 | `code --install-extension originium-ide-0.10.3.vsix --force` | **通过** | 安装后 `--list-extensions --show-versions` 为 `robinmaomao.originium-ide@0.10.3` |
| L1 端到端 | `npm run test:e2e` | 未重跑 | 本版只改 `.cbp` / `.workspace` 写入与文档，不进入构建/调试链路；最近一次通过记录沿用 0.10.0 |
| L2 宿主 | `npm run test:host` | 未重跑 | 未改扩展激活与 WebView；最近一次通过记录沿用 0.10.0（40/40） |
| L3 视觉 | `npm run test:visual` | 未重跑 | 未改 UI；最近一次通过记录沿用 0.10.0（26/26） |
| L4 性能 | `npm run test:perf` | 未重跑 | 未改构建/搜索链路；最近一次通过记录沿用 0.10.0（13/13） |

### 1.1 工程文件写入专项（本版重点）

| 用例 | 结果 | 覆盖点 |
|---|---|---|
| `test-xml-text` | **18 pass** | 五实体与控制字符、十六进制透传、属性引号切换、精确 `<Unit>` 匹配（不命中注释/CDATA/`<UnitsGlob>`）、直接子节点排除 `PluginData` 嵌套、结束标签深度定位、改名/删除/插入/展开与 CRLF/空格缩进 |
| `test-writer-cb-order` | **26 pass** | 项目 Option 顺序、`execution_dir` 省略、Build 脚本前后位置、目标 Option 顺序、参数单引号、`CommandsOnly` 不写输出、Unit 文件名排序、`UnitsGlob` 原位、Extensions 排序/空元素过滤、未知节点与注释、自闭合统一、末尾换行 |
| `test-unit-path-xml-escape` | **21 pass** | 单/双引号、实体、数字实体、嵌套 Unit、preserve 仅新增/删除一行且其余字节相同 |
| `test-workspace-writer` | **22 pass** | 依赖写回、单引号、实体、单行与 CRLF |
| `test-writer-unknown-nodes` | **10 pass** | 未知节点透传与缩进不叠加 |
| `test-recursive-add` | **20 pass** | 递归添加路径与 Unit 写回 |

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
| 主题 | 0.10.3：`.cbp` / `.workspace` 写入路径规范化（对齐 Code::Blocks 25.03 / TinyXML） |
| 代码 | 新增 `src/model/xmlText.ts`；重写 `src/model/xml.ts`；canonical 序列化对齐 `ProjectLoader::ExportTargetAsProject`；Unit / workspace 依赖改为扫描器定点改写 |
| 新增断言 | `test-xml-text` **18**；`test-writer-cb-order` **26**；`test-unit-path-xml-escape` 扩至 **21** |
| 行为变化 | canonical 保存按 CB 规则重排元素与 Unit、省略默认值；`preserve` 保持最小 diff；未知节点/注释继续保留 |
| 有意差异 | CB 丢弃未知节点/注释；不复刻 `def_file` 的 `imp_lib` 条件笔误；写盘沿用原文件编码 |
| 文档 | 更新架构 / 移植经验 / 决策（D-23）/ 进度 / 使用说明 / 覆盖矩阵；新增 `docs/release/0.10.3.md` 与发布页 |
| 0.10.2 基线 | 内置搜索排除项修复见 [0.10.2 测试报告（归档）](./archive/test-report-0.10.2-archive.md) |

## 4. 缺陷与处置

| # | 来源 | 问题 | 处置 |
|---|---|---|---|
| D-23 | 代码审查 | `.cbp` / `.workspace` 写回顺序、默认值、转义与未知节点处理与 CB 不一致；正则定点改写会误命中 `<UnitsGlob>`、嵌套 `<Unit>` | 统一 TinyXML 编解码 + 结构扫描器；canonical 对齐 `ExportTargetAsProject`；Unit / 依赖定点改写；未知节点保留 |

## 5. 结论

- 本轮自动化层通过：contract **3/3**、unit **241/0/1**、pack **17 断言**；发布页格式 **30 pass**。
- 写入专项共 **117** 断言覆盖编解码、标签定位、Unit / workspace 定点改写与 canonical 顺序。
- 真实安装验证：0.10.2 → 0.10.3 覆盖安装成功，扩展列表版本号正确。
