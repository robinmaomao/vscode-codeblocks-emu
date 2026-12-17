# Originium IDE for Code::Blocks

> 语言：**中文** ｜ [English](./README.en.md)

Originium IDE 是原生移植 Code::Blocks 核心功能到 VS Code 的扩展 —— 一个直接驱动 GCC/GDB 的「迷你 IDE 内核」，**不是** `.cbp` → `tasks.json` 的桥接。

直接在 VS Code 中打开 `.cbp` / `.workspace` 工程，即可获得与 Code::Blocks 对齐的构建、调试与工程浏览体验。

> **作者**：Robinmaomao ｜ **版本**：0.10.5

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE.md)

> **许可证说明**：本扩展的 TypeScript 代码为独立重写（非复制 GPL 源码）；其中错误正则表（`resources/compilers/options_common_re.xml`）与命令模板（`resources/compilers/options_gcc.xml`）源自 GPL v3 的 Code::Blocks `compilergcc` 资源，因此整体按 GPL v3 发布，详见 [LICENSE.md](./LICENSE.md)。

> 📖 详细的功能介绍、使用说明与 **RISC-V 交叉编译完整示例**见 [docs/guide/usage.md](./docs/guide/usage.md)（英文版 [docs/guide/usage.en.md](./docs/guide/usage.en.md)）；逐项对齐依据见 [docs/guide/alignment.md](./docs/guide/alignment.md)；Code::Blocks 对话框移植方法与踩坑见 [docs/dev/cb-porting-lessons.md](./docs/dev/cb-porting-lessons.md)；Doxygen、打印、Fortran、环境变量、Valgrind 等配套扩展见 [推荐扩展](./docs/guide/recommended-extensions.md)。

> **非官方声明**：本扩展是社区个人开发者基于公开资料对 Code::Blocks 功能的**独立重写与移植**，与 Code::Blocks 官方项目及其作者 / 团队**无任何隶属、合作或背书关系**，也不代表其立场；「Code::Blocks」名称与标识版权归其原作者所有，此处仅用于说明所对标的功能与兼容目标。问题反馈请提交到 [本仓库 Issues](https://github.com/robinmaomao/vscode-codeblocks-emu/issues)，**不要**提交给 Code::Blocks 官方。
>
> **Disclaimer (unofficial)**：This is an unofficial, community-developed re-implementation of Code::Blocks features for VS Code. It is **not affiliated with, endorsed by, or sponsored by** the Code::Blocks project or its authors. "Code::Blocks" is used solely to describe the feature set it is modelled after. Please report issues to [this repository](https://github.com/robinmaomao/vscode-codeblocks-emu/issues), **not** to the Code::Blocks team.

> **名称说明**：`Originium`（源石）是游戏《明日方舟》中的虚构矿物名，此处仅作命名致敬，本扩展与鹰角网络（Hypergryph）及《明日方舟》团队**无任何隶属、合作或背书关系**；「Code::Blocks」名称归其原作者所有，本项目为社区独立重写，与 Code::Blocks 官方无关。

## 截图

> 以下截图均由本扩展在真实 VS Code 中运行录制（示例工程即仓库内的 [`test-project/`](./test-project/)：3 个 `.cbp` + 1 个 `.workspace`）。

### 打开工作区：自动检测并多选打开 `.cbp` / `.workspace`

![自动检测并多选打开工作区内的工程](./docs/images/detect-open-projects.png)

### 工程树 · 项目管理 · 工程分析

![工程树与工程分析](./docs/images/project-tree.png)

### 构建：状态栏菜单 → Build Workspace → 实时构建日志

![构建流程巡览](./docs/images/build-tour.gif)

![构建日志与结果](./docs/images/build-log.png)

### Code::Blocks 菜单（状态栏 `Menu`：9 大顶级菜单 + 图标 + 快捷键）

![Code::Blocks 菜单](./docs/images/cb-menu.png)

![Build 子菜单](./docs/images/cb-build-menu.png)

## 特性

### 工程与构建

- 📁 **原生工程解析**：直接加载 `.cbp` / `.workspace`（`fast-xml-parser`），完整还原 `Project` / `BuildTarget` / `ProjectFile` 内存模型，支持虚拟目标与虚拟文件夹。
- 🔨 **真实构建引擎**：不依赖 `tasks.json`。内置 Code::Blocks 的命令模板 + 宏展开（`$compiler $options $includes ...`），直接 `spawn` 编译/链接进程；增量编译（源文件 + `#include` 头文件 + 链接输入 mtime 比对）。
- ⚙️ **编译器管理**：完整解析 `options_<id>.xml`（含 `extends` 继承、`<if platform>` 平台分支、`<Common>` 引用）；内置 Code::Blocks 全量编译器选项/元数据资源，读取真实显示名与 master 路径；自动探测 GCC / MinGW / Clang / MSVC / RISC-V、AVR / MSP430 / SDCC、TCC / Borland C++ / Digital Mars / ARM ELF / PowerPC EABI、OpenWatcom / Cygwin / MSYS2 / TDM / DMD / GDC / gfortran 等常见工具链；支持从 Code::Blocks 的 `default.conf` 读取**用户自定义交叉编译器**。
- 🗂️ **多项目管理**：同时打开多个 `.cbp`，工程树支持拖拽排序（即编译顺序）、上移/下移、移除项目、活动项目高亮；打开工作区自动检测 `.cbp`，多选弹窗（目录名/文件名、默认全选）或状态栏入口随时重新打开。
- 📂 **工程树浏览**：按公共顶层目录（`relativeToCommonTopLevelPath`）展开的多层嵌套目录树、文件类型图标、缺失文件标记、目录优先排序（对齐 VS Code Explorer）。
- 🔎 **工程搜索（Project Search）**：侧边栏专用视图，**只搜索已打开 `.cbp` 工程**（文件/内容双模式、活动工程优先、点击跳转、可停止）；顶部搜索历史 + `保留历史` 可视化开关，`Ctrl+Alt+P` 直达文件模式；不替换内置搜索、不扫描工作区外文件。
- 🧩 **右键菜单**：项目节点支持增量编译/全量编译/添加文件；文件节点支持从项目移除、打开所在目录、切换编译/链接开关（写回 `.cbp`）。
- 📄 **单文件编译 / 单文件 Clean**：工程树右键文件 → `Build File`（对齐 Code::Blocks `CompileFile`：DepsSearchStart + IsObjectOutdated 增量判断，命令与整目标构建字节级一致）/ `Clean File`（删对象与 `.depend` 依赖文件）。
- 🔔 **外部修改检测**：已打开的 `.cbp` 被其它程序（编辑器 / 版本控制 / Code::Blocks 本体）修改时按设置
  `codeblocks.detect.checkExternalChanges` 弹窗询问重新加载（等价 CB 的「文件已被修改」提示），或手动命令
  `Code::Blocks: 从磁盘重新加载工程`；扩展自身写盘与「忽略」后不重复弹。
- ⏹️ **随时停止构建**：构建通知上的 ❌ 按钮或命令 `Code::Blocks: Stop Build`；Windows 下 `taskkill /T /F` 强杀整棵进程树（cmd → gcc → cc1/as/ld 无残留），取消不计入失败。
- 🛡️ **Rebuild 确认**：Rebuild 前弹出模态确认框（对齐 Code::Blocks），普通 Build 不弹窗。
- 🚀 **构建语义对齐 Code::Blocks（节选）**——逐项依据见 [docs/guide/alignment.md](./docs/guide/alignment.md)：
  - **文件类型判定**对齐 `FileTypeOf`：汇编源（`.S`/`.s`/`.asm`/`.ss`/`.s62`）正确编译并参与链接；链接脚本（`.ld`）等非源文件默认不编译不链接；`<Option buildCommand>` 自定义命令按 `use="1"` 语义识别。
  - **构建时序**：pre/post build 脚本（`.bat` / 命令，Windows 下实时读取系统 PATH）；项目级 pre/post 每次构建各执行一次、目标级按目标执行、post-build 按「实际产生命令」门控；Rebuild = Clean + Build；Banner 顺序/文案与 up-to-date 判定对齐 Code::Blocks 状态机。
  - **命令行与产物**：含空格工具链路径自动加引号；链接/打包对象逐文件加引号（`QuoteStringIfNeeded`，源文件/子目录含空格不截断）；无 `object_output` 时对象目录默认 `.objs`（对齐 `GetObjectOutput`）；超长命令行自动改用响应文件（`@file`）；静态库归档先删旧库再 ar；对象目录 `CreateDirRecursively` 自动创建 + `GetCommonTopLevelPath` 布局。
  - **细节对齐**：库输出文件名策略（`prefix_auto` / `extension_auto`、动态库 import 库规则）；路径分隔符与 `map.txt` 等产物对齐（`wxPATH_NATIVE`）；目标类型数字映射（正确区分 `-mwindows`）；`max_reported_errors` 错误数截断；**编译输出按完整行判定 UTF-8/GBK**（同一命令里 GBK 路径 + UTF-8 源码摘录都不乱码）。
  - **重链与宏**：外部依赖强制重链（`external_deps` / `additional_output` / 链接库 mtime 比对，缺失 WARNING）+ 编译器全局搜索目录（`default.conf`）+ 项目自定义变量宏展开；宏展开全集对齐 `MacrosManager::ReplaceMacros`（`$(#全局变量[.成员])`、内置宏、环境变量回退、`$$`/`%%` 反转义）。

### 调试（GDB）

- 🐞 **自研内联 DAP 调试适配器**：直接驱动 `gdb -i=mi`——断点（条件/命中次数/日志）、单步（含指令级）、变量查看与修改（含深层成员）、调用栈、线程、表达式求值、反汇编视图、Memory 内存查看、Registers 寄存器视图、数据断点、异常断点、运行到光标、Set Next Statement、指令断点、附加进程、Detach、Add Symbol File、Send GDB Command（Debug Console `-` 前缀透传 MI）、多调试会话路由（聚焦会话优先）；另有针对 MinGW GDB 7.6.1–8.1 的多项兼容修复（程序输出转发、Step Out / 条件断点 / 寄存器读取等）；**F5 已接入**：无 `launch.json` 时按活动工程目标直接启动调试，`Select and Start Debugging` 中亦可见 `Code::Blocks GDB`。详见 [docs/guide/usage.md](./docs/guide/usage.md)。

### IntelliSense 与符号

- ✨ **IntelliSense 补全**：自动生成 `compile_commands.json`（复用与 Code::Blocks 对齐的编译命令，写到工作区外缓存并更新 clangd 用户配置；改 `codeblocks.clangd.*` 或编译器设置后自动重新生成，改编译器还会重启 clangd 刷新已打开文件），配合 clangd 获得补全 / 跳转 / 悬停 / 重命名等能力；未安装 clangd 时自动回退到项目内轻量符号补全 / 悬停 / 跳转。
- 🔍 **符号浏览器（Symbols）**：对齐 Code::Blocks Symbols 面板，按 函数 / 宏 / 类型 / 变量 分组展示项目符号，点击精确定位。

### 界面与快捷键

- 🌐 **中英文界面语言**：静态贡献（命令标题 / 设置描述 / 视图名）跟随 **VS Code 显示语言**（`package.nls.json` 英文默认 + `package.nls.zh-cn.json` 中文）；运行时文案（弹窗 / QuickPick / 状态栏 / WebView 面板标题）由设置 **`codeblocks.ui.language`**（`auto` / `en` / `zh-cn`，默认 `auto`）控制并**即时生效**，也可用命令 `Code::Blocks: Switch UI Language…` 切换（三态选择 + 一键重载窗口）。详见 [docs/dev/i18n.md](./docs/dev/i18n.md)。
- 🗂️ **Code::Blocks 菜单（状态栏 `Menu`）**：一级固定 File / Edit / View / Search / Project / Build / Debug / Tools / Settings 九大菜单，**每项都有图标**；支持子菜单下钻（label 末尾 `›`）、**面包屑标题 + 返回**、分隔线与快捷键标注；Recent Files / Recent Projects / Workspace Build Order 收在 File 内；Build 菜单含 Compile Current File（Ctrl+Shift+F9）、Workspace 三连（Build / Rebuild / Clean Workspace）、Abort、Errors（上一/下一/清除全部）、Select Target、Export Makefile、Export compile_commands.json；未打开工程 / 无调试会话 / 无 `.workspace` 时相关项统一标注；悬停就地展开常用命令链接。
- ⌨️ **快捷键与冲突处理**：默认键位全部避开 VS Code 默认（`Alt+G` Goto File / `Shift+F2` Project 视图 / `Alt+F1-F2` 错误导航 / `Ctrl+Shift+R` Replace in Files 等 CB 键位）；设置 `codeblocks.keybindings.cbStyle` 启用 **CB 保真键位**（F5 断点、Ctrl+R 替换 等 12 项，会覆盖 VS Code 默认，可随时关闭）；命令 `Code::Blocks: Check Keybinding Conflicts` 扫描内置默认 / 用户 keybindings.json / 其它扩展并生成冲突报告。
- 🎛️ **快捷键可配置**：设置 `codeblocks.keybindings.overrides`（31 项：构建/调试/错误导航/工程管理 + 外部别名 + CB 保真组）为唯一数据源，修改后**自动写入用户 keybindings.json**（自定义键 + 对默认键的移除规则；仅托管条目、注释保留、首次备份、回读校验回滚）；另提供**可视化设置面板**（`Code::Blocks: Keybinding Settings`：按键捕获录入、行内冲突/生效状态、检查冲突、方案导入导出）。
- 🎨 **专用语法高亮**：为链接脚本（`.ld` / `.lcf`）、GNU 汇编（`.S` / `.s`，RISC-V）、`.xm` 配置脚本提供专用 TextMate 语法高亮；安装时自动写入仅作用于这些文件的 token 颜色规则，不覆盖用户其他配色；汇编行注释默认 `//`（预处理的 `.S` 安全），可经设置 `codeblocks.editor.asmHashComment` 切回 GAS 原生 `#`（原生 `.s` 直接汇编建议开启）。

### 日志与输出

- 📋 **结构化构建日志**：构建摘要树（编译器 / 编译统计 / 链接结果 + **错误 (N) / 警告 (N) 分组**，诊断挂在分组下一层级），点击诊断节点精确定位到行列；`F4` / `Shift+F4` 循环跳转错误。
- 🖥️ **构建输出**：单行完成式进度（`✔️ [Compiled] 123-248 xxx.c (2.0s)`）与 `[Skipping]` / `[Linking]` / `[Archiving]` 状态；构建结束在输出末尾给出 Emoji 汇总块（编译/跳过/失败、链接结果、错误/警告数、耗时、最慢 Top3、编译时间）。输出通道默认普通模式（窗口重载清空；警告 `⚠️` / 错误 `❌` 文本标记）；`codeblocks.build.persistLog` 可切换为日志通道（分级着色、跨窗口保留历史；切换需重载窗口，改动时会弹提醒 + 一键重载），`codeblocks.build.outputTimestamp` 为普通通道附加每行时间戳。

### 工具

- 📊 **辅助工具**：代码统计、TODO 扫描、AStyle 格式化、**Tidy 注释**、**头文件保护**（含新建自动插入）、**Swap Header / Source**、**Copy Strings**、**Profiler (gprof flat profile / call graph / `-A` 源码注解 / CSV·HTML 导出)**、**AutoVersioning**（`.cbp` 配置 + `version.h` 构建钩子）、**跨库符号搜索 (SymTab)**、**自定义工具**（Configure tools：`codeblocks.tools` + Tools 菜单动态条目）、**编译器命令查看**（Show Compiler Commands）、**Makefile 导出**（Export Makefile）、**工程导入**（Dev-C++ / VC6 / VS2010+ → `.cbp`）、**工作区依赖编辑**（含环路检测）、**打开 default.conf**（全局设置手工编辑入口）。

### Agent（Copilot / MCP / CLI）

- 🤖 **Agent 全控制**（0.9.0 起）：11 个 Language Model Tools + 内嵌 MCP server + 独立 `cb-cli`，让 Copilot agent / MCP 客户端 / CI 读取与修改 `.cbp`、构建/清理、运行、调试、导出、探测编译器；三端共用同一份实现。
- 🔒 **开关**：`codeblocks.agent.enabled`（默认开）一键关闭全部工具与 MCP 暴露；`codeblocks.agent.readOnly`（默认关）只放行查询类工具。未受信任工作区一律按关闭处理，切换即时生效。
- 🧩 **上手与护栏**：内置 `codeblocks-project` Agent Skill（可用 **Code::Blocks: Install Agent Skill…** 安装到工作区/用户目录）、`@codeblocks` 快捷命令、写入/执行前确认、`codeblocks.agent.allowScripts` 脚本总闸。
- ↩️ **变更可撤销**（0.10.0 起）：所有 Agent 工具调用有本地审计；`.cbp` / `.workspace` 写入保存快照，可用 **Code::Blocks: Agent Change History…** / **Undo Last Agent Change** 撤销最新一条，外部修改默认拒绝覆盖。
- 详见 [Agent 控制（Copilot / MCP / CLI）](./docs/guide/agent-control.md)、[Agent recipes](./docs/guide/agent-recipes.md) 与 [Agent 变更历史](./docs/guide/agent-history.md)。

## ⚠️ 已知限制（不支持的功能）

以下 Code::Blocks 功能暂未移植，遇到相关配置时扩展会明确警告或跳过：

| 功能 | 说明 |
|------|------|
| **Squirrel 构建脚本**（`<Script file="*.script"/>`） | Squirrel 脚本引擎未移植，构建时输出警告并跳过 |
| **makefile 项目模式（部分）** | Build / Rebuild / Clean / CompileFile / DistClean 已按 `<MakeCommands>` 执行（含 `execution_dir`）；其余 Make 子命令未单独暴露 |
| **Profiler / SymTab 子集** | gprof flat profile 与工程链接库符号搜索已支持；call graph 交互树、源码注解、任意目录批量扫描未实现 |
| **default.conf 全局设置编辑**（B1/B2/C4） | 评估后不做：default.conf 为 Code::Blocks 本体私有配置（CB 退出/打开设置时整文件覆写，写入竞态无法消除）；全局目录/选项/库/变量已被完整读取生效。替代：`Settings → Default Config…` 打开文件手工编辑 |

> 完整限制清单（含 `<if exec>`、console runner 等）见 [docs/guide/usage.md](./docs/guide/usage.md) §16 与 [docs/guide/alignment.md](./docs/guide/alignment.md)。
> 部分 Code::Blocks 工具（CppCheck / 正则测试台 / nm 查看等）不在本扩展重复实现，推荐使用成熟 VS Code 扩展替代（见使用说明 §16）。

## 安装

> 要求 VS Code **1.102.0+**（Agent 控制使用的 Language Model Tools / MCP provider API 需 1.102）；安装或更新后如功能未生效，请执行 **Reload Window**。
>
> Agent Skill 的**自动发现**（`contributes.chatSkills`）需 VS Code **1.108.0+**；1.102–1.107 可用 **Code::Blocks: Install Agent Skill…** 把 `SKILL.md` 安装到工作区 `.github/skills/` 或用户 `~/.copilot/skills/`，低版本不保证自动加载。

### 方式一：从 VS Code Marketplace 安装（推荐）

在 VS Code 扩展视图搜索 **Originium IDE for Code::Blocks**，或：

```powershell
code --install-extension robinmaomao.originium-ide
```

### 方式二：从 GitHub Releases 安装

从 [Releases](https://github.com/robinmaomao/vscode-codeblocks-emu/releases) 下载 `originium-ide-0.10.5.vsix`：

```powershell
code --install-extension originium-ide-0.10.5.vsix --force
```

### 方式三：从源码构建

```powershell
npm install
npm run package
code --install-extension originium-ide-0.10.5.vsix --force
```

> `npm run package` = `vsce package`（打包前会自动执行 `vscode:prepublish` 钩子 = `tsc` 编译（`dist/`，本地测试用）+ esbuild 单文件打包（`bundle/extension.js`，发布入口））；直接运行 `npx vsce package` / `npx vsce publish` 同样会自动构建，不会打进过期或缺失的 `bundle/`；Windows 下建议使用 `npm.cmd` / `npx.cmd`（PSReadLine 执行策略）。

### 开发调试

开发环境（Node 24 LTS、w64devkit/gcc/gdb、依赖安装与分层测试）见 [docs/dev/setup.md](./docs/dev/setup.md)；AI 辅助开发工作流（指令 / Skills / Prompts / Agents / Hooks）与每轮经验自动沉淀见 [docs/dev/ai-workflow.md](./docs/dev/ai-workflow.md) 与 [docs/dev/experience/README.md](./docs/dev/experience/README.md)。

```powershell
npm ci
npm run compile
npm run bundle
npm run bundle:search
code --extensionDevelopmentPath="." --disable-extensions --new-window
```

## 使用

### 快速开始

1. 打开包含 `.cbp` / `.workspace` 的文件夹（自动检测并提示选择要打开的工程），或执行命令面板的 **`Code::Blocks: Open Project (.cbp)`**。
2. 左侧活动栏点击 **Code::Blocks** 图标，展开面板：
   - **Project**：工程树（多项目 + 嵌套目录 + 文件浏览；项目行悬停有 Build / Rebuild / Clean / Properties 快捷按钮）
   - **Project Search**：工程内搜索（只搜已打开 `.cbp`；文件/内容双模式、活动工程优先、点击跳转、顶部搜索历史与 `保留历史` 开关；`Ctrl+Alt+P`）
   - **Analysis**：工程分析（按工程展示 `.cbp` 重要属性；悬停显示对应配置片段，点击在 `.cbp` 中定位，右键可复制；顶部为「最近构建」入口）
   - **Symbols**：符号浏览器（默认隐藏，可从 ⋯ → Views 调出或设置 `codeblocks.ui.symbolsView` 控制）
   - **Build Log**：结构化构建摘要，位于**底部 Panel 的「Build Log」标签页**（`Ctrl+J` 打开）
3. 状态栏最左为 **`⊞ Menu`**（Code::Blocks 菜单栏：一级 9 个带图标菜单，子菜单支持面包屑与返回，悬停就地展开常用命令链接）。
4. 状态栏另有 **构建目标（Target）**、**构建菜单（Build）**、**编译器（Compiler）**；构建菜单包含 Build / Rebuild / **Build Workspace** / **Rebuild Workspace**；构建中点击 Build 项可停止构建。

> 视图位置、大小可自由拖动，VS Code 自动保存并恢复；命令 **`Code::Blocks: Reset View Layout`** 一键恢复默认排布。

### 构建

- **构建**：`Ctrl+F9`；或状态栏 `Build` → `Build` / 菜单 `Build → Build`
- **全量编译**：`Ctrl+F11`；或状态栏 `Build` → `Rebuild` / 菜单 `Build → Rebuild`（**弹确认框**后执行）
- **编译当前文件**：`Ctrl+Shift+F9`，或菜单 `Build → Compile Current File`
- **清理**：菜单 `Build → Clean`（无默认快捷键）
- **构建并运行**：`F9`
- **运行**：`Ctrl+F10`
- **停止构建**：构建通知上的 ❌ 按钮，或命令 `Code::Blocks: Stop Build`

> 构建为**增量编译**（源文件与 `#include` 头文件 mtime 比对，头文件更新也触发重编译）；`Rebuild` 对齐 Code::Blocks，先清理对象目录再全量重编译。链接库/外部依赖（`external_deps`）更新会自动触发重链接；Rebuild 后的纯增量构建不会重复执行 post-build 脚本（对齐 Code::Blocks）。

### 更多用法

工程树操作（多项目拖拽排序 / 文件编译·链接开关 / 单文件 Build·Clean）、错误导航（`F4` / `Shift+F4`）、快捷键与命令全集、各面板说明，见 **[docs/guide/usage.md](./docs/guide/usage.md)**（§3 界面 / §6 构建 / §11 快捷键 / §13 设置）——README 不再重复维护。

## 配置（常用设置）

| 设置项 | 默认值 | 说明 |
|--------|--------|------|
| `codeblocks.compilerId` | `gcc` | 默认编译器 ID（对应 `options_<id>.xml`） |
| `codeblocks.masterPath` | `` | 编译器安装根目录（留空则从 PATH 探测） |
| `codeblocks.parallelJobs` | `8` | 并行编译任务数（默认 8；0 = 自动：当前主机逻辑核数，最多 32） |
| `codeblocks.saveBeforeBuild` | `true` | 构建前自动保存 |
| `codeblocks.compilerPrograms` | `{}` | 编译器程序完整路径（交叉编译器由探测自动写入） |
| `codeblocks.astyleOptions` | `["--style=allman", "--indent=spaces=4"]` | AStyle 格式化选项 |
| `codeblocks.maxReportedErrors` | `50` | 单次构建最多收集的错误数（0 = 不限制） |
| `codeblocks.build.verboseOutput` | `false` | 构建详细输出：完整编译命令行、Clean 逐文件删除列表、增量跳过列表（对齐 Code::Blocks 详细模式） |
| `codeblocks.build.profile` | `false` | 构建性能探针：构建结束输出 `[profile]` 阶段计时块（与 `CB_BUILD_PROFILE=1` 等效） |
| `codeblocks.build.performanceAdvisor` | `false` | 构建性能顾问：输出归因告警（宿主卡顿 / CPU 饱和 / 杀软 / 文件扫描器 / 低内存）；默认关闭，`build.profile` 或 `build.sampleSystem` 开启时自动生效 |
| `codeblocks.build.skipIncludeDeps` | `false` | 增量编译跳过 `#include` 头文件依赖扫描（对齐 Code::Blocks /skip_include_deps 设置） |
| `codeblocks.build.compilerCache` | `none` | 编译缓存（ccache/sccache，保护性增强，默认关）：启用后仅标准编译命令前置缓存程序（链接/资源/脚本不注入）；未找到工具时构建回退原编译器（不使构建失败）；命令「Install Compiler Cache (ccache/sccache)…」提供安装引导 |
| `codeblocks.build.compilerCachePath` | `` | 编译缓存工具显式路径（留空 = 自动探测 PATH 与常见安装目录；显式路径无效等同未找到） |
| `codeblocks.build.cleanResponseFiles` | `false` | Clean/Rebuild 时删除对象目录下响应文件（`*.respFile`，超长命令的 `@file` 临时输入）；默认关=对齐 CB 不清理，开启避免旧文件永久遗留 |
| `codeblocks.build.scriptExitGraceMs` | `1500` | pre/post-build 脚本结束**宽限上限**（毫秒，0–60000）：命令本体退出后**管道安静约 250ms 即继续**，最多不超过本值；期间管道关闭立即继续。Code::Blocks 只等命令本体 → 设 `0` 完全对齐（脚本内后台程序 `start`/守护进程不再拖慢 post-build）；需等后台程序结束时请用前台命令或 `start /wait` |
| `codeblocks.build.scriptCommandTimeoutMs` | `0` | 单条 pre/post-build 脚本命令超时（毫秒，0 = 不超时，与 Code::Blocks 无限等待一致；上限 3600000）：超时强杀命令整棵进程树并记构建失败，适用于脚本内网络盘（SMB）重连、上传服务（.NET 默认 100s 超时）等阻塞场景；脚本运行期间每 5s 输出「仍在运行」心跳行 |
| `codeblocks.clangd.enabled` | `true` | 是否启用 clangd 集成（自动生成 `compile_commands.json` 并更新 clangd 用户配置）；关闭时回退轻量补全，并提醒「既有扩展片段仍会被 clangd 读取」（可打开配置清理） |
| `codeblocks.clangd.buildLogDiagnostics` | `build` | 检测到 clangd 时 Build Log 的诊断来源：`build` = 构建引擎完整诊断（默认）；`clangd` = clangd 诊断（仅打开过的文件） |
| `codeblocks.clangd.forcedIncludes` | `["global.h"]` | clangd 分析头文件时强制预包含的基础头文件名（默认 `global.h`：类型/宏/寄存器/库封装等基础上下文；勿用「包含所有头文件」的全量主头文件，否则递归包含产生误报） |
| `codeblocks.clangd.headerMacroContext` | `auto` | 自动从源文件公共前置头推导头文件宏上下文：用真实编译器展开前置头，只把头文件 `#if`/`#ifdef` 实际使用的宏以 `-D` 参数注入 header fallback（不再生成上下文头文件），并把宏的 Go to Definition 导航回原始定义头文件。`auto` = 开启；`off` = 关闭，仅用 `forcedIncludes` |
| `codeblocks.clangd.suppressedWarnings` | `["-Wunused-function", "redefinition_different_typedef"]` | 在 clangd 诊断中压制的诊断（`-W` 组名或诊断名）：默认压制嵌入式 SDK 跨界误报——静态函数编译期断言（`-Wunused-function`）与 SDK 头 vs 工具链系统头的 typedef 冲突（`__int32_t` 等）；移除对应项即恢复显示 |
| `codeblocks.clangd.suppressHeaderDiagnostics` | `true` | 压制头文件（`.h`）单独分析时的全部诊断（SDK 头不自包含，误报多；`.c` 诊断不受影响） |
| `codeblocks.clangd.unusedIncludes` | `none` | 写入 `Diagnostics.UnusedIncludes`：`none` 关闭提示（默认）/ `strict` 提示 / `omit` 不写该键（交 clangd 默认或你的配置） |
| `codeblocks.clangd.headerInsertion` | `never` | 写入 `Completion.HeaderInsertion`：`never` 补全不自动插入 `#include`（默认）/ `iwyu` clangd 默认行为 / `omit` 不写该键 |
| `codeblocks.clangd.indexBackground` | `default` | 写入 `Index.Background`：`default` 不写 / `skip` 不建后台索引（大 SDK 省 CPU/内存）/ `build` 显式开启 |
| `codeblocks.clangd.indexStandardLibrary` | `default` | 写入 `Index.StandardLibrary`：`default` 不写 / `false` 不预索引标准库（裸机省内存）/ `true` 显式开启 |
| `codeblocks.clangd.clangTidy` | `default` | `default` 不写 / `off` 写入 `Diagnostics.ClangTidy.Remove: ['*']` 关闭全部 clang-tidy 检查 |
| `codeblocks.clangd.completionAllScopes` | `default` | 写入 `Completion.AllScopes`：`default` 不写 / `no` 只提示可见作用域 / `yes` 显式开启 |
| `codeblocks.clangd.inlayHints` | `default` | 写入 `InlayHints.Enabled`：`default` 不写 / `off` 关闭内联提示 / `on` 开启 |
| `codeblocks.clangd.documentationCommentFormat` | `default` | 写入 `Documentation.CommentFormat`：`default` 不写 / `doxygen` 悬停显示参数与返回值说明 / `markdown` / `plaintext` |
| `codeblocks.clangd.excludeDirs` | `[]` | 写入 `If.PathExclude`：这些目录名（如 `obj`、`bin`）下的文件不套用本工程片段 |
| `codeblocks.clangd.builtinHeaders` | `clangd` | 写入 `CompileFlags.BuiltinHeaders`：`clangd` 用 clangd 内建头（默认）/ `queryDriver` 用交叉编译器内建头（配 `--query-driver`） |
| `codeblocks.clangd.queryDriver` | `false` | 开启后若 `clangd.arguments` 缺 `--query-driver` 则在输出通道提示（命令 `Configure clangd --query-driver` 可一键写入） |
| `codeblocks.clangd.extraConfig` | `""` | 自由 YAML，作为同作用域**后置**片段注入（可覆盖扩展写入的任意键；扩展自动补 `If.PathMatch`） |

> 完整 99 项设置（10 个分区，中英双语描述）见 [docs/guide/settings.md](./docs/guide/settings.md)（英文版 [settings.en.md](./docs/guide/settings.en.md)）。另有 clangd 命令：`Code::Blocks: Clean Stale clangd Config Fragments`（清理失效片段 + 孤儿缓存目录，预览后确认）、`Code::Blocks: Configure clangd --query-driver`（交叉编译器保真）与 `Code::Blocks: Refresh clangd Diagnostics`（外部改动后只刷新已打开文件诊断，不重启/不重建索引）。

## 架构

```
.cbp / .workspace (XML)
   → model/parser.ts        ProjectParser（.cbp/.workspace 解析）
   → model/types.ts         数据模型（TargetType / Project / BuildTarget / ProjectFile）
   → compiler/optionsLoader.ts   options_<id>.xml 完整解析（extends / 平台条件）
   → compiler/commandGenerator.ts  宏展开 + 命令行生成
   → build/buildEngine.ts    构建引擎（增量编译 + 派生进程 + 对象目录创建）
   → build/outputParser.ts   错误/警告解析 → VS Code Diagnostics
   → debug/gdbDebugAdapter.ts  DAP 调试适配器 → GDB MI
   → ui/projectTreeProvider.ts  工程树视图
```

### 源码结构

```
src/
├── extension.ts             扩展入口（命令注册 / 构建编排 / 状态栏）
├── model/                   .cbp/.workspace 解析 + 数据模型 / 虚拟文件夹 / 属主索引
├── compiler/                编译器模型 / 选项 XML 解析 / 命令生成 / 工具链探测
├── build/                   构建引擎 / 输出解析 / 脚本执行 / 编译缓存适配
├── debug/                   GDB MI 会话 / DAP 适配器 / 远程调试
├── tools/                   TODO 扫描 / 代码统计 / AStyle / 快捷键配置
└── ui/                      工程树 / 分析 / 菜单 / WebView 面板
```

## 交叉编译器（RISC-V 等）

扩展会从 `%APPDATA%\CodeBlocks\default.conf` 读取 Code::Blocks 的「用户自定义编译器」（`/compiler/user_sets/<id>`），自动解析其 `C_COMPILER` / `LINKER` 等可执行程序路径。因此 `.cbp` 中使用 `compiler="riscv32-elf"` 这类自定义编译器 ID 的工程，无需额外配置即可直接构建。

## 许可证

[GPL v3](./LICENSE.md)。本项目从 Code::Blocks 源码（LGPL/GPL v3）移植核心逻辑，`resources/compilers/*.xml` 派生自 GPL v3 源码。
