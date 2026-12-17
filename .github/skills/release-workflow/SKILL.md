---
name: release-workflow
description: "发版工作流：版本号同步、CHANGELOG/发布说明/发布页、测试报告滚动归档、coverage matrix、VSIX 打包安装、提交与 tag 推送、盯 CI 与 Release（Marketplace OIDC + GitHub Release）。Use when releasing a new version, bumping version, publishing to Marketplace, or fixing a release CI failure."
argument-hint: "目标版本号（如 0.10.6）"
---

# 发版工作流（Release Workflow）

> 只有在用户**明确要求发版/发布/提交推送**时执行；否则不要改版本号、不要提交/打 tag。

## 0. 前置

- 确认工作区改动已通过对应测试；读取 `docs/README.md`「维护约定」、`docs/release/00-index.md`、`docs/dev/experience/EXP-0005-release-version-bump-checklist.md`。
- 当前分支 `main`；生成 release notes 标题用**纯版本号**。

## 1. 版本号与文档标记

1. `package.json` 的 `version`、`package-lock.json` 两处 `version` → 新版本号。
2. 全局替换文档旧版本标记（`README.md` / `README.en.md` / `docs/README.md` / `docs/guide/usage*.md` / `agent-control*.md` / `agent-history*.md` / `docs/dev/setup*.md` / `docs/dev/progress.md` / `docs/testing/archive/README.md` 等）；更新 `docs/dev/architecture.md` / `backlog.md` / `decisions.md` 的复核说明。
3. 归档滚动测试报告：`git mv docs/testing/test-report-<旧>.md docs/testing/archive/test-report-<旧>-archive.md`；修正旧 `docs/release/<旧>.md` 与 `pages/<旧>.md` 指向 archive 的链接；修正归档报告内部相对链接（`./strategy.md` → `../strategy.md`、`../release/…` → `../../release/…`、`./archive/…` → `./…`）；更新 `docs/testing/archive/README.md` 指针与索引行（加旧版本行）。
4. 新建 `docs/release/<ver>.md`（里程碑说明，相对链接）、`docs/release/pages/<ver>.md`（GitHub Release 正文，**绝对 URL**，固定章节顺序：`## 概述` → 主题分节 → `## ✅ 验证` → `## ⚠️ 行为变化与升级提示` → `## 📦 安装`（含 `originium-ide-<ver>.vsix`）→ `## 📬 完整变更`；H1 `# Originium IDE for Code::Blocks <ver>`；日期行 `> 发布日期：YYYY-MM-DD ｜ 修复版（<上一版> → <ver>）`；结尾换行、无行尾空白）、`docs/testing/test-report-<ver>.md`（含 `## 2. 覆盖台账` 与矩阵一致）。
5. `docs/release/00-index.md` 加一行；`CHANGELOG.md` 顶部加 `## <ver> — YYYY-MM-DD` 条目（按现有风格：粗体要点 + 验证 + 未改变）。
6. 隐私：新文档不得包含真实工程名/宏名/个人目录（D6），用 `demo_config.h` 等占位符；经验库条目按 `experience-capture` 收口。

## 2. 生成产物与验证

```powershell
npm.cmd run compile
npm.cmd run coverage:matrix                 # 版本行 + 台账
Remove-Item originium-ide-<旧>.vsix -Force -ErrorAction SilentlyContinue
npm.cmd run package                         # 生成 originium-ide-<ver>.vsix（G3 要求根目录 VSIX 版本 == package.json）
code.cmd --install-extension originium-ide-<ver>.vsix --force
npm.cmd run test:contract                   # 3/3（含 D1–D6、G1–G3）
node tests/run-all.js --group unit          # 全量无头
npm.cmd run test:pack                       # 打包冒烟 17 断言
node tests/run-all.js --group e2e --filter e2e-build
node tests/contract/gen-release-notes.js --check
npm.cmd run ai:experience -- check
git diff --check
```

- 核对安装目录 `%USERPROFILE%\.vscode\extensions\robinmaomao.originium-ide-<ver>\bundle\extension.js` 含本版改动（如 `scriptOutputHandler`、`stdio: ["ignore","pipe","pipe"]`）。
- `git status --short` 只含预期文件；`docs/testing/coverage-matrix.md` 漂移已提交。

## 3. 提交、推送与发布

```powershell
git add -A
git commit -F <message-file>    # 末尾含 Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
git push origin main
git tag -a v<ver> -m "<ver>: <一句话主题>"
git push origin v<ver>
gh run list --limit 6
gh run watch <CI-run-id> --exit-status --interval 20
gh run watch <Release-run-id> --exit-status --interval 20
gh release view v<ver> --json name,tagName,isDraft,isPrerelease,publishedAt,url,assets --jq '{name,tagName,isDraft,isPrerelease,publishedAt,url,assets:[.assets[].name]}'
gh release list --limit 3
gh run view <Release-run-id> --json jobs --jq '.jobs[0].steps[] | "\(.conclusion)\t\(.name)"'
```

- Release 工作流（`.github/workflows/release.yml`）由 tag `v*` 触发：`vsce publish --oidc` 发 Marketplace + `gh release create/edit`；确认日志出现 `Published robinmaomao.originium-ide v<ver>.`、Release 为 Latest、附件 `originium-ide-<ver>.vsix`。
- **CI fail 优先解决 CI fail**：`gh run view <id> --log` 取失败步骤日志 → 修根因（本地复现）→ 重新验证 → 提交；需要重打 tag 时 `git tag -f` + `git push --force origin v<ver>`（仅未发布成功时）或按仓库约定处理。

## 4. 失败排查速查

| 现象 | 处理 |
|------|------|
| contract G3 根目录 VSIX 版本不符 | 删除旧 `originium-ide-*.vsix`，重新 `npm.cmd run package` |
| D4 相对链接断链 | 归档报告后全仓 grep 旧路径；归档文件内部链接按新层级重算 |
| D5 版本标记不一致 | 按 `test-doc-consistency.js` 报错文件逐个替换 |
| Release 发布失败 | 看 `gh run view --log` 的 Publish/Release 步骤；OIDC 权限在 workflow 已配置 `id-token: write` |
| 发布页格式 fail | `node tests/contract/gen-release-notes.js --check` 看具体条目 |
