---
id: EXP-0005
title: 发版检查清单：版本标记、归档链接、根目录 VSIX 与 Release 工作流
date: 2026-12-17
version: 0.10.5
category: release
tags: [release, version-bump, docs-consistency, coverage-matrix, ci, marketplace]
---

# EXP-0005 发版检查清单：版本标记、归档链接、根目录 VSIX 与 Release 工作流

> 一句话结论：发版是「契约驱动」的批量同步——按 `tests/contract/test-doc-consistency.js` 与 `test-contract.js` 的规则逐项改，打包/归档后重跑契约，再提交、打 tag、盯 CI 与 Release。

## 现象

- 升版本号后 `npm run test:contract` 报错：D5 版本标记不一致、D4 相对链接断链、G3 根目录 VSIX 文件名版本不一致。
- 归档旧测试报告后，旧发布说明里的 `../testing/test-report-<旧版本>.md` 链接失效（D4 红）。
- GitHub Release 页面格式校验（`gen-release-notes.js --check`）要求固定章节顺序与绝对链接。

## 根因

- 版本号/文档标记分散在多处（`package.json`、`package-lock.json`、`README*.md`、`docs/README.md`、`docs/guide/usage*.md`、`agent-control*.md`、`agent-history*.md`、`docs/dev/setup*.md`、`progress.md`、`architecture.md`、`backlog.md`、`decisions.md`、`docs/testing/coverage-matrix.md`、`docs/testing/test-report-<ver>.md`、`CHANGELOG.md`、`docs/release/<ver>.md`、`docs/release/pages/<ver>.md`、`docs/release/00-index.md`）。
- 契约 G3 检查根目录 `originium-ide-*.vsix` 文件名必须与 `package.json` 版本一致：旧版 VSIX 留在根目录会直接让 contract 失败。
- 测试报告是「滚动文件」：新版本报告放到 `docs/testing/test-report-<ver>.md` 后，旧报告必须移入 `docs/testing/archive/` 并修正所有指向它的相对链接（包括归档报告自身的 `../strategy.md` 等链接）。

## 修复

发版按以下顺序执行（`release-workflow` skill 同款）：

1. `package.json`、`package-lock.json`（两处 version）→ 新版本号。
2. 全局替换文档里的旧版本标记（`README.md` / `README.en.md` / `docs/README.md` / `docs/guide/*.md` / `docs/dev/setup*.md` / `docs/dev/progress.md` 等），并更新 `architecture.md` / `backlog.md` / `decisions.md` 的「最近复核」描述。
3. `docs/testing/test-report-<旧版本>.md` → `docs/testing/archive/test-report-<旧版本>-archive.md`；修正旧 `docs/release/<旧版本>.md` 指向 archive 的链接；归档报告内部相对链接各上一级（`./strategy.md` → `../strategy.md`、`../release/…` → `../../release/…`、`./archive/…` → `./…`）；更新 `docs/testing/archive/README.md` 指针与索引行。
4. 新建 `docs/release/<ver>.md`、`docs/release/pages/<ver>.md`、`docs/testing/test-report-<ver>.md`；`docs/release/00-index.md` 加一行；`CHANGELOG.md` 顶部加 `## <ver> — YYYY-MM-DD`。
5. `npm.cmd run coverage:matrix` 重新生成 `docs/testing/coverage-matrix.md`（版本行 + 台账）。
6. 删除根目录旧 VSIX → `npm.cmd run package` 生成 `originium-ide-<ver>.vsix`；`code.cmd --install-extension originium-ide-<ver>.vsix --force` 并核对安装目录 `bundle/extension.js` 含本版改动。
7. 验证：`npm.cmd run compile`、`npm.cmd run test:contract`（3/3）、`node tests/run-all.js --group unit`、`npm.cmd run test:pack`、`node tests/contract/gen-release-notes.js --check`、`git diff --check`。
8. 提交（含 `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`）→ `git push origin main` → `git tag -a v<ver> -m "<ver>: …"` → `git push origin v<ver>`。
9. `gh run watch <run-id> --exit-status` 盯 CI 与 Release；Release 工作流会 `vsce publish --oidc` 发 Marketplace 并 `gh release create`；`gh release view v<ver>` 核对附件与 Latest。CI 失败优先修 CI。

## 验证

- 0.10.5 发版实测：contract 3/3（44 + 7 + 803）、unit `TOTAL=246 / FAIL=0 / SKIP=1`、e2e-build 48 pass、pack 17 断言、发布页 32 pass；GitHub Actions CI 与 Release 均 success，`Published robinmaomao.originium-ide v0.10.5.`。

## 可复用规则

- 先改 `package.json` 再跑任何契约；`npm run package` 前先删旧版本 VSIX，否则 G3 必红。
- 移动测试报告到 `archive/` 时，全仓 grep 旧报告路径并修链接；归档文件内部相对链接要按新层级重算。
- 文档版本号用全局替换后再逐项检查 `docs/README.md` 的目录树与链接。
- 发布页 `pages/<ver>.md` 用绝对 URL、固定章节顺序（概述 → 主题分节 → ✅ 验证 → ⚠️ 行为变化 → 📦 安装 → 📬 完整变更），`gen-release-notes.js --check` 必须过。
- 打 tag 前先确保 `main` 已推送且 CI 绿；Release 跑完必须核对 `gh release view` 的附件与 Latest 标记。

## 相关

- [0.10.5 发布说明](../../release/0.10.5.md) · [发布页](../../release/pages/0.10.5.md) · [release 索引](../../release/00-index.md) · [测试报告 0.10.5（归档）](../../testing/archive/test-report-0.10.5-archive.md)
