---
description: "clangd 集成（src/tools/clangd*.ts）规范：-D 宏上下文注入、宏定义导航、配置生成、去抖与重启、多工程消歧。Use when editing clangdHeaderContext, clangdMacroNavigation, clangd config generation, restart/debounce logic."
applyTo: ["src/tools/clangd*.ts"]
---

# clangd 工具护栏

## 不变量

- **宏上下文用 `-D` 注入**：`clangdHeaderContext` 把公共前置头筛选出的宏转换为 `-DNAME=value`（空宏 `-DNAME=`，函数宏保留参数表）；YAML 中用单引号；**不要**再生成 `header-context/context-*.h` 或写 `-include context-*.h`（旧文件自动清理）。`-D` 超出 Windows 命令行安全上限时按使用次数降序保留并打印丢弃数量。
- **宏定义导航**：`-E -dD` 惰性提取宏定义文件/行号（先扫工程头，缺失才调编译器），`clangdMacroNavigation` 建索引，`DefinitionProvider` 只在预处理条件行（`#if/#ifdef/#ifndef/#elif/#elifdef/#elifndef`）接管，语言覆盖 `c/cpp/cuda-cpp/objective-c/objective-cpp`；未命中宏交给 clangd。多工程同名宏按文档所属工程解析，共享文件按活动工程消歧，根目录重叠且上下文不同安全跳过。
- **生成拆两步**：快照（收集编译命令 + 写 `compile_commands.json`）与应用（宏上下文 + clangd 配置 + 重启）分离；宏相关文件 120/250/500ms 分级去抖，快路径复用快照；`-D` 指纹变化走 200ms 立即重启（`minInterval 0`），仅行号变化只更新导航索引不重启；`restartOnConfigChange=false` 也不能阻止 `-D` 变化重启（编译语义变化）。
- **触发面与文件名/扩展名无关**：已跟踪定义文件（含 `.def`/无扩展名/工程外 SDK 文件）、工程 Unit、工程根/include/系统 include 目录、快照编译单元任一命中即刷新；非 C 扩展名定义文件建 per-file watcher（有上限并告警降级）。
- **缓存**：逐源前置头、逐文件条件宏、`-dM`/`-dD` 会话级缓存，键含头文件/前置头/定义文件 mtime+size；`-dD` 惰性。
- **兼容**：`codeblocks.clangd.headerMacroContext`（auto/off）与既有 `codeblocks.clangd.*` 设置语义不变；配置生成集中在 `clangd.ts`/`clangdConfig*`，不要在 `extension.ts` 里复制拼接逻辑。

## 验证

```powershell
npm.cmd run compile
node tests/run-all.js --group unit --filter clangd
```

定向：`test-clangd-header-macro-context`、`test-clangd-config`、`test-clangd-macro-navigation`、`test-clangd-macro-refresh`、`test-clangd-restart`。

## 参考

- 经验卡：`docs/dev/experience/EXP-0003-clangd-header-macro-d.md`。
- 决策：`docs/dev/decisions.md` D-24 / D-26 / D-27 / D-28。
