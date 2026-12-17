---
description: "Agent 控制面与 API 规范：toolRegistry 错误码/白名单、allowScripts 总闸、工作区快照与撤销、@codeblocks chat participant、LM Tools、MCP server、cb-cli 与随包 Skill。Use when editing src/api, src/lm, src/chat, src/mcp, src/agent, src/cli or skills/."
applyTo: ["src/api/**", "src/lm/**", "src/chat/**", "src/mcp/**", "src/agent/**", "src/cli/**", "skills/**"]
---

# Agent 控制面护栏

## 不变量

- **单一真相**：工具逻辑放在 `src/api/*`（`toolRegistry.ts` 注册与参数白名单、`projectService.ts`/`projectEdit.ts`、`buildService.ts`、`debugService.ts`、`runService.ts`、`compilerService.ts`、`exportService.ts`、`workspaceService` 等）；LM Tools（`src/lm/tools.ts`）、`@codeblocks` participant（`src/chat/`）、内嵌 MCP（`src/mcp/`）与 `cb-cli`（`src/cli/`）都只是 `invokeTool()` 的薄包装，不要复制实现。
- **错误码**：统一 `ControlError`（`asControlError`）→ `{ ok: false, error: { code, message, details } }`；已知错误码：`invalid-input`、`project-not-found`、`external-modified`、`build-busy`、`unsupported`、`compiler-missing`、`read-only`、`disabled` 等；参数校验失败给可操作的 details，不要抛裸 Error。
- **策略与安全**：`codeblocks.agent.enabled` 总闸默认开启；`codeblocks.agent.readOnly` 白名单（只读工具：`project_read`、`build_status`、`compiler list/info`、`workspace info/deps/list`、`debug state/stack/variables` 等）；未受信任工作区按关闭处理；`codeblocks.agent.allowScripts` 管构建脚本/自定义命令改动，未显式 `allowScripts: true` 一律拒绝；脚本执行不得绕过确认。
- **编辑副本**：项目编辑在深拷贝上进行（`loadForEdit` / `projectService`），任一条 op 校验失败不得把宿主内存模型改一半；`file.buildTargets` 必须引用真实目标；`addFile.weight` 0–100；`addVirtualTarget` 去重；`agentBuild` 互斥返回 `build-busy`。
- **变更历史与撤销**：`src/agent/historyStore.ts` / `historyCommands.ts` 记录 `.cbp` / `.workspace` 写入快照；只有最近一次可撤销，用户之后编辑过则拒绝（`external-modified`）；CLI/外部 MCP 调用无工作区历史，不可撤销；命令 `codeblocks.agent.history` / `undoLast` / `status` / `installSkill` 已注册在 `package.json`（改命令/设置要同步契约与 `docs/testing/coverage-matrix.md`）。
- **随包 Skill**：`skills/codeblocks-project/SKILL.md` 由 `chatSkills` 贡献并随 VSIX 打包（`src/features/agentSkill.ts` 的 `installAgentSkill` 安装到 `.github/skills/codeblocks-project` 或 `~/.copilot/skills/...`）；改它要同步 `tests/test-agent-skill.js` 与打包冒烟 `tests/pack/test-pack.js`。`.github/skills/` 是开发用 Skills，不进 VSIX。
- **调试**：`debugService` 状态机（start/continue/step/stop/evaluate、断点替换、停止等待器、会话回收）；`codeblocks_run` 默认 120000ms 超时；只读策略下 `evaluate` 仍拒绝。

## 验证

```powershell
npm.cmd run compile
node tests/run-all.js --group unit --filter agent
node tests/run-all.js --group unit --filter tool
node tests/run-all.js --group unit --filter cli
node tests/run-all.js --group unit --filter debug
npm.cmd run test:contract
```

## 参考

- 文档：`docs/guide/agent-control.md`、`docs/guide/agent-history.md`、`docs/guide/agent-recipes.md`、`docs/dev/architecture.md` §3.5。
- 经验库：`docs/dev/experience/INDEX.md`；已固定决策见 `docs/dev/decisions.md`（2026-11-06/19 各行）。
