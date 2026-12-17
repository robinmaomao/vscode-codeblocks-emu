---
description: "CI 失败排障：拉取 GitHub Actions 失败日志、定位根因、最小修复并定向验证。Use when a CI run failed or the user asks to triage/fix CI."
argument-hint: "GitHub Actions run id（留空则取最近一次失败）"
agent: "agent"
---

按 `.github/skills/root-cause-triage/SKILL.md` 排查 CI 失败（run id：`$ARGUMENTS`）：

1. 取失败运行与失败步骤日志：
   ```powershell
   gh run list --limit 10
   gh run view <run-id> --json jobs --jq '.jobs[] | "\(.name): \(.conclusion)"'
   gh run view <run-id> --log-failed
   ```
2. 对照 `.github/workflows/ci.yml` / `release.yml` 判断失败层（contract / unit / pack / e2e / publish / release）。
3. 本地复现同一命令（Windows PowerShell 用 `npm.cmd`）；定位根因（不要靠重跑掩盖）。
4. 最小修复源码或测试；运行最小定向测试 + 受影响全套（如 `npm.cmd run test:contract`、`node tests/run-all.js --group unit --filter <子串>`）。
5. 汇报：失败步骤、根因（文件:行）、修复摘要、验证命令与结果；按 `experience-capture` 新开/合并 `docs/dev/experience/EXP-*.md` 记录。
6. 除非用户明确要求，不要提交/推送；需要重跑时说明要重跑的工作流。
