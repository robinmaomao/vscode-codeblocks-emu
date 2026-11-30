/**
 * 状态栏菜单结构 —— Code::Blocks 菜单栏移植（纯数据层，无 vscode 依赖）
 *
 * 顶级菜单对齐 Code::Blocks：File / Edit / View / Search / Project / Build / Debug / Tools / Settings
 * （CB 的 Plugins / Help 有意不移植，见 docs/guide/alignment.md「菜单对齐」章节）。
 *
 * 本模块只放数据：由 statusBarMenu.ts 渲染为分级 QuickPick；
 * 由 tests/test-menu-structure.js 做静态校验（命令存在性 / 图标覆盖 / 快捷键一致性 / 结构合法性）。
 */

/** 单个菜单项（叶子命令或子菜单父项或分隔线或动态区占位） */
export interface MenuItemDef {
  /** 显示名称（分隔线为空字符串） */
  label: string;
  /** 分隔线 */
  separator?: true;
  /** codicon 名（除分隔线外每项必填；回归测试校验合法性与 100% 覆盖） */
  icon?: string;
  /** 叶子命令（与 children / dynamic 互斥） */
  command?: string;
  /** 命令参数（如 workbench.action.openSettings 的查询串） */
  args?: unknown[];
  /** 子菜单（有 children、无 command） */
  children?: MenuItemDef[];
  /** 动态区占位（打开时渲染二级列表：最近工程 / 工作区构建顺序） */
  dynamic?: 'recents' | 'workspace';
  /** 快捷键展示（与 package.json keybindings 一致；多个用 ' / ' 分隔，回归测试校验） */
  shortcut?: string;
  /** 需要打开工程（无工程时在列表中标注提示） */
  needsProject?: boolean;
  /** 需要打开 .workspace（无工作区文件时在列表中标注提示） */
  needsWorkspace?: boolean;
  /** 需要活动调试会话（无调试会话时在列表中标注提示） */
  needsDebugSession?: boolean;
}

/** 顶级菜单 */
export interface MenuDef {
  label: string;
  /** codicon 名（渲染为 ThemeIcon） */
  icon: string;
  children: MenuItemDef[];
}

/**
 * 菜单项图标（key = label；除分隔线外每项都必须收录）。
 * 取值仅限 VS Code 1.85 已存在的 codicon（tests/fixtures/codicons.json 校验），
 * 避免在最低支持版本渲染为空白（历史问题：`undo` 不是 codicon）。
 */
export const CHILD_ICONS: Record<string, string> = {
  // File
  'New': 'new-file',
  'Empty File': 'file',
  'New Project…': 'file-add',
  'New Build Target…': 'symbol-structure',
  'New File…': 'new-file',
  'From Template…': 'library',
  'Open Project…': 'folder-opened',
  'Open default workspace': 'folder-opened',
  'Import Project…': 'cloud-download',
  'Recent Files': 'history',
  'Open Recent…': 'go-to-file',
  'Clear Recent Files': 'clear-all',
  'Recent Projects': 'folder-active',
  'Workspace Build Order': 'multiple-windows',
  'Save File': 'save',
  'Save File As…': 'save-as',
  'Save Project': 'save',
  'Save Project As…': 'save-as',
  'Save Project as Template…': 'archive',
  'Save All Files': 'save-all',
  'Close Editor': 'close',
  'Close All Files': 'close-all',
  'Close Project': 'remove-close',
  'Save Workspace': 'save',
  'Save Workspace As…': 'save-as',
  'Close Workspace': 'close-all',
  'Project Properties…': 'gear',
  'Properties…': 'gear',
  'Quit': 'sign-out',
  // Edit
  'Undo': 'discard',
  'Redo': 'redo',
  'Cut': 'edit',
  'Copy': 'files',
  'Paste': 'clippy',
  'Highlight Mode…': 'symbol-color',
  'Folding': 'fold',
  'Fold All': 'fold',
  'Unfold All': 'unfold',
  'Fold Current Block': 'fold-down',
  'Unfold Current Block': 'fold-up',
  'Toggle Current Block': 'chevron-down',
  'Case': 'case-sensitive',
  'Uppercase': 'arrow-up',
  'Lowercase': 'arrow-down',
  'Line': 'list-ordered',
  'Duplicate': 'diff-added',
  'Move Up': 'arrow-up',
  'Move Down': 'arrow-down',
  'Delete': 'trash',
  'Transpose': 'arrow-both',
  'Select All': 'selection',
  'Select Next Occurrence': 'list-selection',
  'Select Skip to Next Occurrence': 'arrow-right',
  'Goto Matching Brace': 'symbol-operator',
  'Bookmarks': 'bookmark',
  'Toggle Bookmark': 'bookmark',
  'Previous Bookmark': 'arrow-left',
  'Next Bookmark': 'arrow-right',
  'Clear All Bookmarks': 'clear-all',
  'Add Todo Item…': 'checklist',
  'Swap Header / Source': 'arrow-both',
  'Insert Header Guard': 'shield',
  'Tidy Comments': 'comment-discussion',
  'Encoding…': 'file-binary',
  'End of Line…': 'symbol-string',
  'Parameter Hints': 'lightbulb',
  'Toggle Comment': 'comment',
  'Block Comment': 'comment-discussion',
  'Uncomment': 'comment',
  // View
  'Project': 'project',
  'Symbols': 'symbol-class',
  'Analysis': 'graph',
  'Build Log': 'output',
  'Problems': 'error',
  'Terminal': 'terminal',
  'TODO List': 'checklist',
  'Full Screen': 'screen-full',
  'Reset View Layout': 'refresh',
  // Search
  'Find…': 'search',
  'Find in Files…': 'files',
  'Find Next': 'arrow-down',
  'Find Previous': 'arrow-up',
  'Find Next Selected': 'selection',
  'Find Previous Selected': 'list-selection',
  'Replace…': 'replace',
  'Replace in Files…': 'replace-all',
  'Goto Line…': 'list-ordered',
  'Goto Next Changed Line': 'arrow-small-down',
  'Goto Previous Changed Line': 'arrow-small-up',
  'Goto File…': 'go-to-file',
  'Project Search': 'files',
  'Find Project Files…': 'search',
  'Search in Project Files…': 'search-save',
  'Open Include File…': 'file-symlink-file',
  // Project
  'Add Files…': 'add',
  'Add Files Recursively…': 'file-directory-create',
  'Remove Files…': 'remove',
  'Project Tree': 'list-tree',
  'Move Project Up': 'arrow-up',
  'Move Project Down': 'arrow-down',
  'Activate Prior Project': 'arrow-left',
  'Activate Next Project': 'arrow-right',
  'Categorize by File Types': 'list-flat',
  'Find File…': 'go-to-file',
  'Add New Virtual Folder…': 'new-folder',
  'Set Programs\' Arguments…': 'play-circle',
  'Notes…': 'note',
  'Build Options…': 'settings-gear',
  'Workspace Dependencies…': 'references',
  'Create Project from Target…': 'export',
  'Reload Project from Disk': 'refresh',
  // Build
  'Build': 'package',
  'Compile Current File': 'beaker',
  'Run': 'play',
  'Build and Run': 'run',
  'Rebuild': 'sync',
  'Clean': 'trash',
  'Dist Clean': 'trash',
  'Build Workspace': 'multiple-windows',
  'Rebuild Workspace': 'sync-ignored',
  'Clean Workspace': 'trashcan',
  'Abort': 'debug-stop',
  'Errors': 'error',
  'Previous Error': 'arrow-left',
  'Next Error': 'arrow-right',
  'Clear All Errors': 'clear-all',
  'Select Target…': 'symbol-class',
  'Export Makefile…': 'export',
  'Export compile_commands.json…': 'code',
  // Debug
  'Start / Continue': 'debug-start',
  'Break Debugger': 'debug-pause',
  'Stop Debugger': 'debug-stop',
  'Run to Cursor': 'debug-hint',
  'Step Over': 'debug-step-over',
  'Step Into': 'debug-step-into',
  'Step Out': 'debug-step-out',
  'Next Instruction': 'debug-step-over',
  'Step Into Instruction': 'debug-step-into',
  'Examine Memory…': 'file-binary',
  'Set Next Statement': 'debug-restart-frame',
  'Toggle Breakpoint': 'debug-breakpoint',
  'Remove All Breakpoints': 'debug-breakpoint-disabled',
  'Add Symbol File…': 'file-symlink-file',
  'Debugging Windows': 'editor-layout',
  'Breakpoints': 'debug-breakpoint',
  'Call Stack': 'debug-stackframe',
  'Variables': 'symbol-variable',
  'Watch': 'eye',
  'Registers': 'symbol-numeric',
  'Disassembly': 'code',
  'Information': 'info',
  'Current Stack Frame': 'debug-stackframe',
  'Loaded Libraries': 'library',
  'Targets and Files': 'file',
  'FPU Status': 'symbol-numeric',
  'Signal Handling': 'bell',
  'Attach to Process…': 'plug',
  'Detach': 'debug-disconnect',
  'Send GDB Command…': 'terminal',
  'Run and Debug View': 'debug-alt',
  // Tools
  'Format with AStyle': 'comment-discussion',
  'Code Statistics…': 'graph',
  'Copy Strings': 'clippy',
  'Profile Target': 'pulse',
  'AutoVersioning': 'versions',
  'AutoVersioning…': 'versions',
  'Bump Version': 'arrow-up',
  'Generate Version Header': 'file-code',
  'Find Symbol in Libraries…': 'library',
  'Detect Compilers…': 'search',
  'Show Compiler Commands…': 'terminal',
  'Configure Tools…': 'settings-gear',
  // Settings
  'Environment…': 'gear',
  'Editor…': 'edit',
  'Compiler…': 'tools',
  'Debugger…': 'debug-alt',
  'Global Variables…': 'symbol-variable',
  'Backtick Cache…': 'history',
  'Build & Log…': 'output',
  'clangd / IntelliSense': 'lightbulb',
  'clangd / IntelliSense…': 'lightbulb',
  'Clean Stale clangd Config…': 'trash',
  'Restart clangd Language Server': 'debug-restart',
  'Refresh clangd Diagnostics': 'refresh',
  'Configure clangd --query-driver…': 'gear',
  'Keybindings…': 'keyboard',
  'Default Config…': 'file-code',
};

/** 分隔线占位 */
const SEP: MenuItemDef = { label: '', separator: true };

/**
 * 菜单结构 —— 对齐 Code::Blocks 菜单栏
 * File/Edit/View/Search 参考 main_menu.xrc；Build 参考 compiler_menu.xrc；
 * Debug 参考 debugger_menu.xrc；Project 参考 projectmanagerui.cpp::CreateMenu。
 * 未移植项与差异见 docs/guide/alignment.md「菜单对齐」。
 */
export const MENU_STRUCTURE: MenuDef[] = [
  {
    label: 'File',
    icon: 'file',
    children: [
      {
        label: 'New',
        children: [
          { label: 'Empty File', command: 'workbench.action.files.newUntitledFile' },
          SEP,
          { label: 'New Project…', command: 'codeblocks.newProject' },
          { label: 'New Build Target…', command: 'codeblocks.newBuildTarget', needsProject: true },
          { label: 'New File…', command: 'codeblocks.newFile', needsProject: true },
          { label: 'From Template…', command: 'codeblocks.newProjectFromTemplate' },
        ],
      },
      { label: 'Open Project…', command: 'codeblocks.openProject' },
      { label: 'Open default workspace', command: 'codeblocks.openDefaultWorkspace' },
      { label: 'Import Project…', command: 'codeblocks.importProject' },
      {
        label: 'Recent Files',
        children: [
          { label: 'Open Recent…', command: 'workbench.action.openRecent' },
          { label: 'Clear Recent Files', command: 'workbench.action.clearRecentFiles' },
        ],
      },
      { label: 'Recent Projects', dynamic: 'recents' },
      { label: 'Workspace Build Order', dynamic: 'workspace', needsProject: true },
      SEP,
      { label: 'Save File', command: 'workbench.action.files.save' },
      { label: 'Save File As…', command: 'workbench.action.files.saveAs' },
      { label: 'Save Project', command: 'codeblocks.saveProject', needsProject: true },
      { label: 'Save Project As…', command: 'codeblocks.saveProjectAs', needsProject: true },
      { label: 'Save Project as Template…', command: 'codeblocks.saveProjectAsTemplate', needsProject: true },
      { label: 'Save All Files', command: 'workbench.action.files.saveAll' },
      SEP,
      { label: 'Close Editor', command: 'workbench.action.closeActiveEditor' },
      { label: 'Close All Files', command: 'workbench.action.closeAllEditors' },
      { label: 'Close Project', command: 'codeblocks.closeProject', needsProject: true },
      SEP,
      { label: 'Save Workspace', command: 'codeblocks.saveWorkspace' },
      { label: 'Save Workspace As…', command: 'codeblocks.saveWorkspaceAs' },
      { label: 'Close Workspace', command: 'codeblocks.closeWorkspace', needsWorkspace: true },
      SEP,
      { label: 'Project Properties…', command: 'codeblocks.projectProperties', needsProject: true },
      SEP,
      { label: 'Quit', command: 'workbench.action.quit' },
    ],
  },
  {
    label: 'Edit',
    icon: 'edit',
    children: [
      { label: 'Undo', command: 'undo' },
      { label: 'Redo', command: 'redo' },
      SEP,
      { label: 'Cut', command: 'editor.action.clipboardCutAction' },
      { label: 'Copy', command: 'editor.action.clipboardCopyAction' },
      { label: 'Paste', command: 'editor.action.clipboardPasteAction' },
      SEP,
      { label: 'Swap Header / Source', command: 'codeblocks.swapHeaderSource' },
      SEP,
      { label: 'Highlight Mode…', command: 'workbench.action.editor.changeLanguageMode' },
      {
        label: 'Bookmarks',
        children: [
          { label: 'Toggle Bookmark', command: 'codeblocks.bookmarks.toggle', shortcut: 'Alt+K' },
          { label: 'Previous Bookmark', command: 'codeblocks.bookmarks.prev', shortcut: 'Alt+H' },
          { label: 'Next Bookmark', command: 'codeblocks.bookmarks.next', shortcut: 'Alt+L' },
          SEP,
          { label: 'Clear All Bookmarks', command: 'codeblocks.bookmarks.clearAll' },
        ],
      },
      {
        label: 'Folding',
        children: [
          { label: 'Fold All', command: 'editor.foldAll' },
          { label: 'Unfold All', command: 'editor.unfoldAll' },
          SEP,
          { label: 'Fold Current Block', command: 'editor.fold' },
          { label: 'Unfold Current Block', command: 'editor.unfold' },
          { label: 'Toggle Current Block', command: 'editor.toggleFold' },
        ],
      },
      { label: 'End of Line…', command: 'workbench.action.editor.changeEOL' },
      { label: 'Encoding…', command: 'workbench.action.editor.changeEncoding' },
      {
        label: 'Case',
        children: [
          { label: 'Uppercase', command: 'editor.action.transformToUppercase' },
          { label: 'Lowercase', command: 'editor.action.transformToLowercase' },
        ],
      },
      {
        label: 'Line',
        children: [
          { label: 'Duplicate', command: 'editor.action.copyLinesDownAction' },
          { label: 'Delete', command: 'editor.action.deleteLines' },
          { label: 'Transpose', command: 'editor.action.transposeLetters' },
          { label: 'Move Up', command: 'editor.action.moveLinesUpAction' },
          { label: 'Move Down', command: 'editor.action.moveLinesDownAction' },
        ],
      },
      SEP,
      { label: 'Select All', command: 'editor.action.selectAll' },
      { label: 'Select Next Occurrence', command: 'editor.action.addSelectionToNextFindMatch' },
      { label: 'Select Skip to Next Occurrence', command: 'editor.action.moveSelectionToNextFindMatch' },
      SEP,
      { label: 'Toggle Comment', command: 'editor.action.commentLine' },
      { label: 'Block Comment', command: 'editor.action.blockComment' },
      { label: 'Uncomment', command: 'editor.action.removeCommentLine' },
      SEP,
      { label: 'Goto Matching Brace', command: 'editor.action.jumpToBracket' },
      SEP,
      { label: 'Parameter Hints', command: 'editor.action.triggerParameterHints' },
      SEP,
      { label: 'Add Todo Item…', command: 'codeblocks.todo.add' },
      { label: 'Insert Header Guard', command: 'codeblocks.insertHeaderGuard' },
      { label: 'Tidy Comments', command: 'codeblocks.tidyComments' },
    ],
  },
  {
    label: 'View',
    icon: 'eye',
    children: [
      { label: 'Project', command: 'codeblocks.projectTree.focus', shortcut: 'Shift+F2' },
      { label: 'Symbols', command: 'codeblocks.symbols.focus' },
      { label: 'Analysis', command: 'codeblocks.analysis.focus' },
      { label: 'Build Log', command: 'codeblocks.buildLog.focus' },
      SEP,
      { label: 'Problems', command: 'workbench.actions.view.problems' },
      { label: 'Terminal', command: 'workbench.action.terminal.toggleTerminal' },
      { label: 'TODO List', command: 'codeblocks.todoList', needsProject: true },
      SEP,
      { label: 'Full Screen', command: 'workbench.action.toggleFullScreen' },
      SEP,
      { label: 'Reset View Layout', command: 'codeblocks.resetViewLayout' },
    ],
  },
  {
    label: 'Search',
    icon: 'search',
    children: [
      { label: 'Find…', command: 'actions.find' },
      { label: 'Find in Files…', command: 'workbench.action.findInFiles' },
      { label: 'Find Next', command: 'editor.action.nextMatchFindAction' },
      { label: 'Find Previous', command: 'editor.action.previousMatchFindAction' },
      { label: 'Find Next Selected', command: 'editor.action.nextSelectionMatchFindAction' },
      { label: 'Find Previous Selected', command: 'editor.action.previousSelectionMatchFindAction' },
      SEP,
      { label: 'Replace…', command: 'editor.action.startFindReplaceAction' },
      { label: 'Replace in Files…', command: 'workbench.action.replaceInFiles', shortcut: 'Ctrl+Shift+R' },
      SEP,
      { label: 'Goto Line…', command: 'workbench.action.gotoLine' },
      { label: 'Goto Next Changed Line', command: 'workbench.action.editor.nextChange' },
      { label: 'Goto Previous Changed Line', command: 'workbench.action.editor.previousChange' },
      { label: 'Goto File…', command: 'workbench.action.quickOpen', shortcut: 'Alt+G' },
      SEP,
      {
        label: 'Project Search',
        children: [
          { label: 'Find Project Files…', command: 'codeblocks.searchProjectFiles', shortcut: 'Ctrl+Alt+P' },
          { label: 'Search in Project Files…', command: 'codeblocks.searchInProjectFiles' },
        ],
      },
      { label: 'Open Include File…', command: 'codeblocks.openIncludeFile' },
    ],
  },
  {
    label: 'Project',
    icon: 'project',
    children: [
      { label: 'Add Files…', command: 'codeblocks.addFile', needsProject: true },
      { label: 'Add Files Recursively…', command: 'codeblocks.addFilesRecursively', needsProject: true },
      { label: 'Remove Files…', command: 'codeblocks.removeFiles', needsProject: true },
      SEP,
      {
        label: 'Project Tree',
        children: [
          { label: 'Move Project Up', command: 'codeblocks.moveProjectUp', shortcut: 'Ctrl+Shift+Up', needsProject: true },
          { label: 'Move Project Down', command: 'codeblocks.moveProjectDown', shortcut: 'Ctrl+Shift+Down', needsProject: true },
          SEP,
          { label: 'Activate Prior Project', command: 'codeblocks.activatePriorProject', shortcut: 'Alt+F5', needsProject: true },
          { label: 'Activate Next Project', command: 'codeblocks.activateNextProject', shortcut: 'Alt+F6', needsProject: true },
          SEP,
          { label: 'Categorize by File Types', command: 'codeblocks.toggleCategorize' },
          { label: 'Find File…', command: 'codeblocks.findFile' },
          SEP,
          { label: 'Add New Virtual Folder…', command: 'codeblocks.newVirtualFolder', needsProject: true },
        ],
      },
      SEP,
      { label: "Set Programs' Arguments…", command: 'codeblocks.setProgramArguments', needsProject: true },
      { label: 'Notes…', command: 'codeblocks.projectNotes', needsProject: true },
      SEP,
      { label: 'Build Options…', command: 'codeblocks.compilerOptions', needsProject: true },
      { label: 'Properties…', command: 'codeblocks.projectProperties', needsProject: true },
      SEP,
      { label: 'Workspace Dependencies…', command: 'codeblocks.workspace.editDependencies', needsProject: true, needsWorkspace: true },
      { label: 'Create Project from Target…', command: 'codeblocks.exportTargetAsProject', needsProject: true },
      { label: 'Reload Project from Disk', command: 'codeblocks.reloadProject', needsProject: true },
    ],
  },
  {
    label: 'Build',
    icon: 'tools',
    children: [
      { label: 'Build', command: 'codeblocks.build', shortcut: 'Ctrl+F9', needsProject: true },
      { label: 'Compile Current File', command: 'codeblocks.compileCurrentFile', shortcut: 'Ctrl+Shift+F9' },
      { label: 'Run', command: 'codeblocks.run', shortcut: 'Ctrl+F10', needsProject: true },
      { label: 'Build and Run', command: 'codeblocks.buildAndRun', shortcut: 'F9', needsProject: true },
      { label: 'Rebuild', command: 'codeblocks.rebuild', shortcut: 'Ctrl+F11', needsProject: true },
      { label: 'Clean', command: 'codeblocks.clean', needsProject: true },
      { label: 'Dist Clean', command: 'codeblocks.distClean', needsProject: true },
      SEP,
      { label: 'Build Workspace', command: 'codeblocks.buildWorkspace', needsProject: true },
      { label: 'Rebuild Workspace', command: 'codeblocks.rebuildWorkspace', needsProject: true },
      { label: 'Clean Workspace', command: 'codeblocks.cleanWorkspace', needsProject: true },
      SEP,
      { label: 'Abort', command: 'codeblocks.build.stop' },
      SEP,
      {
        label: 'Errors',
        children: [
          { label: 'Previous Error', command: 'codeblocks.prevError', shortcut: 'Shift+F4 / Alt+F1' },
          { label: 'Next Error', command: 'codeblocks.nextError', shortcut: 'F4 / Alt+F2' },
          SEP,
          { label: 'Clear All Errors', command: 'codeblocks.clearErrors' },
        ],
      },
      { label: 'Select Target…', command: 'codeblocks.selectTarget', needsProject: true },
      SEP,
      { label: 'Export Makefile…', command: 'codeblocks.exportMakefile', needsProject: true },
      { label: 'Export compile_commands.json…', command: 'codeblocks.generateCompileCommands', needsProject: true },
    ],
  },
  {
    label: 'Debug',
    icon: 'bug',
    children: [
      { label: 'Start / Continue', command: 'codeblocks.debug', shortcut: 'F8', needsProject: true },
      SEP,
      { label: 'Break Debugger', command: 'workbench.action.debug.pause', needsDebugSession: true },
      { label: 'Stop Debugger', command: 'workbench.action.debug.stop', needsDebugSession: true },
      SEP,
      { label: 'Run to Cursor', command: 'editor.debug.action.runToCursor', needsDebugSession: true },
      SEP,
      { label: 'Step Over', command: 'workbench.action.debug.stepOver', needsDebugSession: true },
      { label: 'Step Into', command: 'workbench.action.debug.stepInto', needsDebugSession: true },
      { label: 'Step Out', command: 'workbench.action.debug.stepOut', needsDebugSession: true },
      SEP,
      { label: 'Next Instruction', command: 'codeblocks.debug.nextInstruction', needsDebugSession: true },
      { label: 'Step Into Instruction', command: 'codeblocks.debug.stepIntoInstruction', needsDebugSession: true },
      SEP,
      { label: 'Set Next Statement', command: 'codeblocks.debug.setNextStatement', needsDebugSession: true },
      SEP,
      { label: 'Toggle Breakpoint', command: 'editor.debug.action.toggleBreakpoint' },
      { label: 'Remove All Breakpoints', command: 'workbench.debug.viewlet.action.removeAllBreakpoints' },
      SEP,
      { label: 'Add Symbol File…', command: 'codeblocks.debug.addSymbolFile', needsDebugSession: true },
      { label: 'Examine Memory…', command: 'codeblocks.debug.examineMemory', needsDebugSession: true },
      {
        label: 'Debugging Windows',
        children: [
          { label: 'Breakpoints', command: 'workbench.debug.action.focusBreakpointsView' },
          { label: 'Call Stack', command: 'workbench.debug.action.focusCallStackView' },
          { label: 'Variables', command: 'workbench.debug.action.focusVariablesView' },
          { label: 'Watch', command: 'workbench.debug.action.focusWatchView' },
          { label: 'Registers', command: 'codeblocks.debug.registers.focus' },
          { label: 'Disassembly', command: 'debug.action.openDisassemblyView' },
        ],
      },
      {
        label: 'Information',
        children: [
          { label: 'Current Stack Frame', command: 'codeblocks.debug.infoFrame', needsDebugSession: true },
          { label: 'Loaded Libraries', command: 'codeblocks.debug.infoSharedLibrary', needsDebugSession: true },
          { label: 'Targets and Files', command: 'codeblocks.debug.infoFiles', needsDebugSession: true },
          { label: 'FPU Status', command: 'codeblocks.debug.infoFloat', needsDebugSession: true },
          { label: 'Signal Handling', command: 'codeblocks.debug.infoSignals', needsDebugSession: true },
        ],
      },
      SEP,
      { label: 'Attach to Process…', command: 'codeblocks.debug.attachToProcess' },
      { label: 'Detach', command: 'codeblocks.debug.detach', needsDebugSession: true },
      { label: 'Send GDB Command…', command: 'codeblocks.debug.sendGdbCommand', needsDebugSession: true },
      SEP,
      { label: 'Run and Debug View', command: 'workbench.view.debug' },
    ],
  },
  {
    label: 'Tools',
    icon: 'wrench',
    children: [
      // 用户自定义工具（codeblocks.tools）由 statusBarMenu.ts 插到 Configure Tools… 之前（对齐 CB ToolsManager）
      { label: 'Format with AStyle', command: 'codeblocks.format' },
      { label: 'Code Statistics…', command: 'codeblocks.codeStats', needsProject: true },
      { label: 'Copy Strings', command: 'codeblocks.copyStrings' },
      { label: 'Profile Target', command: 'codeblocks.profileTarget', needsProject: true },
      {
        label: 'AutoVersioning',
        icon: 'versions',
        needsProject: true,
        children: [
          { label: 'AutoVersioning…', command: 'codeblocks.autoVersioning', needsProject: true },
          { label: 'Bump Version', command: 'codeblocks.bumpVersion', needsProject: true },
          { label: 'Generate Version Header', command: 'codeblocks.generateVersionHeader', needsProject: true },
        ],
      },
      { label: 'Find Symbol in Libraries…', command: 'codeblocks.findSymbolInLibraries', needsProject: true },
      SEP,
      { label: 'Detect Compilers…', command: 'codeblocks.detectCompilers' },
      { label: 'Show Compiler Commands…', command: 'codeblocks.showCompilerCommands' },
      SEP,
      { label: 'Configure Tools…', command: 'codeblocks.configureTools' },
    ],
  },
  {
    label: 'Settings',
    icon: 'gear',
    children: [
      { label: 'Environment…', command: 'workbench.action.openSettings', args: ['@ext:robinmaomao.originium-ide'] },
      { label: 'Editor…', command: 'workbench.action.openSettings', args: ['@ext:robinmaomao.originium-ide codeblocks.editor'] },
      { label: 'Compiler…', command: 'workbench.action.openSettings', args: ['@ext:robinmaomao.originium-ide compiler'] },
      { label: 'Debugger…', command: 'workbench.action.openSettings', args: ['@ext:robinmaomao.originium-ide debug'] },
      { label: 'Global Variables…', command: 'codeblocks.showGlobalVariables' },
      { label: 'Backtick Cache…', command: 'codeblocks.backtickCache' },
      SEP,
      { label: 'Build & Log…', command: 'workbench.action.openSettings', args: ['@ext:robinmaomao.originium-ide build'] },
      {
        label: 'clangd / IntelliSense',
        children: [
          { label: 'clangd / IntelliSense…', command: 'workbench.action.openSettings', args: ['@ext:robinmaomao.originium-ide clangd'] },
          { label: 'Clean Stale clangd Config…', command: 'codeblocks.cleanClangdConfig' },
          { label: 'Restart clangd Language Server', command: 'codeblocks.restartClangd' },
          { label: 'Refresh clangd Diagnostics', command: 'codeblocks.refreshClangdDiagnostics' },
          { label: 'Configure clangd --query-driver…', command: 'codeblocks.clangd.applyQueryDriver' },
        ],
      },
      { label: 'Keybindings…', command: 'codeblocks.keybindings.panel' },
      { label: 'Default Config…', command: 'codeblocks.openDefaultConfig' },
    ],
  },
];

/** 悬停就地菜单分组（label 引用 MENU_STRUCTURE，单一数据源） */
export const HOVER_GROUPS: string[][] = [
  ['New Project…', 'Open Project…'],
  ['Build', 'Rebuild', 'Clean', 'Run', 'Start / Continue'],
  ['Build Workspace', 'Rebuild Workspace', 'Clean Workspace'],
  ['Properties…', 'Build Options…', 'Code Statistics…'],
];

/** 深度优先遍历全部菜单项（含子菜单，不含分隔线） */
export function walkMenuItems(): MenuItemDef[] {
  const out: MenuItemDef[] = [];
  const visit = (items: MenuItemDef[]): void => {
    for (const it of items) {
      if (it.separator) continue;
      out.push(it);
      if (it.children) visit(it.children);
    }
  };
  for (const m of MENU_STRUCTURE) visit(m.children);
  return out;
}

/** 按 label 查找菜单项（含子菜单；label 全局唯一由回归测试保证） */
export function findMenuItem(label: string): MenuItemDef | undefined {
  return walkMenuItems().find((it) => it.label === label);
}
