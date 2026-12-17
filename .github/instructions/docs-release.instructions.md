---
description: "文档与发布规范：双语成对、版本标记同步、测试报告滚动/归档、发布页固定格式、隐私占位符、D1–D6 契约。Use when editing docs/**, README*.md, CHANGELOG.md, release notes or test reports."
applyTo: ["docs/**", "README*.md", "CHANGELOG.md"]
---

# 文档与发布护栏

## 契约（`tests/contract/test-doc-consistency.js`，改完必跑 `npm.cmd run test:contract`）

- **D1 / D1b 覆盖矩阵**：`docs/testing/coverage-matrix.md` 由 `npm.cmd run coverage:matrix` 生成，禁止手改；`docs/testing/test-report-<ver>.md` 的 `## 2. 覆盖台账` 必须与矩阵汇总逐行一致（总数/已覆盖/覆盖率）。
- **D2 性能基准**：`docs/testing/performance-baseline.md` 与 `tests/perf/baseline.json` 同步，只通过 `npm.cmd run perf:baseline` / `perf:report` 更新。
- **D3 命令存在性**：`README.md` 与 `docs/` 顶层文档里的 `node tests/xx.js` / `npm run xx` / `npm test` 必须存在；新增 npm 脚本后再写进文档。
- **D4 相对链接**：`docs/**/*.md` 与 `README.md` 的 `](...)` 相对目标必须存在；移动/归档文件时全仓 grep 旧路径并修复（归档报告内部链接要按新层级重算）。
- **D5 版本标记**：`package.json` version 必须等于：`docs/testing/test-report-<ver>.md` 文件名与 H1、`docs/testing/coverage-matrix.md` 第 7 行「数据来源 v<ver>」、`docs/guide/usage.md`「版本：<ver>」与 `originium-ide-<ver>.vsix`、`docs/dev/progress.md`「当前版本 **<ver>**」与 VSIX 文件名。
- **D6 隐私**：`docs/**/*.md`、`README*.md`、`CHANGELOG.md` 禁止真实工程名/文件名/宏名/个人目录；禁用清单以 `tests/contract/test-doc-consistency.js` 的 `PRIVACY_DENY` 与 `docs/README.md`「敏感信息约定」为准（`tools/ai/experience.js check` 使用同款规则）。统一占位符：`demo_config.h`、`demo_unit.c`、`demo_app.c`、`FEATURE_X`、`demo workspace`、`D:\work\demo-workspace`、`SDK_DEMO_BOARD_TEST_20260101`。

## 双语与索引

- 面向用户的文档：`usage.md` / `usage.en.md`、`settings.md` / `settings.en.md`、`agent-control.md` / `.en.md`、`agent-history.md` / `.en.md`、`agent-recipes.md` / `.en.md`、`recommended-extensions.md` / `.en.md`、`docs/dev/setup.md` / `setup.en.md`；改一边同步另一边。`docs/dev/` 其余文档与发布说明为中文。
- 新增文档要进 `docs/README.md` 目录树与对应表格；新增经验条目由 `npm.cmd run ai:experience -- index` 生成 `INDEX.md`。
- 历史归档（`docs/testing/archive/`、`docs/release/archive/`）：只做脱敏与链接修正，不改写历史结论。

## 发版（仅用户明确要求时）

1. 版本号：`package.json`、`package-lock.json`（两处）；全局替换文档旧版本标记；更新 `architecture.md` / `backlog.md` / `decisions.md` 复核说明。
2. 归档滚动测试报告：`docs/testing/test-report-<旧>.md` → `docs/testing/archive/test-report-<旧>-archive.md`；修旧 `docs/release/<旧>.md` 与归档报告内部相对链接；更新 `docs/testing/archive/README.md`。
3. 新建 `docs/release/<ver>.md`、`docs/release/pages/<ver>.md`、`docs/testing/test-report-<ver>.md`；`docs/release/00-index.md` 加行；`CHANGELOG.md` 顶部加 `## <ver> — YYYY-MM-DD`。
4. 发布页（`docs/release/pages/<ver>.md`）：H1 `# Originium IDE for Code::Blocks <ver>`、`> 发布日期：YYYY-MM-DD ｜ 修复版（<上一版> → <ver>）`、必备章节顺序 `## 概述` → 主题分节 → `## ✅ 验证` → `## ⚠️ 行为变化与升级提示` → `## 📦 安装`（含 `originium-ide-<ver>.vsix`）→ `## 📬 完整变更`；**所有链接用绝对 URL**；跑 `node tests/contract/gen-release-notes.js --check`。
5. `npm.cmd run coverage:matrix`；删除根目录旧 VSIX → `npm.cmd run package`（G3 要求根目录 VSIX 文件名版本 == `package.json`）；`code.cmd --install-extension originium-ide-<ver>.vsix --force`。
6. 验证：`npm.cmd run compile`、`npm.cmd run test:contract`、`node tests/run-all.js --group unit`、`npm.cmd run test:pack`、`git diff --check`。
7. 提交（含 `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`）→ `git push origin main` → `git tag -a v<ver> -m "<ver>: …"` → `git push origin v<ver>` → `gh run watch <run-id> --exit-status` 盯 CI 与 Release（OIDC 发 Marketplace + GitHub Release）；CI 失败优先修 CI；`gh release view v<ver>` 核对附件与 Latest。
