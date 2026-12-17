# 架构与模块地图

> 目的：给后续功能开发一个稳定的落点说明。本文只描述**当前实现**与**已规划的拆分边界**，不重复用户文档。
> 基线：0.10.6（clangd 头文件宏上下文在配置头 `#error` 时仍可用后）。

## 1. 数据流

```mermaid
flowchart LR
  CBP[".cbp / .workspace"] --> Parser["src/model/parser.ts"]
  Parser --> Model["src/model/types.ts"]
  Model --> Writer["src/model/projectWriter.ts\nworkspaceSerializer.ts"]
  Writer --> XmlCodec["src/model/xml.ts\nTinyXML 转义/引号"]
  XmlCodec --> XmlText["src/model/xmlText.ts\n结构扫描/定点改写"]
  XmlText --> UnitText["src/project/unitText.ts"]
  XmlText --> WorkspaceWriter["src/model/workspaceWriter.ts"]
  Model --> Build["src/build/buildEngine.ts"]
  Model --> Debug["src/debug/gdbDebugAdapter.ts"]
  Model --> UI["src/ui/* 视图 / 面板"]
  Build --> CommandGen["src/compiler/commandGenerator.ts"]
  CommandGen --> CompilerXML["resources/compilers/options_*.xml"]
  CommandGen --> CompileDB["src/build/compileCommands.ts"]
  CompileDB --> HeaderCtx["src/tools/clangdHeaderContext.ts\n公共前置头 → -D 宏 + 定义位置"]
  HeaderCtx --> ClangdCfg["src/tools/clangd.ts\nconfig.yaml 头文件回退"]
  HeaderCtx --> MacroNav["src/tools/clangdMacroNavigation.ts\n宏定义索引 / DefinitionProvider"]
  Build --> Output["Build Log / Problems / 输出通道"]
  Debug --> DAP["VS Code Debug Adapter"]
  Writer --> TextIO["src/model/projectTextFile.ts\n编码 / BOM"]
  TextIO --> Atomic["src/model/atomicWrite.ts"]
```

- `.cbp` / `.workspace` 只经 `parser` 进入模型；保存只经 `projectWriter` / `workspaceSerializer`。
- 工程文本读写统一走 `model/projectTextFile.ts`：识别 UTF-8/GBK 与 BOM，canonical 覆盖时按原编码/BOM
  写回并把 XML 声明改成实际编码；新文件默认 UTF-8 无 BOM。
- XML 属性编解码只允许走 `model/xml.ts`（TinyXML 语义）；定点改写（Unit / workspace 依赖）只允许走
  `model/xmlText.ts` + `project/unitText.ts` / `model/workspaceWriter.ts`，不得再写正则手术。
- 构建命令由 `commandGenerator` 生成，`buildEngine` 负责状态机、进程执行与诊断解析。
- clangd 头文件上下文：`compileCommands` 产出真实编译命令 → `clangdHeaderContext` 识别公共前置头并用工程编译器展开宏，只保留头文件条件表达式使用的宏并转换为 `-D` 参数（不再生成/包含上下文头）→ `clangd` 写入 `config.yaml` 头文件回退片段。`-dD`（惰性：先扫工程头文件，缺失定义才调用编译器）同时提取宏的原始定义文件/行号，写入 `clangdMacroNavigation` 索引；`DefinitionProvider` 在预处理条件行命中宏时返回原始位置，其它位置交回 clangd。
- clangd 生成拆成「快照 + 应用」：`generateClangdForWorkspaceInternal` 收集编译命令、写 DB 并保存 `ClangdSnapshot`；`applyClangdSnapshot` 用快照重算宏上下文、写 `config.yaml`、按需重启。宏定义文件保存走快路径（`refreshMacroContextFast`：120ms 去抖 + 复用快照 + 200ms 立即重启），快照签名（`clangdSnapshotSignature`）覆盖 `CLANGD_GENERATED_KEYS`、编译器设置与工程/目标/文件集合，签名不一致才回退全量生成；应用层单飞 + 尾随合并，连续保存不会并发改索引。头文件扩展名与 `PathMatch` 由 `tools/clangdHeaderExtensions.ts` 统一提供，避免两处清单漂移。
- 调试由 `gdbDebugAdapter` 直接驱动 GDB/MI，DAP 事件交给 VS Code。
- 所有工程文件写入必须经 `projectTextFile` → `atomicWrite.writeFileAtomicSync`（保留编码/BOM 且避免截断）。

## 2. 目录职责

| 目录 | 职责 | 备注 |
|---|---|---|
| `src/model/` | `.cbp`/`.workspace` 模型、解析、序列化、编码/BOM 文本 I/O（`projectTextFile.ts`）、原子写、TinyXML 转义（`xml.ts`）、结构扫描/定点改写（`xmlText.ts`） | 纯逻辑优先，避免依赖 vscode |
| `src/compiler/` | 编译器 XML 加载、元数据（显示名/master 路径）、命令生成、宏展开、探测、缓存 | 与 CB `compilergcc` 对齐；`compilerMetadata.ts` 不执行 registry/外部命令 |
| `src/build/` | 构建状态机、输出解析、诊断、脚本、Makefile、无工程编译 | 可独立单测 |
| `src/debug/` | GDB/MI 会话、DAP 适配器、内存格式化 | 通过 `debugRegistry` 与 UI 解耦 |
| `src/project/` | 新建/导入/模板、递归添加、`<Unit>` 文本手术（`unitText.ts`） | 文件级操作 |
| `src/search/` | 工程内搜索、历史、worker | 只搜索已打开 `.cbp` |
| `src/tools/` | AStyle、TODO、书签、编码、clangd（配置 / 外部改动刷新 / 重启合并 / 头文件宏上下文 / 头文件扩展名唯一来源 `clangdHeaderExtensions` / 宏定义导航索引 `clangdMacroNavigation`）、Profiler、SymTab、Copy Strings、LRU | 多数为纯函数或可注入依赖 |
| `src/ui/` | TreeView / WebView 面板 / 状态栏菜单 | 展示层；面板含内联 HTML |
| `src/ui/webview/` | WebView 公共运行时（nonce/CSP/HTML 转义/JSON 注入） | 新面板必须复用 |
| `src/features/` | 从 `extension.ts` 拆出的命令/功能模块 | 通过依赖注入访问共享状态 |
| `src/extension.ts` | 激活、命令注册、共享状态编排（组合根） | 目标：只保留编排，不放大段实现 |

## 3. Feature 模块约定

从 0.8.155 起，新增/迁移的命令尽量放到 `src/features/`：

1. 导出 `registerXxxCommands(context, deps)`；
2. `deps` 只暴露该功能需要的 getter/回调，不直接 import `extension.ts`（避免循环依赖）；
3. 纯逻辑放 `src/tools/` / `src/model/`，feature 模块只做 vscode 接线；
4. 每个 feature 至少一个无头测试（纯逻辑）或宿主测试（命令注册/交互）。

已迁移示例：[toolCommands.ts](../../src/features/toolCommands.ts)（Copy Strings / Backtick Cache）、[workspaceCommands.ts](../../src/features/workspaceCommands.ts)（Save Project As / Workspace 生命周期）、[newProjectCommands.ts](../../src/features/newProjectCommands.ts)（New Build Target / New File）、[debugCommands.ts](../../src/features/debugCommands.ts)（Next Instruction / Examine Memory）、[autoVersioningCommands.ts](../../src/features/autoVersioningCommands.ts)（AutoVersioning 命令 + 构建钩子）、[profilerCommands.ts](../../src/features/profilerCommands.ts)（Profiler 运行/报告导出）、[projectManager.ts](../../src/features/projectManager.ts)（项目管理 QuickPick）。

## 3.5 Agent 控制面

```mermaid
flowchart LR
  Copilot["Copilot Chat / Agent mode"] --> LM["src/lm/tools.ts"]
  MCP["MCP client"] --> MCPServer["src/mcp/server.ts"]
  CLI["cb-cli"] --> Runtime["src/cli/runtime.ts"]
  Chat["@codeblocks participant"] --> Registry
  LM --> Registry["src/api/toolRegistry.ts"]
  MCPServer --> Registry
  Runtime --> Registry
  Registry --> Policy["src/api/agentPolicy.ts"]
  Registry --> History["src/api/agentHistory.ts + src/agent/historyStore.ts"]
  Registry --> BuildCore["src/build/buildProject.ts"]
  Registry --> Project["projectEdit / projectQuery / projectStore"]
  Registry --> Debug["debugService / debugShapes"]
  Policy --> Settings["codeblocks.agent.* + workspace trust"]
  History --> Storage["workspaceStorage/agent-history"]
```

- `src/api/*` 不依赖 vscode；三端（LM Tools / MCP / CLI）共用同一份参数校验、错误码与 handler。
- 策略集中在 `src/api/agentPolicy.ts`：总闸、只读白名单、脚本总闸；`invokeTool()` 是唯一拦截点。
- **变更历史**：`invokeTool()` 在 handler 前后调用 `ctx.history`（仅扩展注入）：`src/api/agentHistory.ts` 解析可能写入的 `.cbp` / `.workspace`，`src/agent/historyStore.ts` 保存快照 / `index.json` / `audit.jsonl`；历史写失败只记输出通道，不影响工具结果。CLI/MCP 不注入 history。
- 工具编辑在深拷贝上执行，写回走 `projectStore` / `persistProjectAndReload`；构建内核与 UI 共用 `build/buildProject.ts`。
- `src/mcp/provider.ts` 用 `process.execPath` 启动随包 `bundle/cb-mcp.js`，cwd = 首个工作区目录，因此工作区级开关生效；外部客户端需自行设置 cwd 并确认工作区可信。
- `contributes.chatSkills` 注册 `skills/codeblocks-project/SKILL.md`；`src/chat/participant.ts` 只做确定性命令包装，不绕过 `invokeTool` 策略；`/history` `/undo` 只调用扩展命令。
- 回归：`test-agent-policy`（策略）、`test-agent-history`（快照/撤销/审计）、`test-ai-tools-contract`（清单）、`test-mcp-server`（协议/门控）、`test-cli`、`test-chat-participant`、`test-agent-skill`、`host/suite/agent.tests.js`、`host/suite/agent-history.tests.js`。

## 4. 拆分路线（P3-1）

| 批次 | 目标 | 状态 |
|---|---|---|
| 1 | 纯逻辑模块：atomicWrite / xml / workspaceSerializer / noProjectCompile / memoryDump / copyStrings / profiler / symtab | ✅ 0.8.154 |
| 2 | 工具类命令拆到 `src/features/toolCommands.ts` | ✅ 0.8.155 |
| 2b | Profiler 命令编排拆到 `src/features/profilerCommands.ts` | ✅ 0.8.158 |
| 2c | 项目管理 QuickPick 拆到 `src/features/projectManager.ts` | ✅ 0.8.159 |
| 3 | 工程生命周期（open/close/reload/workspace/recent/status bar）→ `features/projectManager.ts` | ◐ 0.8.155：workspace 生命周期 + New 命令已拆出；open/close/reload/recent/status bar 待拆 |
| 4 | 构建/运行/清理/编译命令 → `features/buildCommands.ts` | ☐ 待排期 |
| 5 | 调试辅助命令/寄存器/内存 → `features/debugCommands.ts` | ◐ 0.8.155：指令级步进 / Examine memory 已拆出；寄存器/attach/detach 等待拆 |
| 6 | 菜单/面板/设置入口 → `features/uiCommands.ts` | ☐ 待排期 |

每批只移动代码、不改行为；每批独立 PR，跑 `npm test` + `test:contract` 后再进入下一批。

## 5. WebView 约定

- 所有内联 `<script>` 必须带 `nonce`，CSP 用 `cspMeta(nonce)`（`src/ui/webview/common.ts`）。
- 动态数据注入脚本使用 `jsonForScript()`，禁止把未转义 JSON 直接拼进模板。
- 面板 HTML 变更后必跑：`test-html-syntax.js`、`test-webview-panels.js`、`test-i18n-webview.js`。
- 客户端 `esc()` 仍保留在模板内（沙箱脚本无法 import 宿主模块）；宿主侧 HTML 拼接使用 `escapeHtml`。

## 6. 性能基线

- 激活耗时：`[Code::Blocks] Activation completed in {0}ms`（输出通道 debug 级）。
- `detect.autoOpen=off` 时激活/工作区变化跳过全量 `findFiles`，仅保留状态栏入口与增量 watcher。
- compile/link 右键切换只更新模型字段并刷新单节点（`projectTreeProvider.refreshFile`），不再重解析整个工程。
- 构建/解析基准见 [性能基准](../testing/performance-baseline.md)，预算门禁按 `min` 判定。
