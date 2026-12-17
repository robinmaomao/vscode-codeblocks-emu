---
description: "测试与 CI 规范：分层测试运行器、tests/test-*.js 约定、断言风格、vscode stub、临时目录、CI 工作流作业。Use when editing tests/** or .github/workflows/**."
applyTo: ["tests/**", ".github/workflows/**"]
---

# 测试与 CI 护栏

## 测试框架

- 运行器：`node tests/run-all.js --group <unit|contract|e2e|visual|perf|pack|host|all> [--filter <子串>]`；默认 unit = `tests/test-*.js`（自动发现，无需注册）；`KNOWN_MANUAL = test-writer.js` 为手工脚本。
- 新测试文件命名 `tests/test-<kebab>.js`（unit）或 `tests/contract/test-<kebab>.js`；脚本必须打印 `<名称>: N pass, M fail` 摘要并以 `process.exit(fail ? 1 : 0)` 门控；异常 `process.exit(1/2)`。
- 断言辅助统一 `check(name, cond, got, want)`；失败清单放最后（run-all 失败时只打印输出尾部 25 行）。
- 加载编译产物：`require('../dist/...')`；改 `src/` 先 `npm.cmd run compile`（`npm test` 的 pretest 会编译）。
- 需要 `vscode` 模块的单测：用 `Module._load` 拦截并返回 stub（参考 `tests/test-script-output-diagnostics.js`：`workspace.getConfiguration`、`window.createOutputChannel`、`Uri.file`、`Diagnostic`/`DiagnosticSeverity`、`Range`/`Position` 等）。
- 隔离与清理：临时目录用 `fs.mkdtempSync(path.join(os.tmpdir(), 'cb-…-'))` 并 `fs.rmSync(..., { recursive: true, force: true })` 清理；不要写仓库夹具（`test-project/` 只读）；不要依赖真实个人目录/真实工程标识；不引入新依赖。
- 真实工具链 E2E（`tests/e2e/`）需要 gcc/gdb/ar，CI 缺失工具链时自动跳过；Windows 用 `spawnSync` + `windowsHide: true`。
- 每轮改动的测试要**聚焦**：覆盖新行为与边界，不写只复述实现/常量的测试；优先在既有 `test-*.js` 追加小节（如 `test-script-runner-exit` 第 14/15 节）。

## CI（`.github/workflows/ci.yml`）

- 必跑作业 `core`（windows-latest，Node 24）：`npm ci` → `compile` → `bundle` → `bundle:search` → `bundle:agent` → `test:contract` → `npm test`（unit）→ `test:pack` → `coverage:matrix` 与 job summary（矩阵漂移仅告警）。
- `e2e` 作业：工具链探测通过后跑真实工程 E2E 与 `test-e2e-debug.js`；缺工具链跳过不判失败。
- `desktop` 作业：仅 `workflow_dispatch` / 每周 schedule 跑视觉/性能/宿主集成（continue-on-error）。
- Release 工作流（`.github/workflows/release.yml`）：push tag `v*` 或手动触发 → build → contract → unit → `vsce package` → `test:pack` → `vsce publish --oidc` → `gen-release-notes --emit` → `gh release create/edit`。CI fail 时优先取日志修根因，不要重跑掩盖。
- 新增/修改测试后如覆盖矩阵变化：`npm.cmd run coverage:matrix` 并同步 `docs/testing/test-report-<ver>.md` §2 台账。
