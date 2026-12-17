---
id: EXP-0003
title: clangd 头文件宏上下文改用 -D 注入 + 宏定义导航回原始头文件
date: 2026-12-17
version: 0.10.4
category: clangd
tags: [clangd, header-macro-context, -D, macro-navigation, debounce]
---

# EXP-0003 clangd 头文件宏上下文改用 -D 注入 + 宏定义导航回原始头文件

> 一句话结论：`-include context-*.h` 会让宏的 Go to Definition 落到扩展缓存目录；改为命令行 `-DNAME=value` 注入，并用 `-E -dD` 建立「宏名 → 原始文件/行号」索引交给 DefinitionProvider。

## 现象

- 单独打开头文件时，配置宏（如 `demo_config.h` 里的 `#define FEATURE_X 0`）让 `#if FEATURE_X` 区域正确变暗/参与分析。
- 但在 `#if FEATURE_X` 上 Go to Definition 跳到扩展生成的 `header-context/context-*.h` 缓存文件，而不是 `demo_config.h`。
- 修改宏定义头（尤其是 `.def`、工程外 SDK 头、或给源文件新增 `#include`）后，clangd 侧要等很久甚至完全不刷新。

## 根因

- 早期为头文件 fallback 生成只含 `#define` 的上下文头并用 `-include` 注入；clangd 把宏定义位置归到该上下文头。
- 刷新触发面按「工程内 + C 头文件扩展名 + 已索引定义文件」判定，覆盖面不足；生成过程把「收集编译命令」与「应用宏上下文」绑在一起，改一个宏也要整库重算。
- 宏分析缓存只按命令签名失效，改宏定义文件或给源文件加 `#include` 时不能及时重算。

## 修复

- `src/tools/clangdHeaderContext.ts`：公共前置头展开后只保留条件表达式实际使用的宏，转换成 `-DNAME=value`（空宏 `-DNAME=`，函数宏保留参数表，带空格表达式保持单个参数）；YAML 中用单引号；`-D` 总量按 Windows 命令行安全上限裁剪，按使用次数降序保留并打印丢弃数量。
- 删除 `header-context/context-*.h` 生成逻辑并自动清理旧文件；不再写 `-include context-*.h`。
- `src/tools/clangdMacroNavigation.ts` + DefinitionProvider：编译器 `-E -dD` **惰性**提取宏定义文件/行号（先扫工程头，缺失才调编译器）；只在 `#if/#ifdef/#ifndef/#elif` 条件行接管，语言覆盖 `c/cpp/cuda-cpp/objective-c/objective-cpp`；多工程同名宏按文档所属工程解析，共享文件按活动工程消歧。
- 生成拆成「快照（收集编译命令 + 写 `compile_commands.json`）」与「应用（宏上下文 + clangd 配置 + 重启）」；宏相关文件保存/外部改动走 120/250/500ms 分级去抖，快路径复用快照，`-D` 变化走 200ms 立即重启（`minInterval 0`）；会话级缓存（逐源前置头、逐文件条件宏、`-dM`/`-dD`）带 mtime/size 指纹。
- 触发面与扩展名解耦：已跟踪定义文件（含 `.def`/无扩展名/工程外 SDK 文件）、工程 Unit、工程根/include/系统 include 目录、快照编译单元任一命中即刷新；非 C 扩展名定义文件建 per-file watcher。

## 验证

- `test-clangd-header-macro-context` 61 断言、`test-clangd-config` 126 断言、`test-clangd-macro-navigation` 22 断言、`test-clangd-macro-refresh` 41 断言、`test-clangd-restart` 36 断言。
- 真实 clangd 23.1.3 探针 4/4：`-D` 下 `textDocument/definition` 返回空（预期，由扩展回指原头文件）、hover 显示宏值、改 `-D` 取值并重启后条件分支活跃性随之变化。
- 60 个头文件的临时工程计时：冷 679ms / 热 41ms / 改宏定义头后 237ms。

## 可复用规则

- 需要给 clangd 注入宏时用 `-D`，不要生成 `-include` 上下文头；宏定义导航由扩展索引 + DefinitionProvider 承担。
- 宏 `-D` 变化属于编译语义变化：即使 `restartOnConfigChange=false` 也要重启 clangd。
- 触发条件按「是否影响宏环境」判定，不要绑定文件扩展名或固定文件名。
- 把「收集编译命令」与「应用配置」拆开，改宏只需快路径重算，避免整库重生成。
- 大前置头（`iostream` 级）会导致 `-dM` 成本上升：`-dD` 保持惰性、缓存键包含头文件指纹。

## 相关

- [0.10.4 发布说明](../../release/0.10.4.md) · [测试报告 0.10.4（归档）](../../testing/archive/test-report-0.10.4-archive.md)
- 决策：[decisions.md](../decisions.md) D-24 / D-26 / D-27 / D-28
