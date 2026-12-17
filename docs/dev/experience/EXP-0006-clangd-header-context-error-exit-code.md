---
id: EXP-0006
title: clangd 头文件宏上下文在配置头 #error 时被整体丢弃（-E -dM/-dD 退出码非 0 但 stdout 完整）
date: 2026-12-17
version: 0.10.6
category: clangd
tags: [clangd, header-macro-context, preprocessor, dump]
---

# EXP-0006 clangd 头文件宏上下文在配置头 #error 时被整体丢弃（-E -dM/-dD 退出码非 0 但 stdout 完整）

> 一句话结论：GCC/Clang 的 `-E -dM` / `-E -dD` 在配置头触发 `#error` 时仍会把完整宏表/行标记写到 stdout，只是退出码非 0；不能只凭退出码判失败，否则最需要 clangd 与真实编译一致的坏配置工程恰恰拿不到 `-D` 宏上下文。

## 现象

- 打开配置文件头（如 `header/demo_config.h`）时，`#if (DEMO_A_EN + DEMO_B_EN) > 1` 里的 `#error` 分支显示为灰色（inactive region），编辑器没有对应诊断；同一工程真实构建却报出这些 `#error`（Build Log / Problems 有真实 GCC 错误）。
- clangd 单独分析该头文件时把两个选择宏当未定义（0），条件为假；而真实编译经源文件公共前置头（`include.h → config.h → 配置头`）会把它们都置为 1，条件为真。

## 根因

- clangd 对头文件使用 `%LocalAppData%\clangd\config.yaml` 的头文件回退片段（`--target`、`-I`、`-include global.h`、`-isystem`、`-ferror-limit=0`）＋由 `compile_commands.json` 插值的编译命令。该工程的片段里 **`-D` 宏数量为 0**（其它可正常构建的工程都有几十个），所以头文件里的配置宏全部缺失。
- 用真实工程数据调用 `createProjectHeaderMacroContext()` 复现，返回 `{ macroCount: 0, reason: "preprocessor-failed" }`。
- 直接原因是 `src/tools/clangdHeaderContext.ts` 的 `runMacroDump()` 判定 `r.status !== 0` 即失败：`riscv32-elf-gcc … -include <abs>/include.h -E -dM -x c -` 因配置头的 `#error` 以退出码 1 结束，但 stdout 仍有完整宏表（约 178 KB，含最终生效的宏值）。
- 同一条 include 链上的 `-E -dD` 定义位置转储也受同一退出码判断影响。

## 修复

- `src/tools/clangdHeaderContext.ts`：
  - `runMacroDump(cmd, cwd, definitionMode)` 保留 `r.error` / `r.signal` / `status` 非数字 / stdout 为空即失败（例如缺头文件等致命错误，实测 stdout 为空）。
  - 退出码非 0 时，仅当 stdout 确实像可用转储才接受：`-dM` 模式需含 `#define <NAME>` 行；`-dD` 模式需含 `# <line> "<file>"` 行标记。
  - `cachedMacroDump` 把 `definitionMode` 透传给 `runMacroDump`；缓存键与失效逻辑不变（头文件 mtime/size 变化仍会使缓存失效并触发 clangd 重启）。
- 默认 `suppressHeaderDiagnostics=true` 只压制 clangd 头文件诊断，不影响活跃/非活跃分支判断；真实构建错误仍由 Build Log / Problems 展示。

## 验证

- `node tests/run-all.js --group unit --filter clangd` → 13 个脚本全部通过（`test-clangd-header-macro-context` 68 断言，含新增真实 GCC `#error` 用例与缺头文件负例）。
- 新增用例：配置头触发 `#error` 时 `-E -dM` 退出码非 0 但 stdout 有宏表；`createProjectHeaderMacroContext` 返回 `reason` 为空且生成 `-DDEMO_A_EN=1` / `-DDEMO_B_EN=1`；`-dD` 仍解析出最终 `#define` 行号；用生成的 `-D` 预处理实际分支与真实编译一致；缺头文件负例仍返回 `preprocessor-failed` 且不生成 `-D`。
- 真实工程复核：`createProjectHeaderMacroContext` 返回 `macroCount=251`（约 5.8 KB，未超 24 KB 预算，`conflicts=0`、`budgetDropped=0`），包含 `-DDEMO_A_EN=1`、`-DDEMO_B_EN=1` 等宏；clangd 22.1.6 的 `textDocument/inactiveRegions` 不再把这些 `#error` 行列为 inactive，并发布与 GCC 一致的 `#error` 诊断（3 行）。
- `npm.cmd run compile` 通过；`npm.cmd run test:contract` 3/3 通过；`git diff --check` 干净。

## 可复用规则

- 调用编译器做「宏/定义转储」时，不要只看退出码：`#error`、`-Werror` 等都会让退出码非 0，但 stdout 可能是完整可用的；判定应以 stdout 是否像有效转储为准，同时保留启动失败/超时/空输出即失败的底线。
- 复现 clangd 头文件灰显：先看 `%LocalAppData%\clangd\config.yaml` 里该工程片段的 `-D` 数量；再用 `createProjectHeaderMacroContext` 直接跑真实工程数据看 `reason`。
- 验证 clangd 活跃分支：向 clangd 发 `initialize`（带 `textDocument.inactiveRegionsCapabilities.inactiveRegions=true`）＋`didOpen`，监听 `textDocument/inactiveRegions` 通知，与真实编译器结果对照。
- 新增头文件回退逻辑时，测试同时覆盖「`#error` 非零退出但 stdout 完整」与「致命错误 stdout 为空」两类，避免把失败路径放宽成假成功。

## 相关

- [0.10.6 发布说明](../../release/0.10.6.md) · [EXP-0003 clangd 头文件宏上下文 -D 注入](./EXP-0003-clangd-header-macro-d.md)
