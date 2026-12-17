---
description: "发版：按 release-workflow skill 升版本号、更新文档/发布说明/测试报告、打包安装、提交并推送 tag 发布到 Marketplace 与 GitHub Release。Use when the user asks to release/bump version/publish."
argument-hint: "目标版本号（如 0.10.6）"
agent: "agent"
---

按 `.github/skills/release-workflow/SKILL.md` 执行发版（目标版本：`$ARGUMENTS`，若为空先询问用户）：

1. 先读取 `docs/README.md`「维护约定」、`docs/release/00-index.md`、`docs/dev/experience/EXP-0005-release-version-bump-checklist.md`。
2. 先检查工作区状态与测试基线；列出本轮发版包含的改动摘要（来自 `git log`/`git diff`），给出执行清单（计划模式：先让用户确认再改版本号与提交）。
3. 按 skill 第 1–2 节改版本号、CHANGELOG、发布说明/发布页、测试报告归档与链接、coverage matrix，并运行完整验证（compile、contract、unit、pack、e2e-build、gen-release-notes --check、ai:experience check、git diff --check）。
4. 删除旧 VSIX 后 `npm.cmd run package` 并本地安装核对。
5. 用户确认后：`git add -A` → `git commit`（含 `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`）→ `git push origin main` → `git tag -a v<ver> -m "<ver>: …"` → `git push origin v<ver>`。
6. `gh run watch <CI-run-id> --exit-status` 与 `gh run watch <Release-run-id> --exit-status` 盯两套工作流；**CI fail 优先修 CI**；`gh release view v<ver>` 与 `gh run view <release-run-id> --json jobs` 核对 Marketplace 发布与 GitHub Release 附件/Latest。
7. 汇报：版本号、提交 hash、CI/Release 结果、Marketplace 与 Release 链接、经验条目 ID。
