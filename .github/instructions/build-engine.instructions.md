---
description: "构建内核（src/build）改动规范：诊断解析管线、pre/post-build 脚本执行器、输出通道与 CB 对齐语义。Use when editing buildEngine.ts, buildProject.ts, scriptRunner.ts, outputParser.ts, cbChannel.ts or diagnosing build failures."
applyTo: ["src/build/**"]
---

# 构建内核（src/build）护栏

## 不变量

- **每行只解析一次**：编译/链接输出与脚本输出都走 `BuildEngine.processOutputLine(line, cwd, options, emitLine?)`；`parseLine` 结果同时用于输出级别、`onDiagnostic`（Problems，URI 从 `resolveFile`/`resolveFileUriFrom` 得到）、`onStructuredDiagnostic`（Build Log，`emitStructuredDiagnosticFrom` + `stripMessagePrefix`）。不要在别处再 `parseLine` 或绕开它直接 `output.info` 诊断行。
- **脚本输出**：`runScriptCommands(..., onLog, extraPath, cancel, onOutputLine?)`；构建引擎传第 7 参数 `scriptOutputHandler(options, project.basePath)`。`onLog` 只保留 `[script i-N] cmd` 命令头与超时/后台/耗时说明；脚本原始行（未缩进）由 `onOutputLine` 接收，展示时加两空格缩进并按 error/warning/info 走 `output.error/warn/info`。新增 `runScriptCommands` 调用点必须传入该 handler。缺省 `onOutputLine` 时旧 `onLog` 缩进行为保留。
- **脚本子进程**：`spawn` 必须 `stdio: ['ignore', 'pipe', 'pipe']`（stdin 空设备，防 `pause`/`set /p`/`choice`/`system("pause")` 永久阻塞）；任一条脚本命令 `!r.success`（非 0/超时）即 `break` 失败即停（对齐 CB `OnJobEnd`，`compilergcc.cpp:4005-4029`）。
- **结束判定**：以命令本体 `exit` 为信号，管道安静约 250ms 即继续，上限 `build.scriptExitGraceMs`（默认 1500ms，0 = 立即）；后台进程不阻塞构建；超时用 `scriptCommandTimeoutMs`（默认 0 = 不超时）并杀整棵进程树。
- **既有语义不要破坏**：`plainCbLog`（不输出心跳/耗时/背景提示、输出通道纯文本）、`maxReportedErrors` 预算（只截断 Build Log 摘要，不截断 Problems）、Makefile 模式 `reportToUi:false`（不写 Build Log，输出原样）、`build.persistLog`、`compilergcc` 命令顺序（pre → 编译 → 链接 → post）。

## 验证

```powershell
npm.cmd run compile
node tests/run-all.js --group unit --filter build
node tests/run-all.js --group unit --filter script
node tests/run-all.js --group e2e --filter e2e-build
```

- 改脚本执行器：`tests/test-script-runner-exit.js`（失败即停 / pause 不阻塞 / onOutputLine 契约）。
- 改诊断解析或脚本输出：`tests/test-script-output-diagnostics.js`。
- 真实工具链问题优先用真实编译器/工具复现（如缺失输入文件、真实 `#error`），不要只靠 mock。

## 参考

- 经验卡：`docs/dev/experience/EXP-0001`（脚本挂起）、`EXP-0002`（脚本输出诊断）。
- 对齐语义：`docs/guide/alignment.md`（脚本失败语义/stdin、脚本输出诊断、结束判定）。
