---
id: EXP-0002
title: 脚本输出绕过诊断管线：Build Log 0 errors、Problems 为空、无法跳转
date: 2026-12-17
version: 0.10.5
category: build
tags: [script-runner, diagnostics, output-parser, problems, build-log]
---

# EXP-0002 脚本输出绕过诊断管线：Build Log 0 errors、Problems 为空、无法跳转

> 一句话结论：只要子进程输出可能包含编译器诊断，就必须走与编译输出相同的 `OutputParser` 诊断管线，而不是只写输出通道。

## 现象

- pre-build 脚本里编译器输出的 `header/...:824:2: error: #error "..."` 能在输出通道看到，但没有 ❌/⚠ 级别标记。
- Build Log 底部摘要显示 `🐞 0 errors · ⚠️ 0 warnings`，Problems 面板没有条目，点击/自动聚焦都无法跳转。

## 根因

- `BuildEngine` 里 5 处 `runScriptCommands(...)` 调用只传了 `(l) => this.output.info(l)`：脚本输出全部当普通 info 打印，完全绕过了 `processLines` 中的诊断链路（严重级别、`onDiagnostic`、`onStructuredDiagnostic`、`resolveFile`）。
- `runScriptCommands` 只提供 `onLog` 回调且自行加两空格缩进，调用方拿不到未缩进的原始行去解析。

## 修复

- `src/build/scriptRunner.ts`：`runScriptCommands` 新增第 7 个可选参数 `onOutputLine?: (line: string) => void`；提供时脚本原始行（未缩进、逐行实时）只交给它，`onLog` 保留 `[script i-N] cmd` 命令头、超时/后台/耗时说明；缺省时旧行为完全保留。
- `src/build/buildEngine.ts`：
  - 抽取私有 `processOutputLine(line, cwd, options, emitLine?)`：`parseLine` 每行只跑一次，严重级别、`onDiagnostic`（Problems，绝对路径 URI）、`resolveFile` 定位修正、`emitStructuredDiagnosticFrom`（Build Log，去前缀消息）共用同一份解析结果；`runSingleCommand` 的 `processLines` 改为循环调用它。
  - 新增 `scriptOutputHandler(options, cwd)`：把原始行加两空格缩进后按级别写输出通道（error → `output.error` 带 ❌、warning → `output.warn` 带 ⚠️、其余 info），并调用 `processOutputLine` 分发诊断。
  - 5 处调用点全部接入：项目级 pre/post、CommandsOnly 目标、目标级 pre/post。
- 不误报：普通文本、`In file included from …` 上下文、源码摘录行不产生诊断；Makefile 模式 `reportToUi:false` 不写 Build Log，保持既有设计。

## 验证

- 新增 `tests/test-script-output-diagnostics.js`（22 断言）：error/warning/info 通道与两空格缩进、❌/⚠️ 标记、Problems 绝对 URI 与行列、Build Log 结构化诊断、普通/上下文行不误报、`resolveFile` 以项目目录调用、`buildProjectTarget` 摘要、`maxReportedErrors=1` 预算截断（摘要 1 error + 1 warning，Problems 仍发布 3 条）。
- `tests/test-script-runner-exit.js` 第 15 节：`onOutputLine` 原始行契约、`onLog` 不重复、缺省旧行为（72 断言）。
- `node tests/run-all.js --group unit --filter build` 11/11、`--filter script` 全过、`e2e-build` 48 pass。

## 可复用规则

- 新增/修改子进程输出通道时，用 grep 找出所有调用点并逐一确认是否经过 `processOutputLine` / `OutputParser`；不要只改一处。
- 解析链路保持「每行只 `parseLine` 一次」，展示级别与诊断上报共用结果，避免 CPU 回退。
- 需要原始行做诊断时，在 runner 增加 `onOutputLine` 这类旁路，而不是让调用方去剥离缩进空格。
- 测试要同时断言「诊断进入 Problems/Build Log」与「普通/上下文行不误报」，以及预算截断语义。

## 相关

- [0.10.5 发布说明](../../release/0.10.5.md) · [对齐对照：脚本输出诊断](../../guide/alignment.md)
- 前置问题：[EXP-0001](./EXP-0001-pre-build-script-stdin-pause.md)
