---
id: EXP-0001
title: pre/post-build 脚本卡在 still running：失败后继续执行 + stdin 管道被 pause 挂住
date: 2026-12-17
version: 0.10.5
category: build
tags: [pre-build, post-build, script-runner, stdin, pause, fail-fast]
---

# EXP-0001 pre/post-build 脚本卡在 still running：失败后继续执行 + stdin 管道被 pause 挂住

> 一句话结论：构建脚本没有交互输入——子进程 stdin 必须接空设备；任一条脚本命令失败即停（对齐 CB），否则后续工具里的 `pause` 会把构建永久挂住。

## 现象

- pre-build 的第一条命令是用编译器 `-E` 把配置预处理成 `.bat`，配置头里的 `#error` 让它失败退出。
- 之后日志只反复出现 `[script i-N] still running (Xs)…` 心跳（每 5s 一次），永不结束；输出里能看到打包工具打印的「请按任意键继续. . .」。
- 同一个工程在 Code::Blocks 里直接报错退出，不会挂起。

## 根因

1. **失败后仍继续执行**：`src/build/scriptRunner.ts` 的 `runScriptCommands` 遇到 `!r.success` 只置 `ok = false`，继续跑后续命令；而 CB 的 `CompilerGCC::OnJobEnd`（`compilergcc.cpp:4005-4029`）在命令非 0 退出时 `m_CommandQueue.Clear()` 并终止构建。
2. **stdin 是永不关闭的管道**：`runScriptCommand` 的 `spawn` 未指定 `stdio`，stdin 默认是父进程持有、从不写入也不关闭的管道。后续打包工具因前置文件缺失打不开输入时调用 `system("pause")`（或脚本里的 `pause` / `set /p` / `choice`），永久等待按键 ⇒ 进程不退出，扩展只能打心跳。

## 修复

- `src/build/scriptRunner.ts`：
  - `runScriptCommand` 的 `spawn` 增加 `stdio: ['ignore', 'pipe', 'pipe']`（Windows `NUL` / POSIX `/dev/null`），stdout/stderr 仍实时流式读取。
  - `runScriptCommands` 改为失败即停：`if (!r.success) { ok = false; break; }`（含超时/非 0 退出）。
- 保留既有语义：`build.scriptExitGraceMs`、`build.scriptCommandTimeoutMs`、`plainCbLog` 不变。

## 验证

- `tests/test-script-runner-exit.js` 第 14 节：`node -e "process.exit(3)"` 后接的标记命令不执行、不打印 `[script 2-2]`；`pause` / `read x` 在 3s 内返回且无后台残留；`node tests/run-all.js --group unit --filter script` 全过（72 断言）。
- 真实打包工具（`riscv32-elf-xmaker.exe -b <缺失输入文件>`）：stdin 为打开管道时无限阻塞；改为空设备后约 0.2s 返回并打印 `Open file … error`。

## 可复用规则

- 构建/测试等非交互子进程，stdin 一律接空设备；不要依赖子进程「不会读 stdin」。
- 日志卡在心跳且出现「请按任意键继续 / Press any key」时，先查子进程 stdin 与工具内部的 `system("pause")`，不要先怀疑编译器卡死。
- 多命令脚本的失败语义对照 CB `OnJobEnd`：失败即停，后续命令不得启动。
- 真实工具验证比 mock 更有说服力：用一个缺失输入文件复现 0ms vs 无限阻塞。

## 相关

- [0.10.5 发布说明](../../release/0.10.5.md) · [对齐对照：脚本命令失败语义 / stdin](../../guide/alignment.md)
- 后续问题：[EXP-0002](./EXP-0002-script-output-diagnostics.md)（失败信息为何没进 Build Log）
