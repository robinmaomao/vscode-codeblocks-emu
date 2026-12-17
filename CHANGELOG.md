# 更新日志（Changelog）

本文件记录**正式版**里程碑；近期 dev 迭代的逐轮发布说明见 [`docs/release/`](./docs/release/)（`0.8.xx-dev.md`），
`0.8.76`–`0.8.128` 的 dev 说明已合并归档到 [`docs/release/archive/`](./docs/release/archive/)；版本号与维护约定见 [`docs/release/00-index.md`](./docs/release/00-index.md)。

## 0.10.6 — 2026-12-17

> 修复版：clangd 头文件宏上下文在配置头触发 `#error` 时不再被整体丢弃（`-E -dM`/`-dD` 退出码非 0 但 stdout 完整仍接受）。

- **修复（头文件宏上下文 `preprocessor-failed`）**：单独打开配置头时 clangd 的头文件回退片段里没有任何 `-D` 宏（`createProjectHeaderMacroContext` 返回 `macroCount: 0, reason: "preprocessor-failed"`），导致 `config.h` 把算法开关置 1 后配置文件头里的 `#if (A + B) > 1` / `#error` 分支被 clangd 判为未激活（灰显），与真实编译的报错不一致。根因是 `src/tools/clangdHeaderContext.ts` 的 `runMacroDump` 把「退出码非 0」一律视为失败，而 GCC/Clang 的 `-E -dM` / `-E -dD` 在 `#error` 时仍把完整宏表/行标记写到 stdout。
- **修复方式**：新增 `definitionMode` 参数；启动失败、被信号终止、`status` 非数字或 stdout 为空仍判失败（缺头文件等致命错误 stdout 为空）；退出码非 0 时只有 stdout 确为有效转储才接受——`-dM` 需含 `#define <NAME>` 行，`-dD` 需含 `# <line> "<file>"` 行标记。`cachedMacroDump` 透传 `definitionMode`；缓存键与失效逻辑不变。
- **效果**：配置头触发 `#error` 的工程仍能生成完整的 `-D` 宏上下文与宏定义导航（真实工程复核 251 个 `-D`、约 5.8 KB、251 个定义、0 冲突 0 丢弃），clangd 的头文件活跃分支与真实编译器一致，并按真实宏值报出 `#error` 诊断；不影响正常工程。
- **测试**：`test-clangd-header-macro-context` 新增真实 GCC `#error` 用例（非 0 退出但 stdout 有宏表、生成 `-D` 取到最终值、`-dD` 定义行号正确、注入后分支一致）与缺头文件负例（仍 `preprocessor-failed`），61 → 68 断言。
- **文档**：新增本版发布说明/发布页/测试报告；同步版本标记与 `docs/dev/experience/EXP-0006`（经验卡）。
- **未改变**：命令 **142** / 设置 **100** / 视图 6 / 键位 34；`codeblocks.clangd.suppressHeaderDiagnostics` 等 clangd 设置语义不变。
- 验证：契约 **3/3**（44 + 7 + 803）、无头 **TOTAL=247 / FAIL=0 / SKIP=1**、clangd 定向 13/13、e2e 构建 **48** 断言、打包冒烟 **17** 断言。

## 0.10.5 — 2026-12-17

> 修复版：pre/post-build 脚本失败即停、stdin 接空设备不再卡在「仍在运行」，脚本输出进入统一诊断解析管线（Build Log / Problems 可跳转）。

- **脚本失败即停（对齐 CB）**：`runScriptCommands` 任一条脚本命令返回非 0（含超时）后立即停止，不再执行后续命令并判构建失败（对齐 Code::Blocks `OnJobEnd` 清空命令队列并终止构建，`compilergcc.cpp:4005-4029`）。
- **脚本 stdin 接空设备**：脚本子进程的 `stdio` 改为 `['ignore', 'pipe', 'pipe']`（Windows `NUL` / POSIX `/dev/null`），stdout/stderr 仍实时流式读取；脚本或构建工具里的 `pause`、`set /p`、`choice`、`system("pause")` 等交互等待立即 EOF 返回，不再永久卡在 `still running` 心跳。
- **脚本输出诊断解析**：`BuildEngine` 抽取 `processOutputLine` 统一处理编译输出与脚本输出（`parseLine` 每行只跑一次）；新增 `scriptOutputHandler` 把脚本输出行送入同一管线——error/warning 分级写输出通道（保留两空格缩进，普通通道带 ❌/⚠ 标记）、发布 Problems 诊断（绝对路径 URI 可跳转）、进入 Build Log 结构化诊断（受 `maxReportedErrors` 预算约束、自动聚焦首个错误）；项目级 pre/post、目标级 pre/post 与 CommandsOnly 目标 5 处调用点全部接入。
- **不误报**：普通文本、`In file included from …` 上下文与源码摘录行不产生诊断；Makefile 模式（`reportToUi:false`）不写 Build Log，保持既有行为。
- **测试**：新增 `test-script-output-diagnostics`（22 断言：分级标记、Problems URI/行列、Build Log 结构化诊断、预算截断、普通/上下文行不误报）；`test-script-runner-exit` 新增失败即停、`pause` 不阻塞与 `onOutputLine` 契约（72 断言）。
- **文档**：使用说明（中英）与对齐对照补充脚本失败即停、stdin 空设备与脚本输出诊断解析；新增本版发布说明与测试报告。
- **未改变**：命令 **142** / 设置 **100** / 视图 6 / 键位 34；`codeblocks.build.scriptExitGraceMs`、`scriptCommandTimeoutMs`、`plainCbLog` 语义不变。
- 验证：契约 **3/3**（44 + 7 + 803）、无头 **TOTAL=248 / FAIL=0 / SKIP=1**、e2e 构建 **48** 断言、打包冒烟 **17** 断言；真实 `xmaker` 缺失输入文件时约 0.2s 返回并报错。

## 0.10.4 — 2026-12-15

> 修复版：clangd 头文件宏上下文改为 `-D` 注入，宏的 Go to Definition 回到原始头文件。

- **不再生成上下文头**：`clangdHeaderContext` 把公共前置头中筛选出的宏转换成 `-DNAME=value`（空宏为 `-DNAME=`，函数宏保留参数表），不再生成 `header-context/context-*.h`，也不再写 `-include`。
- **宏定义导航**：`-E -dD` 提取宏的原始定义文件/行号，新增 `clangdMacroNavigation` 索引与 `DefinitionProvider`；宏定义头（如 `demo_config.h`）里的宏的 Go to Definition 回到原头文件，未命中宏时继续交给 clangd。
- **实时刷新**：保存头文件或外部 create/change/delete 触发重算；先更新导航索引，`-D` flags 变化才重写 clangd 配置并重启，只有行号变化时只更新索引；关闭 `headerMacroContext` 或关闭工程时清理索引。
- **宏修改即时生效**：生成拆成「快照 + 应用」两步；宏相关文件（定义文件、工程头、工程/SDK include 目录下的文件、改了 `#include` 的源文件）保存后按 120/250ms 去抖走快应用并 200ms 内重启 clangd；宏分析用会话级缓存与 mtime/size 指纹（改宏定义头只重跑 1 次 `-dM`，改 `.c` 仍命中缓存），`-dD` 惰性。
- **触发面与文件名/扩展名无关**：`-dD` 解析到的任意扩展名定义文件（含`.def`/无扩展名/工程外 SDK 文件）都有 watcher；非 C 扩展名走 per-file watcher（有上限），工程外定义文件纳入 `-dM` 失效指纹；`-D` 超长时按使用次数保留并留痕。
- **导航精度**：`DefinitionProvider` 只在 `#if/#ifdef/#ifndef/#elif` 条件行接管，同名变量/形参/成员仍由 clangd 处理；覆盖 `c/cpp/cuda-cpp/objective-c/objective-cpp`。
- **多工程/共享文件**：同名宏按文档所属工程解析；共享文件按活动工程消歧，根目录重叠且 `-D` 上下文不同仍安全跳过。
- **兼容性**：`-D` 宏值在 YAML 中使用单引号；Windows 命令行长度有保守上限；旧 `context-*.h` 自动清理。
- 验证：定向测试覆盖 `-D` 转换、`-dD` 解析、多工程导航、宏缓存与即时刷新接线；真实 GCC/clangd 23.1.3 验证 `textDocument/definition` 不再返回缓存目录、hover 仍识别宏；60 个头文件的临时工程实测「冷 679ms / 热 41ms / 改 `config.h` 后 237ms」。

## 0.10.3 — 2026-12-14

> 修复版：`.cbp` / `.workspace` 写入路径规范化（对齐 Code::Blocks 25.03 / TinyXML）。

- **统一 XML 编解码**：新增 `src/model/xml.ts` 作为唯一转义入口，按 TinyXML `EncodeString` / `TiXmlAttribute::Print` 处理 `& < > " '`、控制字符与十进制/十六进制实体；属性原值含双引号时改用单引号包裹。
- **结构扫描器**：新增 `src/model/xmlText.ts`，做引号、注释、CDATA、处理指令感知的标签定位与属性读写，替代分散的正则改写；Unit / workspace 依赖写回只改目标片段，未命中的字节保持不变。
- **canonical 序列化**：`projectWriter` 严格对齐 `ProjectLoader::ExportTargetAsProject`——项目/目标/Unit 的元素顺序、默认值省略规则、`CommandsOnly` 不写输出块、Unit 按文件名排序、`UnitsGlob` 原位透传、Extensions 排序并跳过空元素；注释与未知节点保留。
- **边界修复**：不再误命中 `<UnitsGlob>`、插件数据内嵌套的 `<Unit>`；workspace 依赖写回兼容单引号、实体、单行与 CRLF；`preserve` 模式除目标 `compile` / `link` 片段外逐字节相同。
- **有意差异**：CB 会丢弃未建模节点与注释，扩展保留以避免破坏插件数据；不复刻 CB `def_file` 依赖 `imp_lib` 的条件笔误。
- **编码/BOM 收口**：所有 `.cbp` / `.workspace` 写入沿用原 UTF-8/GBK 与 BOM；canonical 的 XML 声明同步实际编码，新文件默认 UTF-8 无 BOM（CB 固定 UTF-8）。
- **测试**：新增 `test-xml-text`（18）、`test-writer-cb-order`（26）、`test-project-encoding`（36）；更新 Unit / workspace / roundtrip / unknown-node 回归。
- **文档**：更新架构、移植经验、决策（D-23）、进度与使用说明；新增本版发布说明与测试报告。
- **未改变**：命令 **142** / 设置 **99** / 视图 6 / 键位 34；`preserve` 的启用/禁用语义不变。
- 验证：契约 **3/3**（44 + 6 + 803）、无头 **TOTAL=243 / FAIL=0 / SKIP=1**、打包冒烟 **17** 断言、发布页 **30** pass；本地安装 0.10.3 通过。

## 0.10.2 — 2026-12-01

> 修复版：内置搜索不再被自动写入的构建产物排除项隐藏（`search.exclude` 只删不加）。

- **修复（内置搜索搜不到构建产物）**：`autoExcludeBuildOutputs` 曾把产物 glob（`**/Output/bin/**`、`**/obj/Debug/**`、`**/.deps/**` …）**成对**写进**用户级** `search.exclude`，于是**所有工作区**的固件目录（如链接器生成的 `map.txt`、`res.h` / `xcfg.h` 等生成头文件）都被内置搜索隐藏。搜索排除对文件监视器与 `workspace.findFiles` 都没有作用，构建期防护完全来自 `files.watcherExclude`，因此现在**只写 `files.watcherExclude`、绝不写 `search.exclude`**（构建期监视防护与 rg 风暴修复保持不变）。
- **修复（旧数据迁移）**：升级后自动清理旧版写进 `search.exclude` 的条目（同一作用域内与 `files.watcherExclude` 成对且形状匹配的旧生成物），静默执行并给一次可「撤销」的通知；`globalState` 门控只跑一次。工程检测前后各跑一轮（先靠成对识别，再按已打开工程的精确 glob），单边存在或形状不匹配的条目一律保留。
- **新增命令**：`Code::Blocks: 检查搜索排除项`（`codeblocks.checkSearchExclusions`，共 **142** 个命令）—— 按作用域列出 `search.exclude` 条目、标出疑似旧版自动生成项并可一键移除（不动 `files.watcherExclude`）。
- **文案/文档**：`codeblocks.excludeBuildOutputs` 更名为「从文件监听中排除构建产物」，设置 `codeblocks.build.autoExcludeOutputs` 描述同步说明「绝不写 `search.exclude`」；FAQ 新增「内置搜索搜不到 `map.txt`」排查条目。
- **未改变**：`files.watcherExclude` 的产物宽 glob、7 个构建/清理入口的自动排除、`PROJECT_SCAN_EXCLUDE` 与 Project Search 视图行为全部保持原样。
- 验证：契约 **3/3**（44 + 6 + 795）、无头 **TOTAL=239 / FAIL=0 / SKIP=1**、打包冒烟通过；新增 `test-search-exclude-migration` **11** 断言，`test-watcher-exclude` 增至 **80** 断言。
- 清单：命令 142 / 设置 99 / 视图 6 / 键位 34 / LM Tools 11 / MCP provider 1 / chat participant 1 / chat skill 1。

## 0.10.1 — 2026-11-30

> 功能版：clangd 外部改动诊断刷新（外部改写 / 窗口焦点兜底 / 配置变化重启）。

- **外部改动刷新**：工作区 C/C++ 文件 create/change/delete（含 Linux 大小写变体）→ 400ms 去抖 → 向 clangd 发送一次 `textDocument/didSave`，重解析全部已打开文件；不写盘、不重启、不重建索引；本地保存有 2s 宽限，构建中只登记、构建结束补跑。
- **根因**：clangd 的 `workspace/didChangeWatchedFiles` 不会重跑已打开文件诊断，只有 `onDocumentDidSave` 会 `reparseOpenFilesIfNeeded`；vscode-clangd 也不注册源文件 watcher。
- **手动命令**：新增 **Code::Blocks: Refresh clangd Diagnostics**（`codeblocks.refreshClangdDiagnostics`），漏事件（`files.watcherExclude` / 网络盘等）时无需重启即可刷新。
- **焦点兜底**：窗口重新获得焦点时补发一次重解析（10s 节流），覆盖工作区外 SDK 头、网络盘与被 watcher 排除的目录。
- **配置变化重启**：生成的用户配置实际变化，或工程 `.clangd` / 用户 `config.yaml` 被外部编辑 → 合并重启 clangd（`restartOnConfigChange`，默认开；启动恢复期间跳过）；扩展自身写入有 2s 宽限。
- **加固**：watcher 按 clangd 安装状态/开关动态创建销毁；同步抛错与异步拒绝均被捕获并留痕；刷新判定改用 `workspace.textDocuments`。
- **设置**：新增 `codeblocks.clangd.refreshOnExternalChange`、`codeblocks.clangd.restartOnConfigChange`（默认均 `true`）。
- **限制**：clangd 后台索引仍不监听外部改动（诊断会刷新，跳转/符号可能陈旧直到重启）；工作区之外的 `.clangd` 不在 watcher 覆盖范围。
- 验证：契约 **3/3**（44 + 6 + 789）、无头 **TOTAL=238 / FAIL=0 / SKIP=1**、宿主 **40/40**、打包冒烟通过；新增 `test-clangd-external-refresh` **54** 断言。
- 清单：命令 141 / 设置 98 / 视图 6 / 键位 34 / LM Tools 11 / MCP provider 1 / chat participant 1 / chat skill 1。

## 0.10.0 — 2026-11-26

> 功能版：Agent 变更审计与一键撤销（本地历史 / 字节级快照 / 冲突保护）。

- **更名**：项目名改为 **Originium IDE for Code::Blocks**，扩展 ID 为 `robinmaomao.originium-ide`，VSIX 为 `originium-ide-0.10.0.vsix`；命令/设置前缀 `codeblocks.*` 不变，已有配置无需迁移。
- **变更历史**：`invokeTool()` 统一记录所有工具调用到工作区 `audit.jsonl`；对 `.cbp` / `.workspace` 写入保存变更前字节快照（`agent-history/snapshots`），不写工程目录、不进 Git。
- **撤销**：新增 **Code::Blocks: Agent Change History…** 与 **Code::Blocks: Undo Last Agent Change**；每个文件仅允许撤销最新一条；撤销前校验文件哈希，外部修改默认拒绝、二次确认可强制覆盖；构建/调试中拒绝。
- **Chat**：`@codeblocks /history`、`@codeblocks /undo`。
- **设置**：`codeblocks.agent.history.enabled`（默认 `true`）、`codeblocks.agent.history.maxEntries`（默认 `50`，5–200）；默认 14 天保留。
- **安全**：未受信任工作区不采集；历史写入失败不影响工具结果；CLI / 外部 MCP 不提供跨进程撤销。
- **文档**：新增 `docs/guide/agent-history.md` / `.en.md`；Agent 控制/recipes/settings/usage/architecture/decisions/progress 同步；新增 `test-agent-history` 与宿主 `agent-history.tests.js`。
- 验证：契约 **3/3**（44 + 6 + 777 断言）、无头 **TOTAL=237 / FAIL=0 / SKIP=1**、宿主 **40/40**、打包 **17 断言**、`test:all` **251 / 0 失败 / 1 SKIP**。
- 清单：命令 140 / 设置 96 / 视图 6 / 键位 34 / LM Tools 11 / MCP provider 1 / chat participant 1 / chat skill 1。

## 0.9.3 — 2026-11-20

> 功能版：Agent 控制面上手体验与安全护栏（Agent Skill / `@codeblocks` / 确认文案 / 脚本总闸）。

- **Agent Skill**：随包 `skills/codeblocks-project/SKILL.md` + `contributes.chatSkills`；新增 **Code::Blocks: Install Agent Skill…**，支持工作区 `.github/skills/` 与用户 `~/.copilot/skills/`，已存在时确认覆盖。
- **`@codeblocks` Chat participant**：`/read` `/build` `/fix` `/debug` `/status` `/help`，复用 `invokeTool` 策略；不替代 Agent 模式的自主编辑。
- **Agent 状态**：**Code::Blocks: Agent Status** 显示信任/总闸/只读/脚本策略/工具数/CLI/MCP/Skill 路径，可复制。
- **确认文案**：写入、运行、调试变更、导出、工作区 open/close/setActive 前显示 `confirmationMessages`；只读与 `dryRun` 不打扰。
- **安全**：新增 `codeblocks.agent.allowScripts`（默认 `false`），脚本字段需设置开启 + 单次 `allowScripts: true`；MCP `readOnlyHint` 明确为工具级保守标注。
- **文档**：Agent 指南补 5 分钟上手、权限矩阵、CLI/MCP 路径、安全档、排障与 Skill；新增 `agent-recipes.md` / `.en.md`。
- 清单：命令 138 / 设置 94 / 视图 6 / 键位 34 / LM Tools 11 / MCP provider 1 / chat participant 1 / chat skill 1。

## 0.9.2 — 2026-11-19

> 补丁版：0.9.0 合入 Agent 控制面后的九轮复查修复（构建 / 运行 / 调试 / 工程编辑跨端一致性）。

- **构建**：显式指定「当前平台不支持」的目标由静默成功改为 `unsupported` 失败（`targetPlatformSupported` 供守卫与早退共用，虚拟目标按成员并集判定）；`build_status` 无构建时错误码 `no-build`；clean 统一走 `cleanProjectTarget`（make 分支补 `Make:` 日志、`code === null` 记为失败）；make 已最新时不再递增自动版本号。
- **挂起（P1）**：agent 构建路径的产物排除通知改为 `{ notify: 'interactive' }`，无人应答时不再永久 `await`（此前会让 `build` 挂起且 `timeoutMs` 失效）。
- **运行**：`cwd` 相对路径按**工程目录**解析（此前按宿主进程 cwd，常为 `C:\Windows\System32`）；默认超时 `DEFAULT_RUN_TIMEOUT_MS`（120s）。
- **调试**：`state/stack/variables/evaluate/start/breakpoints` 三端响应统一归一化（`src/api/debugShapes.ts`），gdb 帧 `level` 兼作 `id`；`variables`/`evaluate` 支持 `frameId`；`setBreakpoints` 改为替换语义（多余断点 `-break-delete`）；`stop`/`dispose` 清理断点与等待器；`start` 失败回收 gdb（`ENOENT` → `compiler-missing`，CLI 退出码 4）；`continue`/`step` 在断点处不再返回旧的停止状态，支持 `timeoutMs`。
- **工程编辑**：`buildTargets` 引用未知目标 → `invalid-input`；`addFile.weight` 限 0–100；目标名与 `file.buildTargets` 去重、类型校验；`renameFile` 重名拒绝；`preserve` 模式 XML 转义与路径规范化；`loadForEdit` / `projectService` 改深拷贝，应用失败不再污染宿主内存模型。
- **工程读取**：`project_read` 未知 `target` → `invalid-input`；`uniqueFiles` 按平台大小写归一。
- **导出**：`makefile` 默认写 `Makefile.cb`（显式 `out` 指向工程 Makefile 时拒绝）并原子写；`compile_commands` 默认目录与 `out` 按工程目录解析；`systemIncludes` 贯通导出。
- **Agent / CLI / MCP**：只读白名单补 `debug` 的 `state`/`stack`/`variables`；CLI `--json` 失败亦输出 JSON、退出码全量映射（1/3/4/5 + `no-build`）、USAGE 补全、`debug` 透传 `--timeout`；MCP provider 声明 `cwd`、`tools/list` 增加 `annotations`；`capabilities.untrustedWorkspaces.supported=false`。
- **编译器**：C/C++ 语言标准参数抽为 `compiler/languageFlags.ts` 并纳入编译器缓存键（切换标准即时生效）。
- 验证：契约 3/3（44 + 6 + 745）、无头 **TOTAL=244 / FAIL=0 / SKIP=1**、E2E 7/7（新增 CLI 调试真实 gdb 8 断言）、视觉 26/26、性能 13/13、打包 16 断言、宿主 37/37；清单不变（命令 136 / 设置 93 / 视图 6 / 键位 34 / LM Tools 11）。
## 0.9.1 — 2026-11-19

> 补丁版：clangd 重启路径可靠性修复（合并 0.9.0 后复查发现）。

- **单飞（P2）**：`createClangdRestartCoalescer` 在一次 `restart` 未结束时不再并发排期，改为结束后补跑一次（尾随）；
  避免慢重启（等 Starting 最长 20s + 稳定期 + 撞车重试）被下一次叠上来，再次触发 `command 'clangd.applyFix' already exists`。
- **跳过留痕（P1）**：执行层在「未安装 clangd 扩展 / 扩展未激活 / 客户端已停止」时输出明确日志，不再与「正在重启」日志互相矛盾。
- **有限重试（P4）**：客户端迟迟未就绪时按 2s / 4s 重试最多 2 次（`nextClangdRestartRetry`），不再静默丢弃一次必要重启；手动重启与停用扩展会清理未到期重试。
- **文案对齐（P3）**：`skip-config-only` 日志改为「启动恢复期间仅配置变化」，不再声称 clangd 仍在启动。
- **整洁（P5）**：模块分节注释、合并重复 import、`restartClangdReason` 复用 `ClangdRestartReason` 类型。
- 回归：`test-clangd-restart`（29 断言）、`test-clangd-restart-decision`（21 断言）、`test-clangd-startup-restore`（A6+B6）；
  命令/设置/键位/视图计数不变（136 / 93 / 34 / 6）。

## 0.9.0 — 2026-11-19

> 正式版：合入 Agent 控制面（LM Tools / MCP / CLI），构建内核下沉为 UI 与 Agent 共用的唯一实现。

- **Agent 控制**：11 个 `languageModelTools`（`project_read` / `project_edit` / `project_file` / `project_target` / `build` / `build_status` / `run` / `debug` / `compiler` / `export` / `workspace`）+ `mcpServerDefinitionProviders`（`bundle/cb-mcp.js`）+ 独立 CLI（`bundle/cb-cli.js`）；总闸 `codeblocks.agent.enabled`、只读 `codeblocks.agent.readOnly`，未受信任工作区强制按关闭处理。
- **共享内核**：`src/build/buildProject.ts` 成为唯一构建实现（UI / LM Tools / CLI / MCP 同源），保留审计轮的链接期诊断定位、`maxReportedErrors` 截断、自动版本号与 makefile 语义。
- **架构**：`src/api/*`（工程读改/构建/运行/调试/导出/编译器）、`src/lm/tools.ts`、`src/mcp/*`、`src/cli/*`、`src/compiler/compilerFactory.ts` 抽出；`extension.ts` 保留宿主接线。
- **clangd**：窗口重载恢复多工程时合并为一次生成；启动恢复期间「仅配置变化」跳过重启（`decideClangdRestart`），并与既有重启合并器共存。
- **兼容性（破坏性）**：`engines.vscode` 由 `^1.85.0` 抬到 `^1.102.0`（LM Tools / MCP provider API 要求）。
- **规模**：命令 136 / 设置 93（新增 `codeblocks.agent.*`）/ 视图 6 / 键位 34 / LM Tools 11 / MCP provider 1。

## 0.8.160 — 2026-11-19

> 体验版：独立功能审计修复轮（F-01 / F-04…F-13；F-02 / F-03 按决定不执行）。

- **新建工程覆盖保护（F-01）**：目标目录已有同名文件时逐文件确认并默认保留，不再整目录覆盖。
- **HeaderGuard（F-04）**：只为头文件生成/更新 include guard，源文件不再插入。
- **Open Include File（F-05）**：支持系统头（`<vector>` 等）与工程内后缀补全，`#include` 跳转不再落空。
- **TODO 扫描器（F-06）**：按语言识别注释起始符（`#` / `REM` / `::` / `.S` 预处理守卫）。
- **i18n（F-07…F-10）**：构建日志 `Target up to date` / `Make:` 与调试门控提示改走词条；补齐 WebView / 运行目标面板词条，新增英文 UI 守卫。
- **文档计数与测试体系（F-11 / F-12）**：修正键位/词条/菜单计数；10 个 print-only 脚本补断言与退出码；新增 112 命令入口冒烟。
- **工程名校验（F-13）**：拒绝 `.` / `..` / 结尾点或空格 / Windows 保留名。
- 规模不变：命令 136 / 设置 91 / 视图 6 / 键位 34；无头脚本 217。

## 0.8.159 — 2026-11-19

> 体验版：项目管理菜单拆分与架构收敛。

- `showProjectManager` / `buildManagerItems` 从 `extension.ts` 移入 `src/features/projectManager.ts`，通过 `ProjectManagerDeps` 注入依赖。
- 新增 `test-project-manager-feature.js` 回归守卫；命令/设置计数不变。

## 0.8.158 — 2026-11-19

> 体验版：Profiler 命令拆分与架构收敛。

- `profileTarget` / 报告导出从 `extension.ts` 移入 `src/features/profilerCommands.ts`，通过 `ProfilerCommandDeps` 注入依赖。
- gprof 解析/格式化/CSV/HTML 保持在 `src/tools/profiler.ts`；新增 `test-profiler-commands.js` 回归守卫。
- 无用户可见功能/设置变更；命令 136 / 设置 91。

## 0.8.157 — 2026-11-19

> 体验版：AutoVersioning/Profiler 正确性 + 编译器元数据与全量资源。

- **AutoVersioning**：内容不变不重写 `version.h`；构建会话去重；`do_auto_increment`/`ask_to_increment` 生效；Bump/Generate 更新 manifest；SVN 字段、Changes Log、version.h 加入工程。
- **Profiler**：拒绝旧 `gmon.out`；`gprof -A --separate-files` 回退；CSV/HTML 原子写。
- **编译器**：`compiler_*.xml` 显示名/路径元数据；补齐 CB options/metadata；修正 `extends`；新增 OpenWatcom/Cygwin/MSYS2/TDM/LCC/DMD/GDC/gfortran 探测。
- 规模不变：命令 136 / 设置 91；无头测试 210。

## 0.8.156 — 2026-11-19

> 体验版：Profiler 完整化 / AutoVersioning / 编译器资源扩展 / 推荐扩展文档。

- **Profiler**：gprof call graph 解析与输出、`gprof -A` 源码注解独立输出通道、CSV/HTML 报告导出、完成后 QuickPick。
- **AutoVersioning**：`.cbp <Extensions><AutoVersioning>` 读写；AutoVersioning… / Bump Version / Generate Version Header 命令；构建前生成 `version.h`，成功后递增 `BUILDS_COUNT`；支持 C/C++、前缀、命名空间、`#define`、manifest 同步。
- **编译器资源**：新增 TCC、Borland C++ 5.5/5.82、Digital Mars、ARM ELF GCC、PowerPC EABI GCC 的选项/探测资源。
- **推荐扩展**：新增 Doxygen / 打印 / Fortran / 环境变量 / 单库 nm / Valgrind 配套扩展文档（不重复实现）。
- 规模：命令 136 / 设置 91 / 视图 6 / 快捷键 34；无头测试 210。

## 0.8.155 — 2026-11-18

> 体验版：P3 架构与健壮性批次。

- **WebView CSP nonce**：五个面板内联脚本改用 nonce，新增 `src/ui/webview/common.ts` 公共运行时。
- **`.cbp` 未知节点透传**：Project / Target / Unit 插件自定义 XML 与 Unit 未知 Option 属性保存不丢。
- **激活扫描优化**：`detect.autoOpen=off` 跳过激活期全量扫描；新增激活耗时日志。
- **Feature 拆分**：`src/features/{toolCommands,workspaceCommands,newProjectCommands,debugCommands}.ts`；新增 [架构与模块地图](docs/dev/architecture.md)。
- 测试：无头 207、契约 / WebView / 未知 XML / 项目检测全绿。

## 0.8.154 — 2026-11-18

> 体验版：Code::Blocks 剩余功能缺口 + 健壮性收口。

- **Workspace 生命周期**：Save Project As…、Save/Save As/Close Workspace、Open default workspace；关闭最后一个工程清理工作区状态。
- **`.workspace` 外部修改检测**：watcher + 焦点兜底，Reload/Ignore；只重载变化工程。
- **无工程编译编码**：默认扩展自管进程 + UTF-8/GBK 逐行解码；`noProjectCompile.useTaskTerminal` 可回退。
- **健壮性**：`.cbp`/`.workspace` 原子写；单元路径 XML 转义（`&` 等）；`package.json` 调试属性/工具说明 nls。
- **New / Debug / Tools**：New Build Target/File；Next Instruction / Step Into Instruction / Examine Memory；Backtick Cache、Copy Strings、Profiler (gprof)、SymTab 跨库符号；Makefile CompileFile/DistClean。
- 规模：命令 133 / 设置 90 / 视图 6 / 快捷键 34；无头测试 205。

## 0.8.153 — 2026-11-18

> 体验版：状态栏 Menu 显示优化 + 168 项逐项对齐 Code::Blocks。

**Menu 显示**

- **图标 100% 覆盖**：除分隔线外每项都有语义 codicon；修复 `Undo` 的非法 `undo`（改为 `discard`）与 70 项缺图标；新增 VS Code 1.85 codicon 白名单回归。
- **子菜单/返回/面包屑**：label 末尾统一 `$(chevron-right)`；每个子层级第一项为“返回”，标题显示 `Code::Blocks › File › …`。
- **description 统一**：只保留“快捷键 · 不可用原因”，不再混入“子菜单”文案；开启按 description/detail 过滤。
- **一级收敛**：固定 9 个顶级菜单；Recent Files / Recent Projects / Workspace Build Order 移入 File。
- **标签修正**：11 条中英混排译文、`Copy` / `Duplicate` 重名、`Project tree` → `Project Tree` 等。

**结构与 CB 对齐**

- 按 `main_menu.xrc` / `compiler_menu.xrc` / `debugger_menu.xrc` / `projectmanagerui.cpp` / 插件 `BuildMenu` 重排 File / Edit / View / Search / Project / Build / Debug / Tools / Settings。
- TODO List → View、Export Makefile → Build、Find Selected / Goto changed line → Search、Remove Files / Save Project / Close Project / Project Properties 补齐。
- 新增 Debugging Windows 子菜单；Debug Information 更名 Information；Tools 自定义工具插到 Configure Tools 之前；Settings clangd 维护入口收拢为子菜单。

**可用性**

- 修正 `needsProject`；新增 `needsWorkspace` / `needsDebugSession`；Categorize 用 check / list-flat 图标表示状态。
- Settings 的 Editor / Compiler / Debugger / Build 过滤串改为扩展作用域 + 对应设置组。
- Export compile_commands 无工程、AStyle / Open Include File 无编辑器时给出提示。

- 验证：`npm test` **TOTAL=196 FAIL=0 SKIP=1**；契约 **3/3**；E2E **6/6**；视觉 **26/26**；性能 **13/13**；打包 **15 断言**；宿主 **24/24**；i18n 11/11。
- 发布说明见 [`docs/release/0.8.153.md`](./docs/release/0.8.153.md)。

## 0.8.152 — 2026-11-16

> 体验版：Build options / Properties 第二轮逐项对齐 Code::Blocks（源码级复核 + 人工复核调整）。

**Build options**

- **Compiler Flags ↔ Other linker options**：勾选参数的 `additionalLibs` 改为**整串**写入 `Other linker options`（旧实现错写进 Link libraries 且按空格拆分）；载入时按整串反向勾选并从文本隐去；取消勾选而文本仍保留时弹 `Enable compiler flags?`（Yes 保留 / No 移除）。
- **构建脚本提示**：工程或任一目标存在构建脚本时显示 CB 的 `lblBuildScriptsNote` 红字。
- **Linker executable**：只在目标作用域渲染（CB `Show(m_pTarget != nullptr)`），工程作用域整行隐藏；文案为 `Auto detect / Use C compiler / Use C++ compiler / Use linker`。
- **Custom variables**：Add/Edit 改为 `EditPairDlg` 式键值对话框（键名正则、目录浏览、含空格询问引号、独立删除/清空确认）。
- **覆盖层按钮**：属性面板内的 Build options 覆盖层改为 `确定 | 取消`（取消丢弃本次修改）；独立面板保持 `保存 | 保存并关闭 | 还原设置`。
- **编译器切换**：未保存改动先问「应用改动后再切换？」（是/否/取消）；目标作用域提示建议完整重建；工程作用域询问是否同步所有目标。

**Properties**

- **目标类型切换**（`OnProjectTypeChanged`）：GUI/Console → `.exe`、Dynamic → `.dll`+`libExtension`+`.def`、Static → `libExtension`+`lib` 前缀、Native → `.sys`，非动态类型清空 Import/Definition；与 CB 一致**不看**自动前缀/扩展名勾选，含 `$(...)` 宏的名字也追加扩展名。
- **目标命名**（`ValidateTargetName`）：Add / Rename / Duplicate 先询问名称（复制默认 `Copy of <title>`），拒绝空名、重名、与虚拟目标同名、非法字符。
- **列表点击**：`collectTargetForm` / `collectVTForm` 不再在 `change` 时重建列表，修复「编辑字段后第一次点击另一个目标无效」。
- **联动与展示**：自定义 Makefile 下 `Selected file properties` 恢复可用；脚本 `↑/↓` 需「有选中且条目数 > 1」；`导入库文件名 / 定义文件文件名` 空值改为灰色占位符（CB 为空，占位符不写盘）。
- **脚本校验**：按 CB `DoCheckScripts` 三行文案列出全部问题（`Invalid build script:` / `First seen in:` / `Error:`），成功显示 `All scripts seem to be valid!`，并保留多行显示。
- **视觉/文案**：依赖/构建选项按钮左对齐；类型 0 改 `GUI application`；补「执行结束时暂停」tooltip；红字按 CB 分行；双击目标/文件行的快捷入口。

**Set Programs' Arguments**

- 程序参数换行保存时替换为空格（`TargetListData::SetExecParameters`）。

- 验证：`npm test` **TOTAL=195 FAIL=0 SKIP=1**；契约 3/3；E2E 6/6；视觉 **26/26**；打包 15 断言；VSIX 0.8.152 打包 / 安装通过。
- 发布说明见 [`docs/release/0.8.152.md`](./docs/release/0.8.152.md)；测试结果见 [`docs/testing/archive/test-report-0.8.152-archive.md`](./docs/testing/archive/test-report-0.8.152-archive.md)。

## 0.8.151 — 2026-11-12

> 体验版：工程属性 / 构建选项 UI 二次精修（严格对齐 CB `project_options.xrc`），并补齐工程右键菜单与保存/展开能力。

**Properties 版式（按 CB XRC 重排）**

- **Project settings**：去掉 3 张分组卡片，改为 CB 的单张 2 列 FlexGrid；`执行目录` 回到 Makefile 右列子行；PCH 改为「标签 + 标题为 `策略` 的 radio box」；`对象文件名生成` / `检查外部修改的文件` 改为「左标签 + 右复选框 + 红字」；`工程的依赖… / 工程的构建选项…` 置于左下（CB 在 stretch spacer 之后）。
- **Build targets**：`Build target files:` 从跨栏移回右栏（`Selected build target options` 下方）；左侧按钮加弹簧分组，↑/↓ 使用 SVG 箭头；标签补冒号与 CB 静态分隔线；列表去掉图标。
- **Build scripts**：左右 1:2；`校验所有已附加脚本` 移到左栏工程概览树下方；脚本列表右侧上下 spin。
- **Notes / C/C++ parser**：去卡片、内容撑满；**Debugger** 子标签改用 Build options 同款 `.bo-subtabs`。
- **按钮/控件统一复用 Build options**：页签 `.bo-tabs/.bo-tab`（去图标）、页脚 `.bo-footer/.bo-toolbar/.bo-status`、操作行 `.bo-actions`、↑/↓ `.bo-move-buttons`、模态 `.bo-modal*`；控件 24px / 字号 12px / 行距 4px；`保存` 用 `default` 描边。
- **还原设置**：Build options 与 Properties 都新增「还原设置」（丢弃未保存修改，回到上次保存值）；底部按钮补描边；Linker settings 包入 CB 卡片；Linker executable 工程级只读展示并说明「按目标保存」。

**工程右键菜单（对齐 CB 顺序）**

- 分组顺序改为 `00_save` / `01_files` / `02_find` / `03_tree` / `04_build` / `05_options` / `06_extra`；补 `Save Project` / `Close Project` / `Remove Files…` / `Project Tree ▸ (Expand All / Collapse All)`。
- **Expand All 修复**：VS Code 只对新元素采用 `collapsibleState`；改为清空工程树节点缓存重建并 `reveal({expand:true})` 兜底；该状态为一次性，工程重载/重新分组后不再把用户折叠的节点顶开。

**WebView 模态修正（沙箱不含 `allow-modals`）**

- Debugger 搜索目录「添加/编辑」改用面板内 `askText` 模态（原 `window.prompt` 在 WebView 中静默失效）。
- 「还原设置」改用面板内 `confirmBox` 确认（原 `window.confirm` 恒为 false，按钮点了没反应）。

**其他**

- i18n 补齐 `Target:`、`Selected build target options`、`策略`、`Makefile：`、目标字段等中英词条；英文界面无中文残留。
- 文档：usage(.en) §7.3/§7.5 更新面板版式与环境变量入口。

- 验证：`npm test` **TOTAL=189 FAIL=0 SKIP=1**；`npm run test:contract` 3/3（44 + 6 + 707 断言）；`npm run test:e2e` 6/6；`npm run test:visual` 18/18（基线重生成）；`npm run test:pack` 1/1（15 断言）。
- 发布说明见 [`docs/release/0.8.151.md`](./docs/release/0.8.151.md)；测试结果归档见 [`docs/testing/archive/`](./docs/testing/archive/README.md)（0.8.151 无独立报告）。

### main 分支追加（2026-11-14，未单独发版）

> 版本号保持 0.8.151，仅同步到 `main`，不创建 GitHub Release。

- **启用联动**：Properties 的 `执行目录` / 导入库 / 定义文件 / `创建导入库` / `.DEF` / 「执行结束后暂停」按 CB 规则联动；Build options 自定义 Makefile 隐藏三页、**Commands only** 四页灰显、Link libraries 与 Search directories 支持 **Ctrl/Shift 多选**、未安装编译器整体禁用。
- **Build options 严格对齐**：删除 CB 没有的 `Extensions` 页、Project custom variables 文本域、`Dist-clean` 与 `Silent build`（后两者 XRC 中隐藏，保存时派生）；Make 页只留 Build / Compile / Clean / Ask；`externalDeps` / `additionalOutput` 只在「依赖…」编辑。
- **Set Programs' Arguments…**：新增 CB `SelectTargetDlg` 同款对话框（目标列表 / 默认执行目标 / 程序参数 / 宿主程序 + 浏览 / 在终端中运行），写回 `default_target` 等字段；库与仅命令目标未勾选终端时直接 `spawn`；`runHostApplicationInTerminal` 默认改为 false。
- **Selected file properties…**：按 CB `ProjectFileOptionsDlg` 重写为 General / Build / Advanced 三页（统计与对象名对齐 `CountLines`/`SetObjName`、只读切换 `chmod`、按编译器保存自定义构建、自动生成文件禁用后两页），新增 `src/model/fileStats.ts` 与 6 张视觉基线。

**第二轮 CB 逐项对齐（Build options / Properties）**

- **Compiler Flags ↔ Other linker options**：勾选参数的 `additionalLibs` 改为**整串**写入 `Other linker options`（原先错写进 Link libraries 并按空格拆分）；载入时按整串反向勾选并从文本隐去；取消勾选而文本仍保留时弹 `Enable compiler flags?`（Yes 保留 / No 移除），对齐 `OptionsToText` / `TextToOptions`。
- **Build options 细节**：补齐工程/目标存在构建脚本时的 `lblBuildScriptsNote` 红字；`Linker executable` 行在工程作用域整行隐藏（CB `Show(m_pTarget != nullptr)`），文案改为 `Auto detect / Use C compiler / Use C++ compiler / Use linker` 并补 tooltip；Custom variables 改为 `EditPairDlg` 式键值对话框（键名正则、目录浏览、含空格询问引号、独立删除/清空确认）；嵌入式覆盖层按钮改为 `确定 | 取消`；编译器切换补三重询问（未保存改动、目标重建提示、工程同步所有目标）。
- **Properties 细节**：目标类型切换按 `OnProjectTypeChanged` 改写扩展名/前缀（GUI·Console→`exe`、Dynamic→`dll`+`a`+`def`、Static→`libExtension`+`lib` 前缀、Native→`sys`）并对非动态类型清空 Import/Definition（与 CB 一致不受「自动生成文件名前缀/扩展名」勾选影响；含 `$(...)` 宏的文件名也在末尾追加扩展名）；新增/重命名/复制目标都先询问名称并按 `ValidateTargetName` 校验（重名 / 虚拟目标 / 非法字符）；修复「编辑字段后第一次点击另一个目标无效」（`collectTargetForm` 不再重建列表）；`Selected file properties` 在自定义 Makefile 下恢复可用；`导入库文件名 / 定义文件文件名` 的空值改为灰色占位符提示默认宏（CB 为空）；构建脚本校验改用 CB 三行文案并保留多行显示；`工程的依赖… / 工程的构建选项…` 改为左对齐；目标类型 0 文案改 `GUI application`；补「执行结束时暂停」tooltip、红字按 CB 分行、脚本 ↑/↓ 语义与双击目标/文件快捷入口。
- **Set Programs' Arguments**：保存时把程序参数中的换行替换为空格（`TargetListData::SetExecParameters`）。
- 验证：`npm test` **TOTAL=195 FAIL=0 SKIP=1**；契约 3/3；E2E 6/6；视觉 **26/26**；打包 15 断言。

## 0.8.150 — 2026-11-12

> 功能版：工程右键 `Build options…` / `Properties…` 完整移植 Code::Blocks。

**Build options / Properties 移植**

- **入口**：工程/目标节点右键新增 `Build options…`（`codeblocks.compilerOptions`，标题由「Compiler Options…」改为「Build options…」）与 `Properties…`；独立面板与属性面板内的覆盖层共用同一套视图，保存链路只有一份。
- **视图对齐 CB**：左侧工程/目标树 + 右侧 Selected compiler 字段 + 六个页签（编译器设置 / 链接器设置 / 搜索目录 / 构建前·后步骤 / 自定义变量 / `"Make" commands`）；标志按分类分组、右侧复选框与参数列、底部红色右键提示；链接库与其它链接器选项并排、↑/↓ 在左；搜索目录的子页签位于 Policy 上方。
- **Compiler Flags 右键菜单**：`新建参数…` / `修改参数…` / `删除参数` / `仅 C 参数…` / `仅 C++ 参数…` / `展开所有分类` / `折叠所有分类`（对齐 `compileroptionsdlg.cpp` 菜单）。新增设置 `codeblocks.compiler.customFlags`（自定义参数）、`codeblocks.compiler.flagOverrides`（覆盖/隐藏内置参数，清空即恢复）、`codeblocks.compiler.languageFlags`（仅 C / 仅 C++，覆盖 XML `<Sort>` 基线），设置项 85 → **88**。
- **`"Make" commands`**：CB 在 XRC 中隐藏 `Dist-clean` 与 `Silent build` 并派生 Silent build；本版按方案 1 显示但只读——Silent build 始终为 `<build> > $(CMD_NULL)` 并随 Build 刷新，Dist-clean 仅在工程已有非默认值时只读显示，保存时对工程与目标统一重算。
- **Selected compiler 自动匹配**：`<Option compiler="riscv32-v2" />` 自动落到 `RISCV32-V2`（id 精确 → 忽略大小写/连字符 → 名称匹配）；未注册编译器显示「(未找到)」而非静默回退，空值回退扩展默认编译器。
- **Properties**：6 个页签（工程设置 / 构建目标 / 脚本 / 备注 / C/C++ 解析器选项 / 调试器）；文件属性改为模态并支持工程树文件右键直达（选中 + 滚入可视区）；脚本页签对 `<Script file>` 做 Squirrel 语法校验（不执行）；解析器页签读写 `<code_completion><search_path add>`。
- **解析/写回修复**：`<ExtraCommands>` 无 `Add` 时不再提前返回（`<MakeCommands>` 得以解析）；写回保留未建模字段与 legacy `<Build><Option>` 子节点、显式空串视为清空；`listCompilers` 排除 `options_common_*.xml`；过期目标快照先整体校验再落字段（`Target not found`）并在工程重载时关闭面板；Squirrel 校验器不再把字符串字面量当运算符。
- 验证：`npm test` **TOTAL=188 FAIL=0 SKIP=1**；`npm run test:contract` 3/3；`npm run test:e2e` 6/6；`npm run test:visual` 18/18（基线按新 UI 重生成）；`npm run test:pack` 1/1。
- 发布说明见 [`docs/release/0.8.150.md`](./docs/release/0.8.150.md)；测试结果见 [`docs/testing/archive/test-report-0.8.150-archive.md`](./docs/testing/archive/test-report-0.8.150-archive.md)。

## 0.8.148 — 2026-11-11

> 修复版：Build Log（诊断来源 `build`）里编译/链接错误点击不跳转。

**Build Log 诊断跳转**

- **现象**：`codeblocks.clangd.buildLogDiagnostics = build` 时，部分错误条目点击无反应、构建结束也不自动跳；常见于链接期 `undefined reference`（`src/main.c:(.text+0x9)` / `obj/x.o:(.text+0x9)`）与 `ld.exe` / `collect2.exe` 等工具输出。
- **根因**：诊断定位的「无改善」判断拿**剥掉 `:(section)` / `:line` 的 token** 做比较，文件本来就对但行号推不出来时返回 `undefined`，调用方回退到带段名的原始路径（永不存在）；对象文件 `.o/.obj` 链接阶段一定存在，被直接当成跳转目标；无源码位置的条目仍按可点击渲染，`openTextDocument` 失败后静默。
- **修复**：`resolveDiagnosticLocation` 改用原始 token 比较；`.o/.obj` 只作为「找同名源码」的线索（工程索引 + 同目录源码回退），绝不返回对象文件；Build Log / Problems 统一过滤不可导航位置（伪工具名、构建产物、残留段名、不存在的文件），无源码位置条目显示「无源码位置（链接器/工具输出）」且不挂跳转命令；`codeblocks.openLocation` 失败弹出可见警告。
- **ANSI**：统一清理子进程行输出中的颜色转义（CSI/OSC），`-fdiagnostics-color=always` 的工程不再因颜色码导致整行解析失败。
- 验证：`npm test` **TOTAL=188 FAIL=0 SKIP=1**；`npm run test:contract` 3/3；`npm run test:e2e` 6/6（链接期诊断 9 断言）；`npm run test:pack` 1/1。
- 发布说明见 [`docs/release/0.8.148.md`](./docs/release/0.8.148.md)；测试结果见 [`docs/testing/archive/test-report-0.8.148-archive.md`](./docs/testing/archive/test-report-0.8.148-archive.md)。

## 0.8.147 — 2026-11-11

> 体验版：Project Search 的 Text 结果排版对齐 VS Code 内置 Search，并修复切换视图后另一种模式的搜索记录丢失。

**工程搜索体验（Project Search）**

- **Text 结果对齐内置 Search**：匹配行改用界面字体（`--vscode-font-family`）与 `--vscode-font-size`；工程头 / 文件行 / 匹配行统一 **22px** 行高；行号右对齐、按本批最大行号位数定宽（`--cb-line-num-ch`，等宽数字），不再占用固定列，代码左边缘不随位数跳动；Text 模式不再单独覆盖工程头/文件行/徽标尺寸，与 Files 模式完全一致。
- **预览长度**：新增 `TEXT_PREVIEW_LENGTH = 120`（原 200），窄侧栏可少滚动；`maxPreviewLength` 显式传参仍可覆盖。
- **Files 模式补回「搜索」按钮**：仅在 Text 模式搜索进行中替换为「停止」；`.controls` 改 `flex-wrap: nowrap`，`#scope` 用 `flex: 0 1 auto` 先压缩，`Files / Text / Search / All projects` 保持同一行（≤240px 兜底才换行）。
- **搜索记录保持**：侧边栏隐藏（切到 Explorer）会销毁 webview，新增 `postCachedResults()` 在 `ready` 时回放两种模式最近一次的 `fileResults` / `textResults`（含 `matchCount`），**不重跑扫描**；缓存 query 与当前 query 不一致时不回放，当前模式无缓存且查询非空时才回退重跑。
- **状态行按模式记忆**：`S.summary = { files, text }`，切换模式恢复各自摘要，不再显示另一模式的统计。
- **`Keep history` 开关修正**：`.switch` 加 `box-sizing: border-box`（外框此前被边框撑成 30×18，滑块底边多 1px、开启态右侧少走 2px），`border-radius` 9px → 8px，滑块四周留白对称。
- **Files 模式选项置灰**：文件搜索恒不区分大小写、不支持正则/全字匹配，`Aa` / `Ab` / `.*` 在 Files 模式 `disabled` 并提示「仅内容模式有效」，Text 模式恢复原 tooltip。
- 验证：`npm test` **TOTAL=188 FAIL=0 SKIP=1**；`npm run test:contract` 3/3；`test-project-search-view-html.js` 24/24、`test-project-search-view-provider.js` 24/24、`test-i18n-webview.js` 21/21。
- 发布说明见 [`docs/release/0.8.147.md`](./docs/release/0.8.147.md)；测试结果归档见
  [`docs/testing/archive/`](./docs/testing/archive/README.md)（0.8.147 无独立报告）。

## 0.8.146 — 2026-11-10

> 修复版：clangd `#ifdef` 关闭区域（inactive regions）不再变暗。

**修复（clangd inactive regions）**

- **现象**：宏定义头（如 `demo_config.h`）里 `#define FEATURE_X 0` 等宏关闭的代码（`demo_config.c` 中的 `#if FEATURE_X` 块）**不变暗**；保存头文件也不刷新，关闭/重开文件或重载窗口才恢复。
- **根因**：clangd 服务端一直在发送 `textDocument/inactiveRegions`（clangd 22.1.6 日志可见），问题在 vscode-clangd 的装饰生命周期——`LanguageClient.restart()` 复用同一客户端与 Feature，停止阶段 `clear()` 只 `dispose()` 装饰类型却**不清空字段**，重启后重建条件 `if (!this.decorationType)` 永远为假 ⇒ 装饰永不重建，`applyHighlights` 用已释放的类型 `setDecorations` ⇒ 不变暗。
- **为何 0.8.144 才出现**：0.8.144 为修复 `command 'clangd.applyFix' already exists`，把自动重启从「`clangd.restart` 命令（销毁旧客户端、创建全新客户端/Feature）」改为「`LanguageClient.restart()`（复用同一客户端/Feature）」，第一次踩中该缺陷；0.8.143 及更早版本（含 0.8.141/0.8.142）不复制 Feature，因此从未出现。
- **修复**：新增 `src/tools/clangdInactiveRegions.ts`，监听 clangd 客户端状态——`Stopped`/`Starting` 时释放并清空装饰类型与区域缓存，`Running` 时装饰类型缺失则重建并重新应用已收到的区域；本扩展每次重启 clangd 后立即触发一次。不改 clangd 扩展本体、不改用户设置、不改诊断/补全/编译数据库。
- 验证：新增 `tests/test-clangd-inactive-regions.js` **22 断言**；`npm test` **TOTAL=188 FAIL=0 SKIP=1**；`npm run test:contract` 3/3 通过（设置项仍为 85）。

## 0.8.145 — 2026-11-09

> 由 `feat/project-search` 通过 PR 合并的正式版。

**工程内搜索（Project Search）**

- **修复（pre/post-build）**：Windows 宿主若设置 `NoDefaultCurrentDirectoryInExePath`，cmd 不再搜索当前目录，批处理内的 `call libs_copy.bat`（同目录脚本）会报“不是内部或外部命令”。现在执行 `.bat` / `.cmd` 时把脚本目录加入子进程 `PATH`，恢复“脚本同目录优先”的查找语义，同时不关闭该安全设置；工程脚本无需修改。
- 验证：`test-script-runner-exit.js` **62 pass / 0 fail**（新增 4 断言）；`npm test` **TOTAL=187 FAIL=0 SKIP=1**。

- **新视图**：侧边栏 **Project Search**（`codeblocks.search`），只搜索已打开 `.cbp` 工程中列出的文件；不调用 `workspace.findFiles`、不创建 watcher/ripgrep，内置搜索与 `search.exclude` 保持原样。
- **界面**：对齐 VS Code 内置搜索——`--vscode-font-size` + 22px 行高、内联 codicon SVG 图标、`Aa` / `.*` / 清除按钮内嵌搜索框，状态行右侧为刷新 / 全部展开 / 全部折叠工具条；结果按「工程 → 文件 → 匹配」分组，工程头吸顶且显示计数与活动工程标记；匹配文本使用高对比橙色背景（不依赖主题的 `editor.findMatchHighlightBackground`，避免暗色主题下几乎看不见）；多个工程的 `.cbp` `title` 相同（如 `proj-a/app.cbp` 与 `proj-b/app.cbp` 都叫 `app`）时，分组名改用父目录名区分。
- **文件模式**：内存排序（活动工程优先、跨工程去重、空查询浏览全部，Top 500）；输入即搜，单击打开、行尾定位按钮在工程树定位；文件行显示语言图标（`.c` 蓝色 C、`.h` 紫色 C（VS Code Explorer 的 Seti 图标字体））+ 文件名 + 目录。
- **内容模式**：worker_threads 隔离扫描（单飞、可取消、20s 总超时 + 5s 无进度终止、失败回退宿主内字面量扫描）；UTF-8/GBK/UTF-16 BOM、二进制/4MB 跳过、32MB 字节预算 LRU、脏编辑器文本优先；工程头与文件行均可折叠并显示匹配数徽标，点击精确跳转并选中匹配文本。
- **全字匹配**：搜索框新增 `Ab`（Match whole word）按钮，内容搜索只命中完整单词（仅作用于字面量）；`Ab` 状态随视图持久化，也写入搜索历史并在恢复历史时一并还原。
- **结果展开/固定**：每次新搜索默认展开全部工程与文件；搜索完成后结果的排序与「active project first」标记固定，切换活动工程不再自动重排/重搜（需要更新时点「刷新」或重新搜索）。
- **搜索历史**：点击「搜索」或按 `Enter`（文件模式同样提交）后立即记录，0 结果也保留；历史区移到**视图最底部**并默认折叠（按工作区记忆展开状态），头部显示当前模式条数 + `保留历史` switch + 清空（VS Code 模态确认），只列出当前模式历史；历史按工作区隔离，文件/内容各 20 条，点击条目优先跳转上次结果、失效则重跑；重跑图标仅重跑；子树范围搜索不写历史。
- **入口**：命令 `codeblocks.searchProjectFiles`（`Ctrl+Alt+P`）/ `codeblocks.searchInProjectFiles`（预填单行选区）、C::B Search 菜单、工程树 project/folder/virtualFolder/fileGroup 右键。
- **设置**：新增 `codeblocks.search.scope`（`openProjects` / `activeProject`）与 `codeblocks.search.keepHistory`（默认 `true`）；视图内范围选择按工作区保存。
- **布局**：Reset View Layout 顺序更新为 Project → Search → Symbols；不提升布局版本，不覆盖用户已有排布。
- **修复**：`codeblocks.search` 补 `"type": "webview"`，并提前注册 provider；新版 VS Code 默认按 TreeView 解析，缺省会显示“no data provider registered”而没有搜索栏。
- **修复（clangd）**：打开工程/切换工程/改编译器时同一秒内多次请求重启 clangd，会让 clangd 扩展在旧客户端命令注销前重新注册 `clangd.applyFix`，抛 `command 'clangd.applyFix' already exists` 并导致语言服务器启动失败。现改为：合并重启请求（1.5s 窗口 + 5s 最小间隔）、等客户端 `Running` 后再留 2s 稳定期、优先调用 `LanguageClient.restart()`（内部串行 stop→start）、失败时回退命令重启并重试一次；clangd 扩展未激活时跳过（打开源文件会自然加载新配置）。
- 新增回归：`test-project-search.js`、`test-search-history.js`、`test-project-search-tasks.js`、`test-search-worker.js`、`test-project-search-view-html.js`、`test-project-search-view-provider.js`、`test-project-search-commands.js`；覆盖矩阵重新生成（命令 **113**、设置 **85**、视图 **6**、快捷键 **34**）。
- 发布说明见 [`docs/release/0.8.145.md`](./docs/release/0.8.145.md)；测试结果归档见
  [`docs/testing/archive/`](./docs/testing/archive/README.md)（0.8.145 无独立报告）。
## 0.8.143-agent-control — 2026-11-06

**分支预发布版：Agent 全控制（LM Tools + MCP + CLI），带总闸与只读开关**

> 版本号带 `-agent-control` 后缀：`feat/agent-control` 分支构建（已随 0.9.0 合入 main）；安装前请与正式版区分。

- **能力**：Copilot agent / 任意 MCP 客户端 / CI 可完整控制工程——读改 `.cbp`/`.workspace`（canonical 或 preserve
  定点改写）、构建 / 重建 / 清理、运行、调试、导出、编译器探测，共 11 个工具，三端行为完全一致。
- **接入**：`engines.vscode` → `^1.102.0`；`contributes.languageModelTools`（11）；
  `contributes.mcpServerDefinitionProviders`（`bundle/cb-mcp.js`）；独立 CLI（`bundle/cb-cli.js`）。
- **新增设置**（第 10 个分区 `Agent`，设置项 83 → 85）：
  - `codeblocks.agent.enabled`（boolean，默认 `true`）：关闭后 LM Tools 不注册、内嵌 MCP 不暴露，
    外部客户端直启的 MCP server 也拒绝调用（`disabled`）；工作区未受信任一律按关闭处理。**切换即时生效**。
  - `codeblocks.agent.readOnly`（boolean，默认 `false`）：只放行只读工具与动作，其余返回 `read-only`。
  - 独立的 `cb-cli` **不受**开关影响（由用户显式执行）。
- **安全**：字段白名单、`dryRun`、`allowScripts` 门控、构建互斥 `build-busy`、写盘签名在读盘前捕获
  （并发外部修改 → `external-modified`，`force: true` 覆盖）；每次工具调用写一行审计日志。
- **测试**：无头新增 `test-agent-policy`（开关/只读白名单 34 断言）、`test-api-build-service`（超时取消）、
  `test-api-tool-guards`（写盘守卫）；`test-mcp-server` 增加关闭/只读门控；宿主新增开关切换与只读用例。
  规模：`unit TOTAL=189 FAIL=0 SKIP=1`、`contract 3/3`、`e2e 7/7`、`visual 24/24`、`pack 15/15`、`host 32/32`。
- **修复（reload 后 clangd 相关噪音）**：
  - 窗口重载恢复多个工程时，clangd 生成/配置写入/重启被合并为一次（`withClangdBatch`），不再按工程数重复；
    `Project opened` 日志追加 `Project file: <路径>`，同名工程（如两个 `app.cbp`）可直接区分。
  - 启动恢复期间**仅 clangd 配置变化**（编译数据库未变）时跳过 `clangd.restart`：此刻 clangd 客户端刚随窗口启动、
    仍在 `initialize`，重启会与其自身初始化竞态（`command 'clangd.applyFix' already exists` →
    “couldn't create connection to server” 弹窗）；配置改动由 clangd 即时生效，跳过时输出一行说明日志。
    判定抽为纯函数 `src/tools/clangdRestart.ts`（真值表见 `tests/test-clangd-restart-decision.js`）。
- **文档**：新增 [Agent 控制](./docs/guide/agent-control.md) / [English](./docs/guide/agent-control.en.md)；
  `settings.md(.en)` 第 10 分区；发布说明见 [release/0.8.143-agent-control.md](./docs/release/0.8.143-agent-control.md)。

## 0.8.142 — 2026-11-06

**链接期错误（undefined reference）定位与跳转修复**

- **现象**：Build Log 的 **Errors** 条目（`demo_unit.c:(.text.demo_fn+0x2e)`）点击无反应、构建结束也不自动跳；同一份日志的 **Warnings** 点击可正常跳转。0.8.141 修的是「错误跳转走 `vscode.open` 丢定位」，链接期错误则是**目标路径本身不存在**。
- **根因**：GNU ld 输出 `obj\...\x.o:x.c:(.text+0x9): undefined reference to '…'`（或 `x.c:(.text.函数+0x2e)`）——解析器把 `obj:src:(section)` 整串当成文件名且没有行号；相对路径再按**链接命令的 cwd**（工程执行目录）拼接，得到的路径并不存在 ⇒ `openTextDocument` 失败（既不跳转也不报错）。
- **修复**：新增纯逻辑模块 `src/build/diagnosticPath.ts`（IO 注入、按文件缓存）并在构建引擎新增 `resolveFile` 钩子：① 文件按 basename 落回工程源码（`x.o` → `x.c` 回退，同名多份取路径后缀匹配）；② 段名带函数名 → 定位到该函数，只有 `.text` 时用消息里的未定义符号 → 定位到**调用处**（跳过 `extern` 声明）。Problems 与 Build Log 共用同一份修正（含行号重算 range）。
- **兼容**：绝对路径 + 行号已正确的诊断原样透传（resolver 返回 `undefined`）；工程外文件不猜测；`.o/.obj` 仅在工程文件表内回退；无新增设置项/命令。
- 新增回归：`tests/test-diagnostic-path.js`（18 断言）、`tests/e2e/test-e2e-linker-diagnostic.js`（7 断言，真实 gcc 链接失败 → 诊断指向真实源文件与调用行）。
- 发布说明见 [`docs/release/0.8.142.md`](./docs/release/0.8.142.md)；测试结果见
  [`docs/testing/archive/test-report-0.8.143-agent-control-archive.md`](./docs/testing/archive/test-report-0.8.143-agent-control-archive.md)。
- 规模（0.8.142 时点）：命令 **111**、设置 **83**、视图 5 个（均不变）；`contract 3/3`、`unit 179 FAIL=0 SKIP=1`、
  `e2e 6/6`、`visual 24/24`、`pack 1/1`。

## 0.8.141 — 2026-11-06

**打开工程后 clangd 不分析 · 编译错误不自动跳转**

- **clangd 不分析（根因）**：生成链路本身正常（`openProject()` → `compile_commands.json` + 用户级
  `config.yaml` 片段），缺的是「让已启动的 clangd 重新加载」：① 打开工程**从不**设置重启原因
  （`restartClangdReason` 只有 `'project'`/`'compiler'`，重启判定整段短路）；② 唯一的"切换活动工程"
  触发点受 `codeblocks.clangd.restartOnActiveProjectSwitch` 控制（现场为 `false`）；③ 门槛
  `hasOpenSourceFile()` 让"从状态栏打开工程、没有可见 `.c/.h`"时永不重启。
- **clangd 修复**：新增重启原因 `'open'`（新打开与"已打开再刷新"两条路径都置位），与 `'compiler'`
  一样**不受** `restartOnActiveProjectSwitch` 限制；触发条件从「数据库变化」扩展为「**数据库或配置片段**
  有变化」（`written` 参与判定）；门槛改为 `clangdExtensionActive() || hasOpenSourceFile()`（服务器没跑
  就不唤醒）；输出通道留痕「已打开工程，重启 clangd 以套用新的编译数据库 / 配置」；新增命令
  **`Code::Blocks: Restart clangd Language Server`**（菜单 `Settings`）。
- **不跳转（根因）**：`gotoError()` 用 `executeCommand('vscode.open', uri, { selection: Range })` —— 命令参数
  跨进程走 JSON 序列化，`Range.toJSON()` 返回 `[start, end]`，主进程拿到的不是 `IRange` ⇒ **只打开文件、
  丢弃定位**；目标文件本来就打开时表现为"构建失败但没跳"。同类写法还有 Build Log 树节点与 Symbols 视图节点。
- **不跳转修复**：新增 `src/ui/openLocation.ts`（`openTextDocument → showTextDocument({selection}) →
  revealRange(InCenter)`，与 `bookmarkGoto` 同一套已验证做法）与内部命令 `codeblocks.openLocation`
  （纯标量 `{file,line,column}`）；导航改 `async` 且失败自动找下一条；`finishBuildSummary()` 改 `async`，
  先 `await` 面板聚焦（`codeblocks.buildLog.focus` 返回内部 Promise）再跳转，并留痕
  「已跳转到首个错误：`file:line:col`」；导航列表过滤 `ld/ld64/lld/collect2/link/cl(.exe)` 链接期伪文件
  （树视图仍显示这些错误）。
- 新增回归：`tests/test-error-navigation.js`（15 断言，含行为级导航）、`test-clangd-settings-sync.js` 第 13 步
  （复现"弹窗取消 → 状态栏打开"，`restartOnActiveProjectSwitch=false` + 无可见源文件仍重启）。
- 发布说明见 [`docs/release/0.8.141.md`](./docs/release/0.8.141.md)；测试结果见
  [`docs/testing/archive/test-report-0.8.143-agent-control-archive.md`](./docs/testing/archive/test-report-0.8.143-agent-control-archive.md)。
- 规模（0.8.141 时点）：`contract 3/3`（契约 44 + 文档一致性 6 + 设置契约 665 断言）、`unit 178 FAIL=0 SKIP=1`、
  `e2e 5/5`（288 pass / 8 skip）、`pack 1/1`、`visual 24/24`、`all 189 FAIL=0`；
  `perf` 13 项本轮受本机负载影响（B10 真实单文件编译硬预算失败，同一时刻手工 `gcc -c` 也需 1.5 s，基线 0.14 s）。

## 0.8.140 — 2026-11-05

**构建性能归因告警改为可选（默认关闭）**

- **问题**：0.8.135 引入的归因告警在每次构建结束时**无条件**执行（仅受阈值约束：构建 ≥5 s、卡顿占比 ≥20%、
  单次 ≥500 ms），与任何设置无关。而卡顿占比取自 100 ms `setInterval` 的实际漂移：8 路并行编译跑满
  4 物理核 / 8 逻辑核时，扩展宿主自身也被调度出去，占比被放大（现场 `59%` / 最长 `975 ms`），
  同一轮却又打印 `workers waited only 11 ms in total between units (57 units)` —— 四行告警自相矛盾，
  对正常构建属纯噪音。
- **修复**：新增设置 `codeblocks.build.performanceAdvisor`（boolean，**默认 `false`**），统一门控五类输出：
  宿主卡顿（`reportHostStalls`）、第三方实时防护（`reportSecurityCpu`）、VS Code 文件扫描器
  （`reportWatcherStorm`）、CPU 饱和归因（`reportMeasuredSaturation`）、构建开始低内存检查
  （`reportSystemHeadroom`）。`codeblocks.build.profile` 或 `codeblocks.build.sampleSystem` 开启时
  自动启用（诊断模式），无需额外设置。
- **不改变**：`[profile]` 计时块、`build.traceProcesses` 子进程统计行、`build.sampleSystem` 系统 CPU 汇总块、
  `plainCb` 纯日志模式、并行编译与增量判定流程；采样本身照旧运行，只是告警输出被门控。
- 契约测试设置项计数 82 → **83**；新增回归 `tests/test-build-performance-advisor.js`（31 断言：配置面 +
  dist 源码门控接线 + 行为级 `emitBuildProfile()` 验证）；`README` / `README.en` / `settings.md(.en)` /
  `usage.md(.en)` 四张设置表与双语 nls 文案同步。
- 发布说明见 [`docs/release/0.8.140.md`](./docs/release/0.8.140.md)。
- 规模（0.8.140 时点）：`contract 3/3`（契约 44 + 文档一致性 6 + 设置契约 665 断言）、`unit 177 FAIL=0 SKIP=1`、
  `e2e 5/5`（288 pass / 8 skip）、`visual 24/24`、`perf 13 pass / 0 warn`、`pack 1/1`（14 断言）、`host 24/24`。

## 0.8.139 — 2026-11-05

**修复：Windows 8.3 短路径拼接畸形（CI 暴露）**

- **根因**：`shortPathWin` 用 `spawnSync('cmd', ['/d','/s','/c', 'for %I ...'])` 取 8.3 短路径，Node 对含空格的 `/c`
  参数再次加引号，`cmd /s` 输出 `E:\"C:\...\"` / `D:\"...\"` 的畸形路径。资源文件（windres）、`Use83Paths`、
  `$TO_83_PATH`、`$file` 都会受影响；本地测试因畸形串仍含原始长路径而偶然通过，CI 上 `runneradmin` 被缩写为
  `RUNNER~1` 才暴露。
- **修复**：`windowsVerbatimArguments: true` + `cmd /u`，按 UTF-16LE 解码并用 `fs.existsSync` 校验，失败回退
  UTF-8/GBK 与原路径；资源文件断言兼容 8.3 短路径；`test-drive-case.js` 新增 4 条 `shortPathWin` 回归；
  新增 `tests/e2e/test-e2e-ccache.js`（21 断言，真实 ccache + 中文路径）。
- 发布说明见 [`docs/release/0.8.139.md`](./docs/release/0.8.139.md)；测试结果见
  [`docs/testing/archive/test-report-0.8.143-agent-control-archive.md`](./docs/testing/archive/test-report-0.8.143-agent-control-archive.md)，完整复核见
  [`docs/testing/archive/test-report-0.8.139-full.md`](./docs/testing/archive/test-report-0.8.139-full.md)。
- 规模（0.8.139 时点）：`contract 3/3`、`unit 176 FAIL=0 SKIP=1`、`visual 24/24`、`e2e 5/5`（288 pass / 8 skip）、
  `perf 13 pass / 0 warn`、`pack 1/1`、`host 24/24`；全量 `188 FAIL=0 SKIP=1`。

## 0.8.138 — 2026-11-04

**ccache 非 ASCII 路径修复（缓存从不命中）**

- **根因**：`-g` 让 GCC 隐式 `-fworking-directory`，预处理输出首部 `# 1 "<绝对 cwd>//"`（以及含中文的源文件/头文件
  linemarker）在中文 Windows 上按 **GBK** 写出，不是合法 UTF-8；ccache 记 `unsupported_source_encoding` 后
  直接跑真编译器、不写缓存（`ccache -s`：`Cacheable calls: 0` / `Uncacheable 100%`）。纯 ASCII 的「特殊符号」
  路径（空格 `& ( ) # % ! '`）不受影响，已实测确认。
- **修复**：`compilerCache = ccache` + 工具已探测到 + GCC/Clang + 工程根路径含非 ASCII 时，标准编译命令追加
  `-fno-working-directory`（抑制 cwd linemarker），编译单元改用**工程相对源路径**（绝对路径会把 GBK 字节带进
  `# 1 "<文件>"` 标记）；两者缺一仍为 0% 可缓存。构建开始输出一次 info 说明；源文件/包含目录仍含非 ASCII 时
  告警并给出出路（该情形无法自动修复）。
- **边界**：ASCII 路径命令与 0.8.137 逐字节一致（不注入、不换路径）；`.text` 一致、`DW_AT_name` / `DW_AT_comp_dir`
  正常，仅 `.debug_info` 有细微差异；资源文件（windres）/ `sccache` / `cache=none` 行为不变；新增设置项 **无**。
- 实测效果：中文路径工程 `Cacheable calls` 0% → **100%**，二次构建 **4 次 Direct HIT**，Release 单文件 2.5 s → 0.1 s。
- 发布说明见 [`docs/release/0.8.138.md`](./docs/release/0.8.138.md)；测试结果见
  [`docs/testing/archive/test-report-0.8.143-agent-control-archive.md`](./docs/testing/archive/test-report-0.8.143-agent-control-archive.md)。
- 规模（0.8.138 时点）：`contract 3/3`、`unit 176 FAIL=0 SKIP=1`、`visual 24/24`、`e2e 4/4`、`perf 12 pass / 1 warn`、
  `pack 1/1`（新增 29 条编译缓存断言）。

## 0.8.137 — 2026-11-04

**外部修改检测 · 编译输出编码 · 面板可用性**

- **`.cbp` 外部修改检测**（对齐 CB `CheckForExternallyModifiedProjects`）：新增设置
  `codeblocks.detect.checkExternalChanges`（`prompt` 默认 / `auto` / `off`）与命令
  `Code::Blocks: 从磁盘重新加载工程`（`codeblocks.reloadProject`）；监听 `.cbp` 的 create/change/delete
  （含原子保存与"文件仍在的 delete"）、窗口重新获得焦点时兜底比较 mtime+size；自写盘不弹、「忽略」等价 CB `Touch`。
- **编译输出编码治理**：按**完整行**逐行判定 UTF-8 / GBK（整段 UTF-8 快路径 + 跨块残行保留），
  覆盖主构建、pre/post 脚本、Makefile 构建、自定义工具与 GDB 输出；超长命令响应文件按系统 ANSI 代码页写出；
  `.cbp` / `.workspace` 读取与原文回写保留原编码。
- **工程属性面板**：修复「保存静默失效」（未渲染 tab 的表单收集抛 `TypeError`）、「窄面板按钮竖排单字」
  （`nowrap` + `flex-wrap` + `minmax` + `<720px` 单列堆叠）、「英文界面整个面板脚本不执行」（译文撇号截断内联字符串）；
  目标改名/删除同步 `remote_debugging`，目标删除后作用域失效不再阻断保存。
- **编译选项面板**：「应用」改为**立即写回 `.cbp`** 并重绑重解析后的工程/目标；只管理 `options_<id>.xml` 内的选项
  （手写自定义选项保留）；应用失败在面板可见，目标已被外部改名/删除时报错而不误写工程级选项。
- 发布说明见 [`docs/release/0.8.137.md`](./docs/release/0.8.137.md)；测试结果见
  [`docs/testing/archive/test-report-0.8.143-agent-control-archive.md`](./docs/testing/archive/test-report-0.8.143-agent-control-archive.md)。
- 规模（0.8.137 时点）：`contract 2/2`、`unit 175 FAIL=0 SKIP=1`（新增 4 个脚本 / 93 断言；
  `test-webview-panels` +21、`test-i18n-webview` +1）。

## 0.8.136 — 2026-11-04

**工作区路径守卫 · AI 指令扫描治理**

- 新增设置 `codeblocks.workspace.pathGuard`（`off` / `prompt` / `auto`，默认 `prompt`）与命令
  `Code::Blocks: 检查工作区路径`：复刻 VS Code `PromptFilesLocator` 的 `xgn()` / `Eao()`，检查工作区路径是否含
  glob 元字符（`[ ] { } * ?`），并给出 **VS Code 实际使用的搜索根**（含 `[demo]xxx` 这类目录名时会被截断到祖先目录）。
- 命中时在 Code::Blocks 输出通道 + 通知里报告命中段、搜索根、`filePattern`、影响与修复路径；按用户确认
  （或 `auto` 模式）把 `chat.instructionsFilesLocations` 的 `.github/instructions`、`.claude/rules` 写成 `false`，
  **只写用户设置**（不写工作区 `.vscode/settings.json`、立即生效、幂等）。
- 不改编译/链接流程、不禁用 Copilot Chat、不动 `files.watcherExclude` / `search.exclude`。
- 根因取证与方案见 `docs/archive/2026-11-04-rg-storm-root-cause.md`；发布说明见 `docs/release/0.8.136.md`。
- 规模（0.8.136 时点）：`contract 2/2`、`unit 171 FAIL=0 SKIP=1`（新增 `tests/test-workspace-path-guard.js`，40 断言）。

## 0.8.135 — 2026-11-03

**构建期进程/CPU 收口 · 产物排除写入用户设置**

- **去掉 shell 层**：编译/链接命令能安全拆成 `program + args` 时直接 `spawn`，每个单元少一个 `cmd.exe`；
  含 cmd 元字符、cmd 内建命令、引号不可靠时回退 `shell: true`（行为零变化）。PCH 旧产物删除改宿主内 `fs.rmSync`。
- **并发进程预算**：实际并发 = `min(请求值, 32, max(8, 逻辑核数))`，被收敛时构建开始打印一行说明；默认仍为 8。
  新增 `codeblocks.build.traceProcesses`（默认关）打印 spawn 次数 / 同时存活峰值 / 并发上限。
- **产物排除改写入用户设置**：`codeblocks.build.autoExcludeOutputs`（默认开）现在把
  `files.watcherExclude` / `search.exclude` 写到**用户设置**，不再污染工作区 `.vscode/settings.json`（不会被提交到仓库）；
  旧版本写进工作区的同名条目会自动清理（用户自己的条目保留）。
- **产物目录推导补齐默认值**：`object_output` 为空补 `.objs`、`deps_output` 为空补 `.deps`，并先展开 `$(…)` 宏；
  覆盖 Build / Build Workspace / Clean / Clean Workspace / 右键单工程 Build / 单文件编译 / Rebuild All 全部入口。
- **宿主 CPU 收口**：收集阶段每 32 个文件让出事件循环；`#include` 解析结果按「搜索目录签名 + 引用方式 + 源目录」
  缓存（每轮构建清空负结果）；构建期不再生成编译数据库；编译器探测缓存随工具链 `mtime` 失效。
- **系统 CPU 归属采样**：`codeblocks.build.sampleSystem`（默认关）每 ~1 s 采样整机 / 编辑器 / 安全软件 /
  VS Code 文件扫描器（`rg` + `conhost`）/ 其余，构建结束输出归属块；扫描器 ≥8% 或安全软件 ≥10% 时点名告警。
- 规模（0.8.135 时点）：`contract 2/2`、`unit 170 FAIL=0 SKIP=1`、`e2e 4/4`。

## 0.8.134 — 2026-10-27

**构建并发/CPU 守卫 · clangd 与 ccache 缺陷修复**

- **并行编译默认 8**：`codeblocks.parallelJobs` 默认 `0`（自动 = 逻辑核数 × 2）→ `8`，并加 `scope: resource`
  （支持文件夹级覆盖）；`0` 仍为自动、`1` = 串行。默认值给编辑器/其它扩展留出 CPU 余量；数值字符串按数字
  解析，`null`/布尔等类型回退默认值。
- **构建期不再重启 clangd**：构建进行中触发的编译数据库重建只登记，构建结束后再 `clangd.restart`，避免
  整库重索引与编译进程抢 CPU。
- **逐行解析开销**：构建输出每行只 `parseLine` 一次（此前最多 4 次），`OutputParser` 增加「无 `:` 行」快路径；
  编译子进程统一 `windowsHide`；设置快照按轮刷新。
- **ccache**：`$compiler` 前缀按生成器实例记忆化；解析缓存命中只 `stat` 一次、失效才重扫；仅「未找到」时
  清缓存。另修 POSIX 可执行位校验、`.cmd`/`.bat` 版本探测、提示标记重置。
- **clangd 配置不再被改写**：清理失效片段只合并连续 `---`，用户自有的 `---` 分隔符保留（旧实现会合并
  片段、丢 `If` 条件，甚至让 clangd 丢弃整个 `config.yaml`）。
- **compile_commands 逐字保留参数**：`-DNAME="My App"`、`-I"C:/Program Files/..."` 不再被拆成两个参数；
  裸程序名先按 `masterPath/bin` 解析再探测系统头/`--target`，`--query-driver` 建议值修正。
- **clangd 检测时效**：负结果 TTL 30 秒、手动生成清缓存、监听扩展安装状态；下载目录覆盖 Insiders /
  VSCodium / Cursor / 远程 server；`clangd.path` 必须是文件；只影响展示的设置不再重建数据库；原子写
  `config.yaml` / `compile_commands.json`；Build Log 的 clangd 模式只取 clangd 来源诊断。
- 规模（0.8.134 时点）：分层回归 `contract 2/2`、`unit 166 FAIL=0 SKIP=1`、`e2e 4/4`；新增
  `test-build-cpu-guards.js`、`test-parallel-jobs.js`、`test-clangd-compile-flags.js`、
  `test-compiler-cache-version.js`。

## 0.8.133 — 2026-10-22

**构建日志补齐 Code::Blocks 产物体积行**

- **链接/打包成功打印产物体积行**（本版新增，对齐 Code::Blocks `CompilerGCC::OnJobEnd`）：
  `Output file is bin\Debug\hello.exe with size 478.53 KB`。此前扩展只打印自研摘要行
  `✔️ [Linked] … (Ns)`，**纯 CB 日志模式（`codeblocks.build.plainCbLog`）下没有任何成功提示**。
- **格式严格对齐 CB**：`<1024` → `bytes`（小写）、`<1048576` → `KB`、否则 `MB`；一律两位小数
  （不足 1KB 也是 `512.00 bytes`）；判档用 `<`（1024 字节 ⇒ `1.00 KB`）；**无 GB 档**；产物缺失不打印。
- **plain 与 enhanced 两种日志模式都输出**（plain 是 CB 原文基线；enhanced 另保留带耗时的摘要行）；
  文案走 `logT()`，`codeblocks.log.english=true` 恒英文，否则跟随 `codeblocks.ui.language`。
- 静态库目标 `ar` 打包成功后同样输出（真实 `.a` 路径与体积）。
- 新增 `src/build/outputFileInfo.ts`（`formatCbFileSize` / `outputFileSizeText`）与
  `tests/test-output-file-size.js`（22 断言）；E2E 构建矩阵 +4 断言（真实体积一致 / plain 模式 /
  静态库），共 48 断言。
- 规模（0.8.133 时点）：分层回归 `contract 2/2`、`unit 162 FAIL=0 SKIP=1`、`e2e 4/4`、`pack 14 pass`、`host 24 pass`。

## 0.8.132 — 2026-10-22

**中英文界面语言切换（i18n 设施 + 静态贡献全量本地化 + 运行时文案全覆盖）**

- **i18n 运行时设施**（本版新增）：`src/i18n/core.ts`（纯逻辑：`resolveLanguage` / `formatSource` / `lookupTemplate` / `translate`）+ `src/i18n/index.ts`（`t()` / `tr()` / `htmlLang()` / `uiLanguage()` / `refreshUiLanguage()`）；词条表 `src/i18n/strings.zh-cn.json` 以**英文源串为键**，`{0}`/`{1}` 占位符，词条缺失回退源串；语言为进程内缓存，设置变更即时刷新。
- **新设置 `codeblocks.ui.language`**（`auto`/`en`/`zh-cn`，默认 `auto`，即时生效）与新命令 **`Code::Blocks: Switch UI Language…`**（`codeblocks.ui.switchLanguage`，三态 QuickPick + 当前项标记 + 一键重载窗口）。
- **静态贡献全量 nls**（本版新增）：107 命令标题、77 设置描述/枚举说明、5 视图名、2 容器标题、欢迎语、调试器片段描述、`displayName`/`description` 全部改 `%key%`，`package.nls.json`（英文默认）+ `package.nls.zh-cn.json`（中文），共 212 键 —— 跟随 VS Code 显示语言，重载窗口生效。
- **运行时文案全覆盖**（本版新增，迁移点 290 → **1123**、词条 239 → **1072**）：WebView 三个面板的**内部字段**（源级插桩 `i18n.tr()` + 193 条中文→英文反查表，不翻译工程名等数据）、状态栏菜单与 **148 个菜单标签**、树视图 5 个 provider、调试层（适配器 / MI 会话 / 调试配置）、构建引擎 5 个文件、clangd/键位/统计等工具类与工程/模型 12 个文件、`extension.ts` 剩余日志与 UI。
- **构建日志新入口 `logT()`**（本版新增）：`codeblocks.log.english=true` 时日志**恒英文**（对齐 Code::Blocks 原文），否则跟随 `ui.language`；`src/build/**` 全面改用 `logT`，历史 `msg(zh, en)` 仅保留 3 处构建结果 toast（守卫禁止新代码在 `build/**` 调用 `msg`）。
- **守卫**（本版新增/升级）：词条漂移 AST 守卫（含 `logT` 源串、`build/**` 禁 `msg`）、静态 nls 覆盖、**29 个已本地化文件 AST 级禁中文字面量**、WebView 插桩点 ↔ 反查表双向一致、mock 显示语言可覆盖。
- **文档双语**（本版新增）：面向用户的三份文档各出英文版并从中文版互链 —— `README.en.md`、`docs/guide/usage.en.md`、`docs/dev/i18n.en.md`（与中文版结构 1:1，术语沿用运行时英文源串）。
- 规模（0.8.132 时点）：命令 106 → **107** 项、设置 76 → **77** 项；分层回归 `contract 2/2`、`unit 161 FAIL=0 SKIP=1`、`e2e 4/4`、`visual 24 pass`、`perf 13 项 0 fail`、`pack 14 pass`、`host 24 pass`。

## 0.8.131 — 2026-10-15

**工作区检测开销治理 · clangd 设置改动立即生效**

- **工作区检测开销治理**（本版新增，对齐"构建期进程暴增 + CPU 冲 100%"修复简报）：
  - `.cbp` 文件新增/删除改为**增量登记**：不再触发全工作区 `findFiles`（历史上每次事件固定起 2 个 ripgrep 进程，成本 ∝ 工作区文件数）
  - 工作区工程扫描合并为**一次** `findFiles('**/*.{cbp,workspace}')`，exclude 排除 `Output`/`obj`/`bin`/`node_modules`/`.git` 等重目录（显式传 exclude 会覆盖 `files.exclude`，故把默认项写回），并加 30s 结果缓存 + 单飞；宿主实测（36 工程 / 36,829 文件）激活期扫描 **211ms → 89ms**
  - 新设置 `codeblocks.detect.autoOpen`（`all`/`single`/`off`，默认 `all`）与 `codeblocks.detect.autoOpenThreshold`（默认 `20`）：未打开工程数超阈值时不再自动弹多选（仅状态栏入口 + 输出通道提示），并限制会话恢复的工程数；多选**默认不再全选**（仅勾选最近使用/活动工程）
  - 兜底符号索引 `SymbolIndex` 增加"mtime + size"单文件缓存：多工程重建只重解析变化文件（`stats()` 可读 parsed/reused）
  - 新增命令 `Code::Blocks: Workspace Scan Report`：输出扫描耗时、工程数、工程目录数、当前 ripgrep 并发与"单工程工作区"建议
- **clangd 设置改动立即生效**（本版新增，修复「设置里配了 `-Wempty-body` 却没写进 clangd 配置」）：
  - **自动重新生成**：改任意 `codeblocks.clangd.*` 后自动重写用户级 `config.yaml` 片段（约 150ms 去抖合并；clangd 自身会重载配置），不再需要重开工程或手动跑一次 `Generate compile_commands.json`；生成中到达的请求改为**跑完再补一次**（原先单飞直接丢弃，恰逢生成中改设置会静默失效）；未打开工程时跳过（作用域未知），下次打开工程按新设置生成
  - **取值容错**：`suppressedWarnings` / `forcedIncludes` / `excludeDirs` 手改成字符串（如 `"-Wunused-function, -Wempty-body"`）时按逗号/分号/空白拆分、写成其它类型则回退默认值，并在输出通道提示取值类型问题；数组值顺带 trim/去空/去重。片段层再加非数组防御——历史上字符串会**按字符**迭代，写出 `- -`、`- W`… 单字符压制项（等于该设置彻底失效）
- **设置即时生效收口**（本版新增，回应"哪些设置改了不会立即生效"的逐项审计）：
  - **改编译器立即生效（G1）**：修改 `codeblocks.compilerId` / `masterPath` / `compilerPrograms` 时，底部状态栏 `Compiler:` 立即刷新，并按新编译器重新生成编译数据库（编译命令、`--target`、系统头 `-isystem` 全按新编译器推导）；数据库**真正变化**且存在已打开 C/C++ 文件时**重启 clangd**，免去"换了编译器、红波浪线/补全还是旧的"。编译器变化不提供关闭项（不重启等于设置没生效），切换活动工程的重启仍受 `codeblocks.clangd.restartOnActiveProjectSwitch` 控制；未打开源文件时不重启、未打开工程时只刷新状态栏
  - **`codeblocks.build.persistLog` 重载提醒（G3）**：输出通道类型在激活期创建、不可热切换（重建会清空当前输出）⇒ 改动时**弹提醒**并提供「重载窗口 / 稍后」，选前者执行 `workbench.action.reloadWindow`
  - **`codeblocks.clangd.enabled` 关闭提醒（G4）**：关闭只让扩展停止**生成/更新**用户级 `config.yaml`，已写入的片段（用户级配置，优先级高于项目 `.clangd`）仍会被 clangd 读取 ⇒ 关闭时**弹提醒**并提供「打开 clangd 配置 / 稍后」；无既存片段、或值未变化（其它来源重复派发事件）时静默，不重复打扰
- 规模：命令 106 项、设置 76 项（7 分区 + 中英 nls）、视图 5 个；分层回归 contract 2/2、unit 155 脚本 FAIL=0 SKIP=1、e2e 4/4、perf 13 项 0 fail、pack 14 pass

📄 详细发布说明：[`docs/release/0.8.131.md`](./docs/release/0.8.131.md)

## 0.8.130 — 2026-10-13

**构建观感与 CPU 收口 · post-build 可观测性 · clangd 补全与配置治理**

- **post-build 观感与阻塞治理**（本版新增）：脚本输出**实时流式**写入日志（不再等命令结束才回放，卡住期间不再空白）；长命令每 5s 输出「仍在运行 (x s)」心跳行（首条附排障提示）；新增 `codeblocks.build.scriptCommandTimeoutMs`（默认 `0` = 不超时，对齐 CB 无限等待；超时强杀进程树并记失败）——用于脚本内网络盘（SMB）重连、上传服务（.NET 默认 100s 超时）等阻塞场景；杀树按「运行期采集进程树 PID + 超时后多轮收割逃逸孤儿」加固（`taskkill /T /F` 是瞬时快照式：快照后新生的子孙、以及根已退出时的空操作会让脚本继续启动 `start /b` 后台进程，实测杀树后 1~10s 仍出现且长期存活 → 加固后 8 组超时点 × 24 轮零残留）
- **构建关键路径开销与 CPU 占用**（本版新增）：
  - **post-build 宽限改为「安静期 + 上限」**：命令本体退出后管道安静约 0.25s 即继续，最多不超过 `scriptExitGraceMs`（默认 1500ms 不变）；固定等满 1.5s 的旧行为消失（基准 B11：**1891ms → 约 600ms**，与 Code::Blocks 的观感差异随之收窄）
  - **并行编译上限 64 → 32**：`codeblocks.parallelJobs=0`（自动）时并发数 = `min(逻辑核数 × 2, 32)`，降低编译期 CPU 占用峰值（显式设置 1–32 仍优先生效）
  - **Problems 诊断批量发布**：构建期按文件归集、约 0.2s 一次批量写入（原为每条诊断一次 `diagnosticCollection.set`——`set` 会整数组拷贝并跨进程提交，N 条诊断 = O(N²) 拷贝 + N 次 IPC；实测 4000 条 / 20 文件：**4000 次 → 20 次**调用、40.2 万 → 4000 个元素）；构建期间 Problems 仍逐步刷新，条目内容与顺序与逐条发布一致
- **clangd 补全不自动插入头文件**（本版新增）：生成的用户级 `config.yaml` 片段固定 `Completion.HeaderInsertion: Never`（clangd 默认 `IWYU` 会在接受补全时插入 `#include`）；如需恢复默认需自行覆盖该片段（下次生成会被重写），或改本版新增的 `codeblocks.clangd.headerInsertion` 设置
- **clangd 配置治理**（本版新增）：
  - **失效片段自动清理**：扩展只重写「本次打开作用域」的片段，历史残留（项目删除/移动、临时目录）会永久堆积（本机实测 76 个片段里 68 个已失效）⇒ 现在每次生成配置时顺带清理「作用域目录或编译数据库目录已不存在」的片段并在输出通道留痕；新增命令 `Code::Blocks: Clean Stale clangd Config Fragments`（预览 + 确认，同时清理扩展缓存目录里的孤儿 `compile_commands.json` 目录）。安全边界：只动扩展标记块、用户内容不碰；**卷未挂载 / UNC 路径一律跳过**（不误删移动硬盘、网络盘上的工程片段）
  - **片段只写「需要写」的键（12 项新设置，默认值 = 现状）**：`Diagnostics.UnusedIncludes`、`Completion.HeaderInsertion`、`Index.Background`（`skip` 可显著降低大 SDK 上 clangd 的 CPU/内存占用）、`Index.StandardLibrary`、`Diagnostics.ClangTidy`、`Completion.AllScopes`、`InlayHints.Enabled`、`Documentation.CommentFormat`、`If.PathExclude`（`excludeDirs`）、`CompileFlags.BuiltinHeaders`、`queryDriver`、`extraConfig`；留 `default`/`omit` 即**不写该键**，交给 clangd 默认值或你自己的配置（文档说明优先级：扩展写的是用户级 config.yaml，按 clangd 规则**高于**项目 `.clangd`）
  - **`extraConfig` 自由 YAML**：作为同作用域的**后置片段**注入（扩展自动补 `If.PathMatch`），可覆盖扩展写入的任意键；写入前对「制表符 / `---` / 顶层 `If:`」给出提示（YAML 错误会让 clangd 丢弃整个配置文件）
  - **交叉编译器保真（可选）**：新命令 `Code::Blocks: Configure clangd --query-driver` 按活动工程推导 `--query-driver=<编译器目录>/*`，与既有 `clangd.arguments` **合并去重**，写入位置三选一（工作区/用户/剪贴板）+ 预览确认；配合 `codeblocks.clangd.builtinHeaders=queryDriver` 使用交叉工具链的内建头
- 测试与 CI 稳定性：安静期相关断言去掉机器速度依赖、持续输出场景改用 cmd 内建 `echo` 循环、失败清单打印到输出末尾（产品行为零变化）
- 规模：命令 105 项、设置 74 项（7 分区 + 中英 nls）、视图 5 个；分层回归 contract 2/2、unit 153 脚本 FAIL=0 SKIP=1、e2e 4/4、perf 13 项 0 fail、pack 14 pass

📄 详细发布说明：[`docs/release/0.8.130.md`](./docs/release/0.8.130.md)

## 0.8.129 — 2026-10-13

**测试分层体系与缺陷收口 · post-build 脚本结束判定对齐 · 构建关键路径开销**

- **post-build 脚本结束判定对齐 Code::Blocks**（本版新增）：pre/post-build 脚本以**命令本体退出**为结束信号——脚本里的后台程序（`start` / `start /b` / GUI / 守护进程）不再拖住构建（修复前实测 `start "" /b ping -n 6 …` 白等 **5113ms** → 修复后 **1557ms**，`scriptExitGraceMs=0` 时 7ms）
- 新增设置 `codeblocks.build.scriptExitGraceMs`（默认 `1500`，可设 `0` 完全对齐 CB，上限 60000）；后台进程存在时日志给出说明行，单条脚本命令 >3s 给出 `耗时 x.xs` 行（`plainCbLog` 模式静默）
- 构建关键路径：项目级 pre/post 宏展开复用 `CommandGenerator`（1200 文件 / 6 目标工程 48.2ms/次 → 0.7ms/次）；扩展激活时异步预热 Windows 系统 PATH 缓存（首次构建「环境准备」省 2×`reg.exe` ≈184–209ms）
- **测试分层体系（L-1…L5 + CI）**：契约 / 无头 / 真实工程·调试·工具链·边界 E2E / VS Code 宿主 / 像素视觉 / 性能 / 打包 七层统一运行器 + GitHub Actions；覆盖补齐（命令 / 设置 / 快捷键 / 语法 / DAP 30/30）
- **缺陷收口**：测试阶段登记的 D-01…D-20 与能力缺口 C-01（`stopOnEntry` 入口首停）全部修复
- 规模：命令 103 项、设置 61 项（7 分区 + 中英 nls）、视图 5 个；分层回归 contract 2/2、unit 151 脚本 FAIL=0 SKIP=1、e2e 4/4、perf 13 项 0 fail、pack 14 pass

📄 详细发布说明：[`docs/release/0.8.129.md`](./docs/release/0.8.129.md)

## 0.8.128 — 2026-10-09

**汇编注释可配置 · F5 调试接入 · 构建流程加固 · 文档与 README 整理**（相对 0.8.127 的增量小版本，构建引擎零变化）

- **F5 接入调试**：新增 `DebugConfigurationProvider`（Initial + Dynamic 两组）——无 `launch.json` 时按 F5 直接以活动工程的活动目标启动调试（与 F8 同一套推导）；`program` 失效自动回退到活动目标输出；推导失败给出「请先构建」等明确提示而不再静默；`Select and Start Debugging` / 「More Code::Blocks GDB options...」中亦可见动态配置
- 新增设置 `codeblocks.editor.asmHashComment`（默认 `false`）：开启后汇编行注释由默认 `//` 动态切回 GAS 原生 `#`，修改即时生效
- `.s` / `.S` 行注释默认由 `#` 改为 `//`（预处理的 `.S` 安全；原生 `.s` 直接汇编请开启上述设置）
- README 特性按主题重组、已知限制表与安装说明修正；《扩展残留问题核查分析报告》归档
- 构建流程加固：新增 `vscode:prepublish` 钩子（`vsce package` / `vsce publish` 前自动 `compile` + `bundle`），杜绝打进过期或缺失的 `bundle/extension.js`；`npm run package` 简化为 `vsce package`
- 规模：命令 103 项、设置 60 项（7 分区 + 中英 nls）、视图 5 个；回归 `tests/run-all.js` 135 文件 FAIL=0

📄 详细发布说明：[`docs/release/0.8.128.md`](./docs/release/0.8.128.md)

## 0.8.127 — 2026-10-09

**构建性能 · 编译缓存 · 打包瘦身**

- 并行度默认 `min(逻辑核数 × 2, 64)`（本机 4C/8T 全量 rebuild 实测约 70s → 40s）；新增 M0 阶段计时探针（设置 `build.profile`）
- 新增 `build.compilerCache`（ccache / sccache，默认 `none` 零影响）+ 自动检测 / 询问启用 / 引导安装
- 惰性编译命令生成（仅对过期单元生成）、同步子进程超时收敛（15s / 8s → 3s）
- 无效编译器与 Run 前校验日志完整对齐 Code::Blocks（`PrintInvalidCompiler` / `Run aborted...`）
- 打包瘦身：esbuild 单文件入口，VSIX 199 文件 / 528 KB → 74 文件 / 307 KB（-63% / -42%）

📄 详细发布说明：[`docs/release/0.8.127.md`](./docs/release/0.8.127.md)

## 0.8.119 — 2026-09-30

**首个功能完备正式版：构建 / 调试 / 工程管理全面对齐**

- 构建引擎逐轮对齐 Code::Blocks：PCH 预编译头、失败即停、编译条目计数强制重链、跨卷 / UNC 对象路径、响应文件、AVR / MSP430 / SDCC 工具链
- 调试器（自研内联 DAP）：反汇编 / Memory / Registers / 数据断点 / 指令级步进 / 命中次数与日志断点 / Run to Cursor / Set Next Statement / 附加进程 / 指令断点 / 多会话路由 + MinGW GDB 7.6–8.1 实机兼容修复
- 界面体系：9 顶级菜单 92 项对齐、快捷键补全与可视化配置面板、设置 7 分区 + 中英 nls
- Build Log 底部面板、结构化输出、状态栏菜单、书签与错误导航（F4 / Shift+F4）、Run 终端复用
- 质量体系：回归测试 52 → 122 个文件（FAIL=0）+ 真机构建自检

📄 详细发布说明：[`docs/release/0.8.119.md`](./docs/release/0.8.119.md)

## 0.8.11 — 2026-09-24

**编译产物字节级一致（Build Parity）**

- `.o / .a / .bin / .map` 与 debug 段（`.debug_info` / `.debug_line` / `.debug_str`）可与 Code::Blocks 原生构建做 `map.txt` 级逐字节对比验证
- 覆盖文件类型判定（`FileTypeOf`）、静态库归档、编译单元按 weight 排序、文件排序字节序、`$file` 分隔符、盘符归一化
- 健壮性：含空格工具链路径引号、长命令行响应文件、pre/post-build 实时读取系统 PATH

📄 详细发布说明：[`docs/release/0.8.11.md`](./docs/release/0.8.11.md)

## 0.8.2 – 0.8.10（早期版本）

- 编译产物一致性对齐的起始阶段（v0.8.4 – v0.8.11 逐轮修复，详见 0.8.11 发布说明的「编译产物一致性」章节）

📄 历史存档：[`docs/release/archive/0.8.2-0.8.46.md`](./docs/release/archive/0.8.2-0.8.46.md)
