# release 目录索引

本目录存放**逐版本发布说明**；文件名遵循 `0.8.<版本>[-dev].md`。

## 正式版说明（保留）

| 版本 | 说明 |
|------|------|
| [0.8.11.md](./0.8.11.md) | 早期稳定版汇总（覆盖 0.8.3 → 0.8.11；自 main 分支补回） |
| [0.8.119.md](./0.8.119.md) | 0.8.12-dev → 0.8.119-dev 里程碑汇总 |
| [0.8.127.md](./0.8.127.md) | 0.8.120-dev → 0.8.127-dev 里程碑汇总 |
| [0.8.128.md](./0.8.128.md) | 0.8.127 → 0.8.128 里程碑汇总 |
| [0.8.129.md](./0.8.129.md) | 测试分层体系 + 缺陷 D-01…D-20 与 C-01 收口 |
| [0.8.130.md](./0.8.130.md) | post-build 输出实时化/心跳/超时与杀树 + 并行上限 32 + 诊断批量发布 + clangd 治理 |
| [0.8.131.md](./0.8.131.md) | 工作区检测开销治理 + clangd 设置即时生效 + 设置即时生效收口 |
| [0.8.132.md](./0.8.132.md) | 中英文界面语言切换（i18n） |
| [0.8.133.md](./0.8.133.md) | 构建日志补齐 Code::Blocks 产物体积行 |
| [0.8.134.md](./0.8.134.md) | 构建并发/CPU 守卫 + clangd 与 ccache 修复 |
| [0.8.135.md](./0.8.135.md) | 构建期进程/CPU 收口 + 产物排除写入用户设置 |
| [0.8.136.md](./0.8.136.md) | 工作区路径守卫 + AI 指令扫描治理 |
| [0.8.137.md](./0.8.137.md) | `.cbp` 外部修改检测 + 编译输出编码 + 工程属性面板修复 |
| [0.8.138.md](./0.8.138.md) | ccache 非 ASCII 路径修复（中文/特殊符号工程路径下缓存不生效） |
| [0.8.139.md](./0.8.139.md) | 8.3 短路径拼接修复（windres / Use83Paths）+ CI 回归与全量复核 |
| [0.8.140.md](./0.8.140.md) | 构建性能归因告警改为可选（`build.performanceAdvisor`，默认关闭） |
| [0.8.141.md](./0.8.141.md) | 打开工程后 clangd 不重启（不分析）修复 + 编译错误自动跳转修复 |
| [0.8.142.md](./0.8.142.md) | 链接期错误（undefined reference）定位与跳转修复 |
| [0.8.145.md](./0.8.145.md) | 工程内搜索（Project Search）：只搜索已打开 .cbp 工程，文件/内容双模式 + 历史；由 `feat/project-search` 通过 PR 合并 |
| [0.8.146.md](./0.8.146.md) | clangd `#ifdef` 关闭区域（inactive regions）不再变暗修复：语言客户端原地重启后装饰无法重建 |
| [0.8.147.md](./0.8.147.md) | 工程搜索体验：Text 结果排版对齐内置 Search + Files 模式 Search 按钮/同一行布局 + 切视图后两模式搜索记录保持 + 开关与选项置灰 |
| [0.8.148.md](./0.8.148.md) | Build Log（诊断来源 `build`）错误点击不跳转修复：链接期段名伪路径、`.o/.obj` 对象文件、无源码位置条目与 ANSI 彩色输出 |
| [0.8.150.md](./0.8.150.md) | 工程右键 `Build options…` / `Properties…` 完整移植 Code::Blocks：共享 Build options 视图、Compiler Flags 右键菜单（新建/修改/删除/仅 C/仅 C++/展开折叠）+ 覆盖与自定义参数、Silent build 派生、Selected compiler 自动匹配 |
| [0.8.151.md](./0.8.151.md) | 工程属性 / 构建选项 UI 二次精修：按 CB `project_options.xrc` 重排 6 个页签、按钮统一复用 Build options `.bo-*`、还原设置、工程右键菜单排序、Expand All 修复（发布后 main 追加的对齐内容见 [0.8.152.md](./0.8.152.md)） |
| [0.8.152.md](./0.8.152.md) | Build options / Properties 第二轮逐项对齐 Code::Blocks：启用联动规则、Build options 严格对齐（去 Extensions/自定义变量/Dist-clean/Silent）、additionalLibs→Other linker options（整串/反向勾选/冲突询问）、工程级 Linker executable 隐藏、构建脚本红字、变量键值对话框、覆盖层 OK/Cancel、编译器切换三重询问、Set Programs' Arguments 换行归一、类型切换改写扩展名/前缀（含宏名、不受自动勾选影响）、目标命名校验、列表点击修复、Selected file properties 三页重写与 customBuild 可用、Import/Definition 占位符、脚本校验 CB 三行文案与换行、左对齐与文案/tooltip/红字分行/↑↓语义/双击入口 |
| [0.8.153.md](./0.8.153.md) | 状态栏 Menu 显示优化 + 168 项逐项对齐 Code::Blocks：全部菜单项补齐 1.85 合法 codicon、子菜单 chevron/面包屑/返回、一级收敛 9 菜单、File 动态区、CB 位置与已有命令补齐（TODO List→View、Export Makefile→Build、Find/Changed line→Search、Remove Files、Save/Close/Properties、Debugging Windows/Information）、needsProject/needsWorkspace/needsDebugSession 标注、Settings 分组与过滤串、菜单展示模型与图标白名单回归 |
| [0.8.154.md](./0.8.154.md) | 功能/健壮性批次：Workspace 生命周期、`.workspace` 外部修改检测、无工程编译 GBK 编码、原子写、单元路径 XML 转义、package.json i18n、New Build Target/File、指令级步进/Examine Memory、Backtick Cache、Copy Strings、Profiler、SymTab、Makefile CompileFile/DistClean |
| [0.8.155.md](./0.8.155.md) | P3 架构批次：WebView nonce CSP + 公共运行时、`.cbp` 未知节点透传、`detect.autoOpen=off` 跳过激活扫描 + 激活耗时日志、`features/toolCommands` 首拆、架构文档 |
| [0.8.156.md](./0.8.156.md) | Profiler 完整化（call graph / `gprof -A` / CSV·HTML 导出）、AutoVersioning（`.cbp` 配置 + `version.h` 构建钩子）、TCC/BCC/DMC/ARM/PowerPC 编译器资源、推荐扩展双语文档 |
| [0.8.157.md](./0.8.157.md) | AutoVersioning/Profiler 正确性、编译器元数据加载与 CB 全量 XML、OpenWatcom/Cygwin/MSYS2/TDM/D/Fortran 探测 |
| [0.8.158.md](./0.8.158.md) | Profiler 命令拆分（`features/profilerCommands.ts`）与架构收敛 |
| [0.8.159.md](./0.8.159.md) | 项目管理菜单拆分（`features/projectManager.ts`）与架构收敛 |
| [0.8.160.md](./0.8.160.md) | 独立功能审计修复轮：新建工程覆盖保护、HeaderGuard 仅头文件、`#include` 系统头跳转、TODO 扫描器按语言识别注释、构建日志/调试门控本地化、工程名校验（F-02/F-03 未执行） |
| [0.9.0.md](./0.9.0.md) | 正式版：合入 Agent 控制面（LM Tools 11 + MCP provider + CLI），构建内核下沉 `build/buildProject.ts` 由 UI/Agent 共用；`engines.vscode` → `^1.102.0`；设置 +2（第 10 分区 Agent） |
| [0.9.1.md](./0.9.1.md) | 补丁版：clangd 重启路径修复（合并器单飞、跳过留痕、客户端未就绪有限重试、跳过文案对齐） |
| [0.9.2.md](./0.9.2.md) | 补丁版：0.9.0 合并后九轮复查（目标平台守卫 / `no-build`、构建挂起、调试跨端归一化与断点替换、编辑深拷贝、导出保护、CLI 退出码与 JSON） |
| [0.9.3.md](./0.9.3.md) | 功能版：Agent Skill、`@codeblocks`、Agent Status、工具确认文案、`agent.allowScripts` 脚本总闸、Agent 文档/recipes |
| [0.10.0.md](./0.10.0.md) | 功能版：Agent 变更审计与一键撤销（工作区快照 / `audit.jsonl`、`Agent Change History`、`Undo Last Agent Change`、`@codeblocks /history` `/undo`、冲突保护） |
| [0.10.1.md](./0.10.1.md) | 功能版：clangd 外部改动诊断刷新（外部改写去抖重解析、窗口焦点兜底、`.clangd` / `config.yaml` 变化合并重启、`Refresh clangd Diagnostics`） |
| [0.10.2.md](./0.10.2.md) | 修复版：内置搜索不再被自动写入的构建产物排除项隐藏（只写 `files.watcherExclude`、旧 `search.exclude` 条目一次性迁移、新增 `Check Search Exclusions` 命令） |
| [0.10.3.md](./0.10.3.md) | 修复版：`.cbp` / `.workspace` 写入规范化（TinyXML 转义、结构扫描器定点改写、canonical 对齐 `ExportTargetAsProject`、Unit 排序、未知节点保留、原编码/BOM 保持） |
| [0.10.4.md](./0.10.4.md) | 修复版：clangd 头文件宏上下文改为 `-D` 注入、宏定义导航回原始头文件、保存/外部修改实时刷新、旧 context 文件清理 |
| [0.10.5.md](./0.10.5.md) | 修复版：pre/post-build 脚本失败即停、stdin 接空设备不再卡在「仍在运行」，脚本输出进入统一诊断解析管线（Build Log / Problems 可跳转） |
| [0.10.6.md](./0.10.6.md) | 修复版：clangd 头文件宏上下文不再因配置头 `#error` 导致编译器退出码非 0 被整体丢弃（`-E -dM`/`-dD` 只要 stdout 是有效转储即接受） |

## 分支预发布版本（branch prerelease）

分支开发默认使用「目标正式版 + 分支名」的 SemVer 预发布版本，便于区分本地/分支构建与正式版：

- 格式：`<目标正式版>-<分支 slug>[.<递增序号>]`；分支名中的 `/` 记为 `.`，其余字符仅保留 `[0-9A-Za-z.-]`。
  例：分支 `feat/project-search` → `0.8.144-feat.project-search`（目标正式版 `0.8.144`）；
  同一分支重复构建时递增末尾序号：`0.8.144-feat.project-search.1`、`.2` …（首个构建可省略 `.0`）。
- 同步位置：`package.json` / `package-lock.json`、`README*.md` 版本标记、`docs/guide/usage*.md` 版本与 VSIX 文件名、
  `CHANGELOG.md` 顶部标题、`docs/dev/progress.md` 当前版本、`docs/testing/test-report-<版本>.md` 文件名与标题、
  `docs/testing/coverage-matrix.md` 数据来源（由 `npm run coverage:matrix` 生成）。
- 分支预发布阶段只提交到功能分支，不创建 GitHub Release；VSIX 由本地 `npm run package` 生成，文件名随版本号带分支后缀。
- 转正式版时版本号回到纯 `x.y.z`，通过 PR 合并到 `main`，再按本文件前述流程生成 `pages/<tag>.md` 与 GitHub Release。

> `0.8.145` 已由 `feat/project-search` 通过 PR 合并到 `main`（正式版说明见 [0.8.145.md](./0.8.145.md)）；`0.8.146` / `0.8.147` / `0.8.148` 为其后的修复与体验版（见 [0.8.146.md](./0.8.146.md)、[0.8.147.md](./0.8.147.md)、[0.8.148.md](./0.8.148.md)）。

## 最近 dev 说明（保留）

- [0.8.129-dev.md](./0.8.129-dev.md)：测试分层体系落地（七层 + CI）+ 测试阶段缺陷修复 + 工具链/CI 加固。
- [0.8.135-dev.md](./0.8.135-dev.md)：构建期进程/CPU 收口 + 系统 CPU 归属采样现场记录。

## 历史归档

- [archive/0.8.2-0.8.46.md](./archive/0.8.2-0.8.46.md)：`0.8.2`–`0.8.46-dev` 逐版说明（原文保留）。
- [archive/0.8.76-0.8.99-dev.md](./archive/0.8.76-0.8.99-dev.md)：`0.8.76-dev`–`0.8.99-dev` 逐版说明（合并归档）。
- [archive/0.8.100-0.8.128-dev.md](./archive/0.8.100-0.8.128-dev.md)：`0.8.100-dev`–`0.8.128-dev` 逐版说明（合并归档）。
- [archive/2026-11-04-rg-storm-root-cause.md](./archive/2026-11-04-rg-storm-root-cause.md)：0.8.136 工作区路径守卫的根因取证。
- [archive/compile-link-alignment-round4.md](./archive/compile-link-alignment-round4.md)：命令快照测试的期望值来源。
- [archive/progress-history-0.8.89.md](./archive/progress-history-0.8.89.md)：0.8.89 及以前的逐轮开发记录。
- `0.8.47-dev`–`0.8.75-dev` 未单独出发布说明，逐轮记录见 [`docs/dev/progress.md`](../dev/progress.md)。

## GitHub Release 页面（pages/）

[`pages/`](./pages/) 存放**发布页正文**（每条 release 一个文件，文件名 = tag）。它们与里程碑说明的区别：

| | `release/<ver>.md` | `release/pages/<tag>.md` |
|---|---|---|
| 面向 | 仓库读者（历史与对齐依据） | GitHub Releases 页面访客 |
| 链接 | 相对（可点进仓库） | **绝对 URL**（Release 页面无仓库上下文） |
| 结构 | 自由（现象 / 根因 / 修复 / 验证） | **固定模板**（见下） |

生成与校验（`tests/contract/gen-release-notes.js`）：

```powershell
node tests/contract/gen-release-notes.js --check        # 校验全部发布页（CI/契约用）
node tests/contract/gen-release-notes.js --emit <tag>   # 输出到 .cb-tools/release-body/<tag>.md
node tests/contract/gen-release-notes.js --all          # 批量输出
```

发布页模板（对齐 `0.8.127`–`0.8.131`）：

```markdown
# Originium IDE for Code::Blocks <ver>

> 发布日期：YYYY-MM-DD ｜ 正式版（<上一版> → <ver> 里程碑汇总）

## 概述            ← 1 段定位 + 3–6 条要点 + 「同时包含：…」；详细内容留在 release/<ver>.md
## <emoji> <主题>   ← 按主线分节，问题 / 根因 / 修复
## ✅ 验证          ← 分层回归数字 + 真机实测
## ⚠️ 行为变化与升级提示
## 📦 安装          ← 附件名 originium-ide-<ver>.vsix + VS Code 1.102.0+
## 📬 完整变更      ← 里程碑说明 + 提交对比（绝对链接）
```

发布步骤（`gh` 从仓库根执行）：

```powershell
node tests/contract/gen-release-notes.js --emit 0.10.1
gh release create v0.10.1 "release/originium-ide-0.10.1.vsix" `
  --title "0.10.1" --notes-file ".cb-tools/release-body/0.10.1.md"
gh release edit v0.10.1 --latest=true
```

约定：**Release 标题 = 纯版本号**（不带主题、不带英文）；正文一律用 `--notes-file` 传入（避免中文 / 反引号转义）；
`Latest` 只给最新一个版本；历史 tag（`v0.8.11-stable`）标题用纯版本号 `0.8.11`。
**pages 只放发布页摘要（建议 ≤80 行）**，逐项细节留在 `release/<ver>.md`，避免两处重复维护。

> **更名说明（0.10.0 起）**：产品名由 `Code::Blocks for VS Code` 改为 `Originium IDE for Code::Blocks`，
> 扩展 ID 由 `robinmaomao.codeblocks-vscode` 改为 `robinmaomao.originium-ide`，VSIX 前缀随之改为 `originium-ide-`。
> `gen-release-notes.js` 的 H1 与附件名校验同时接受新旧两种写法，历史发布页无需改写。

> 维护约定：新增发布说明用 `0.8.xx-dev.md`；发布后正式版里程碑同步进 [CHANGELOG](../../CHANGELOG.md)；
> 同时补一份 `pages/<tag>.md` 并跑 `--check`；提交日志不写轮次编号。
