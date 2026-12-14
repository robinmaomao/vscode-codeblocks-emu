/**
 * .cbp 序列化器 —— 对应 projectloader.cpp 的 ExportTargetAsProject（写入 .cbp）。
 *
 * 将 Project 模型写回 .cbp XML，严格对齐 Code::Blocks 的元素顺序、属性、缩进与
 * 空节点省略规则。未映射到模型的原生元素（如 <Option check_files> 等）从
 * 原始 XML 节点（rawProject）透传，保证「往返」不丢失。
 */
import { Project, BuildTarget, TargetType, ProjectFile, OptionsRelationType, LinkerExecutableOption, EnvVariable, PLATFORM_ALL, MakeCommandsMap } from './types';
import { escapeXmlText, formatXmlAttr, xmlDeclaration } from './xml';
import { defaultCompile, defaultLink, shouldWriteCompilerVar } from './fileTypes';
import type { TextEncoding } from '../tools/encoding';

function unix(p: string): string {
  return p.replace(/\\/g, '/');
}

function formatAttrs(attrs: Array<[string, string]>): string {
  return attrs.map(([key, value]) => ` ${formatXmlAttr(key, value)}`).join('');
}

/** 判断 fast-xml-parser 节点是否为空元素（无属性、无有效子节点/文本） */
function isEmptyRawNode(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  if (typeof value !== 'object') return String(value).trim() === '';
  const obj = value as Record<string, unknown>;
  let hasAttr = false;
  let hasChild = false;
  for (const [key, v] of Object.entries(obj)) {
    if (key.startsWith('@_')) { hasAttr = true; continue; }
    if (key === '#text') { if (String(v).trim()) hasChild = true; continue; }
    if (key === '__cdata') { if (String(v).length) hasChild = true; continue; }
    if (key === '#comment') { if (String(v).trim()) hasChild = true; continue; }
    // 任何子元素（哪怕自身是空元素）都算有子节点（CB TiXmlElement::NoChildren 语义）
    hasChild = true;
  }
  return !hasAttr && !hasChild;
}

/**
 * 递归写出 fast-xml-parser 原始节点（插件自定义数据）。
 *
 * 输出格式对齐 TiXmlPrinter：tab 缩进、` />` 自闭合、CDATA 独立成行；
 * 未知节点因此不会再出现 XMLBuilder 的“二次缩进”损坏。
 */
function rawNodeLines(name: string, value: unknown, depth: number): string[] {
  const indent = '\t'.repeat(depth);
  if (Array.isArray(value)) return value.flatMap((item) => rawNodeLines(name, item, depth));
  if (value === undefined || value === null || value === '') return [`${indent}<${name} />`];
  if (typeof value !== 'object') {
    return [`${indent}<${name}>${escapeXmlText(String(value))}</${name}>`];
  }

  const obj = value as Record<string, unknown>;
  const attrs: Array<[string, string]> = [];
  const children: Array<[string, unknown]> = [];
  const textParts: string[] = [];
  let cdata: string | undefined;

  for (const [key, v] of Object.entries(obj)) {
    if (key.startsWith('@_')) { attrs.push([key.slice(2), String(v)]); continue; }
    if (key === '#text') {
      for (const part of Array.isArray(v) ? v : [v]) textParts.push(String(part));
      continue;
    }
    if (key === '__cdata') { cdata = String(v); continue; }
    if (key === '#comment') {
      for (const part of Array.isArray(v) ? v : [v]) children.push(['#comment', part]);
      continue;
    }
    children.push([key, v]);
  }

  const text = textParts.filter((part) => part.trim() !== '');
  const hasChildren = children.length > 0;

  if (!hasChildren && cdata === undefined && text.length === 0) {
    return [`${indent}<${name}${formatAttrs(attrs)} />`];
  }
  if (!hasChildren && cdata === undefined && text.length === 1 && !text[0].includes('\n')) {
    return [`${indent}<${name}${formatAttrs(attrs)}>${escapeXmlText(text[0])}</${name}>`];
  }

  const lines = [`${indent}<${name}${formatAttrs(attrs)}>`];
  for (const part of text) {
    for (const line of part.split(/\r?\n/)) {
      if (line.trim()) lines.push(`${indent}\t${escapeXmlText(line)}`);
    }
  }
  if (cdata !== undefined) lines.push(`${indent}\t<![CDATA[${cdata}]]>`);
  for (const [key, v] of children) {
    if (key === '#comment') lines.push(`${indent}\t<!--${String(v)}-->`);
    else lines.push(...rawNodeLines(key, v, depth + 1));
  }
  lines.push(`${indent}</${name}>`);
  return lines;
}

/** 写出原始节点中模型未映射的子元素（插件自定义数据），保持 XML 结构 */
function writeUnknownChildren(L: string[], indent: string, rawNode: unknown, known: Set<string>): void {
  const raw = Array.isArray(rawNode) ? rawNode[0] : rawNode;
  if (!raw || typeof raw !== 'object') return;
  const depth = indent.split('\t').length - 1;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key.startsWith('@_') || key === '#text' || key === '__cdata' || known.has(key)) continue;
    if (key === '#comment') {
      for (const part of Array.isArray(value) ? value : [value]) L.push(`${indent}<!--${String(part)}-->`);
      continue;
    }
    L.push(...rawNodeLines(key, value, Math.max(0, depth)));
  }
}

/** 目标原始节点（按标题匹配；用于透传插件自定义子元素） */
function rawTargetNode(rawProject: unknown, title: string): unknown {
  const targets = asArray<any>((rawProject as any)?.Build?.Target);
  return targets.find((t) => t?.['@_title'] === title);
}

type RawOptionAttrs = Array<[string, string]>;

/** 收集一个原始 <Option> 中模型未映射的属性（保留多属性 Option 的完整性） */
function unknownOptionAttrs(node: unknown, handled: Set<string>): RawOptionAttrs {
  const out: RawOptionAttrs = [];
  for (const [key, value] of Object.entries(attrs(node))) {
    if (!handled.has(key)) out.push([key, value]);
  }
  return out;
}

/** 透传 Unit 级 <Option> 中模型未映射的属性（如插件自定义键） */
function passthroughUnitOptions(rawUnit: unknown): RawOptionAttrs[] {
  const handled = new Set(['compilerVar', 'compile', 'link', 'weight', 'virtualFolder', 'compiler', 'use', 'buildCommand', 'target']);
  const out: RawOptionAttrs[] = [];
  for (const o of asArray<any>((rawUnit as any)?.Option)) {
    const group = unknownOptionAttrs(o, handled);
    if (group.length) out.push(group);
  }
  return out;
}

/**
 * 平台位掩码 → CB 字符串（globals.cpp GetStringFromPlatforms）：
 * 低三位全置 → "All"；否则按 Windows;Unix;Mac; 顺序拼接（带尾分号，CB 同）。
 */
export function formatPlatforms(platforms: number): string {
  const all = 0x04 | 0x02 | 0x01;
  if ((platforms & all) === all) return 'All';
  let s = '';
  if (platforms & 0x04) s += 'Windows;';
  if (platforms & 0x02) s += 'Unix;';
  if (platforms & 0x01) s += 'Mac;';
  return s;
}

/** 从 fast-xml-parser 节点提取属性列表（去掉 @_ 前缀；注释/文本节点返回空） */
function attrs(node: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (!node || typeof node !== 'object') return out;
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('@_')) out[k.slice(2)] = String(v);
  }
  return out;
}

/** 把节点列表归一化为数组 */
function asArray<T>(v: T | T[] | undefined): T[] {
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

/** 透传项目级 <Option> 中模型未映射的属性（check_files 等；platforms/makefile/pch_mode/execution_dir/extended_obj_names 已显式写出） */
function passthroughProjectOptions(rawProject: unknown): RawOptionAttrs[] {
  const raw = rawProject as any;
  const handled = new Set([
    'title', 'compiler', 'virtualFolders', 'notes', 'show_notes',
    'platforms', 'pch_mode', 'makefile', 'makefile_is_custom', 'execution_dir', 'extended_obj_names',
    'check_files', 'default_target',
  ]);
  const out: RawOptionAttrs[] = [];
  for (const o of asArray<any>(raw?.Option)) {
    const group = unknownOptionAttrs(o, handled);
    if (group.length) out.push(group);
  }
  return out;
}

/** 透传目标级 <Option> 中模型未映射的属性（includeInTargetAll 等遗留属性；高字段已显式写出） */
function passthroughTargetOptions(rawProject: unknown, title: string): RawOptionAttrs[] {
  const raw = rawProject as any;
  const handled = new Set([
    'title', 'type', 'compiler', 'parameters', 'output', 'object_output', 'use_console_runner',
    'createDefFile', 'createStaticLib', 'prefix_auto', 'extension_auto', 'imp_lib', 'def_file',
    'external_deps', 'additional_output',
    'platforms', 'working_dir', 'deps_output', 'host_application', 'run_host_application_in_terminal',
    'projectCompilerOptionsRelation', 'projectLinkerOptionsRelation',
    'projectIncludeDirsRelation', 'projectResourceIncludeDirsRelation', 'projectLibDirsRelation',
  ]);
  const targets = asArray<any>(raw?.Build?.Target);
  const orig = targets.find((t) => t?.['@_title'] === title);
  if (!orig) return [];
  const out: RawOptionAttrs[] = [];
  for (const o of asArray<any>(orig.Option)) {
    const group = unknownOptionAttrs(o, handled);
    if (group.length) out.push(group);
  }
  return out;
}

/** 写 <Compiler> 块（空则省略，对齐 CodeBlocks 的 NoChildren → RemoveChild） */
function writeCompiler(L: string[], indent: string, options: string[], dirs: string[]): void {
  const opts = options.filter((o) => o !== '');
  const directories = dirs.filter((d) => d !== '');
  if (!opts.length && !directories.length) return;
  L.push(`${indent}<Compiler>`);
  for (const o of opts) L.push(`${indent}\t<Add ${formatXmlAttr('option', o)} />`);
  for (const d of directories) L.push(`${indent}\t<Add ${formatXmlAttr('directory', unix(d))} />`);
  L.push(`${indent}</Compiler>`);
}

function writeResourceCompiler(L: string[], indent: string, options: string[], dirs: string[]): void {
  const opts = options.filter((o) => o !== '');
  const directories = dirs.filter((d) => d !== '');
  if (!opts.length && !directories.length) return;
  L.push(`${indent}<ResourceCompiler>`);
  for (const o of opts) L.push(`${indent}\t<Add ${formatXmlAttr('option', o)} />`);
  for (const d of directories) L.push(`${indent}\t<Add ${formatXmlAttr('directory', unix(d))} />`);
  L.push(`${indent}</ResourceCompiler>`);
}

function writeLinker(L: string[], indent: string, options: string[], libs: string[], dirs: string[], linkerExe?: LinkerExecutableOption): void {
  const hasLinkerExe = linkerExe !== undefined && linkerExe !== LinkerExecutableOption.AutoDetect;
  const opts = options.filter((o) => o !== '');
  const libraries = libs.filter((lib) => lib !== '');
  const directories = dirs.filter((d) => d !== '');
  if (!opts.length && !libraries.length && !directories.length && !hasLinkerExe) return;
  L.push(`${indent}<Linker>`);
  for (const o of opts) L.push(`${indent}\t<Add ${formatXmlAttr('option', o)} />`);
  for (const lib of libraries) L.push(`${indent}\t<Add ${formatXmlAttr('library', unix(lib))} />`);
  for (const d of directories) L.push(`${indent}\t<Add ${formatXmlAttr('directory', unix(d))} />`);
  // <LinkerExe value="CCompiler|CppCompiler|Linker">（SaveLinkerExecutable，非 AutoDetect 才写）
  if (hasLinkerExe) {
    const v = linkerExe === LinkerExecutableOption.CCompiler ? 'CCompiler'
      : linkerExe === LinkerExecutableOption.CppCompiler ? 'CppCompiler' : 'Linker';
    L.push(`${indent}\t<LinkerExe ${formatXmlAttr('value', v)} />`);
  }
  L.push(`${indent}</Linker>`);
}

function writeExtraCommands(L: string[], indent: string, before: string[], after: string[], alwaysRun?: boolean): void {
  const befores = before.filter((b) => b !== '');
  const afters = after.filter((a) => a !== '');
  if (!befores.length && !afters.length) return;
  L.push(`${indent}<ExtraCommands>`);
  for (const b of befores) L.push(`${indent}\t<Add ${formatXmlAttr('before', b)} />`);
  for (const a of afters) L.push(`${indent}\t<Add ${formatXmlAttr('after', a)} />`);
  // <Mode after="always">（AlwaysRunPostBuildSteps）
  if (alwaysRun) L.push(`${indent}\t<Mode ${formatXmlAttr('after', 'always')} />`);
  L.push(`${indent}</ExtraCommands>`);
}

/** 写 <Environment><Variable name value>（SaveEnvironment，按 name 排序） */
function writeEnvironment(L: string[], indent: string, vars: EnvVariable[]): void {
  const sorted = (vars ?? [])
    .filter((v) => v.name !== '')
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (!sorted.length) return;
  L.push(`${indent}<Environment>`);
  for (const v of sorted) {
    L.push(`${indent}\t<Variable ${formatXmlAttr('name', v.name)} ${formatXmlAttr('value', v.value)} />`);
  }
  L.push(`${indent}</Environment>`);
}

/** MakeCommands 子元素顺序（对齐 DoMakeCommands：Build/CompileFile/Clean/DistClean/AskRebuildNeeded/SilentBuild） */
const MAKE_COMMAND_ELEMENTS: Array<[keyof MakeCommandsMap, string]> = [
  ['build', 'Build'],
  ['compileFile', 'CompileFile'],
  ['clean', 'Clean'],
  ['distClean', 'DistClean'],
  ['askRebuildNeeded', 'AskRebuildNeeded'],
  ['silentBuild', 'SilentBuild'],
];

/**
 * 写 <MakeCommands>（makefile 项目的 make 命令）。
 *
 * 模型值优先；模型未提供的命令回退原始 XML，未知属性/子节点继续透传。
 */
function writeMakeCommands(
  L: string[],
  commands: MakeCommandsMap | undefined,
  rawNode: unknown,
  indent: string,
): void {
  const raw = Array.isArray(rawNode) ? rawNode[0] : rawNode;
  const rawAttrs = attrs(raw);
  const known = new Set(MAKE_COMMAND_ELEMENTS.map(([, element]) => element));
  const depth = indent.split('\t').length - 1;
  const parts: string[] = [];
  for (const [phase, element] of MAKE_COMMAND_ELEMENTS) {
    const provided = !!commands && Object.prototype.hasOwnProperty.call(commands, phase);
    const modelValue = provided ? String(commands![phase] ?? '').trim() : undefined;
    const el = (raw as any)?.[element];
    const one = Array.isArray(el) ? el[0] : el;
    // 旧格式 <MakeCommands><Build><Option .../></Build></MakeCommands>：无 command 属性但有子节点 → 原样透传
    const hasChildren = !!one && typeof one === 'object' && Object.keys(one).some((k) => !k.startsWith('@_') && k !== '#text');
    if (hasChildren && !modelValue) {
      parts.push(...rawNodeLines(element, one, depth + 1));
      continue;
    }
    // 模型未提供 → 回退原始 XML；模型显式为空 → 视为已清空（不写空 command）
    const value = provided ? modelValue : (one?.['@_command'] ? String(one['@_command']) : undefined);
    if (value) parts.push(`${indent}\t<${element} ${formatXmlAttr('command', value)} />`);
  }
  // 未知子节点原样保留
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (key.startsWith('@_') || key === '#text' || key === '__cdata' || key === '#comment' || known.has(key)) continue;
    parts.push(...rawNodeLines(key, value, depth + 1));
  }
  const attrText = Object.entries(rawAttrs)
    .map(([key, value]) => ` ${formatXmlAttr(key, value)}`)
    .join('');
  if (!parts.length && !attrText) return;
  L.push(`${indent}<MakeCommands${attrText}>`);
  L.push(...parts);
  L.push(`${indent}</MakeCommands>`);
}

/** 从原始项目节点提取目标级 <MakeCommands>（按目标标题匹配） */
function targetMakeCommands(rawProject: unknown, title: string): unknown {
  const raw = rawProject as any;
  const targets = asArray<any>(raw?.Build?.Target);
  const orig = targets.find((t) => t?.['@_title'] === title);
  return orig?.MakeCommands;
}

/** 写目标的关系属性（默认 3 省略） */
function writeRelations(L: string[], indent: string, t: BuildTarget): void {
  const rels: [OptionsRelationType, string][] = [
    [OptionsRelationType.CompilerOptions, 'projectCompilerOptionsRelation'],
    [OptionsRelationType.LinkerOptions, 'projectLinkerOptionsRelation'],
    [OptionsRelationType.IncludeDirs, 'projectIncludeDirsRelation'],
    [OptionsRelationType.ResDirs, 'projectResourceIncludeDirsRelation'],
    [OptionsRelationType.LibDirs, 'projectLibDirsRelation'],
  ];
  for (const [type, key] of rels) {
    const v = t.optionRelations[type];
    if (v !== 3) L.push(`${indent}<Option ${formatXmlAttr(key, String(v))} />`);
  }
}

function writeTarget(L: string[], t: BuildTarget, rawProject: unknown): void {
  const indent = '\t\t\t\t';
  L.push(`\t\t\t<Target ${formatXmlAttr('title', t.title)}>`);

  // 1) platforms（CB 在 output 之前写）
  if (t.platforms !== PLATFORM_ALL) {
    L.push(`${indent}<Option ${formatXmlAttr('platforms', formatPlatforms(t.platforms))} />`);
  }

  // 2) 非 CommandsOnly 目标才写输出/对象目录（cbProject::GetOutputFilename 对 CommandsOnly 返回空）
  if (t.targetType !== TargetType.CommandsOnly) {
    const outputAttrs: Array<[string, string]> = [['output', unix(t.outputFilename)]];
    if (t.targetType === TargetType.DynamicLib && t.impLib) {
      outputAttrs.push(['imp_lib', unix(t.impLib)]);
    }
    if (t.targetType === TargetType.DynamicLib && t.defFile) {
      outputAttrs.push(['def_file', unix(t.defFile)]);
    }
    outputAttrs.push(['prefix_auto', t.prefixAuto ? '1' : '0']);
    outputAttrs.push(['extension_auto', t.extensionAuto ? '1' : '0']);
    L.push(`${indent}<Option${formatAttrs(outputAttrs)} />`);

    if (t.workingDir && t.workingDir !== '.') {
      L.push(`${indent}<Option ${formatXmlAttr('working_dir', unix(t.workingDir))} />`);
    }
    if (t.objectOutput && t.objectOutput !== '.objs') {
      L.push(`${indent}<Option ${formatXmlAttr('object_output', unix(t.objectOutput))} />`);
    }
    if (t.depsOutput && t.depsOutput !== '.deps') {
      L.push(`${indent}<Option ${formatXmlAttr('deps_output', unix(t.depsOutput))} />`);
    }
  }

  // 3) 外部依赖 / 附加输出（CB 在 type 之前写）
  const externalDeps = (t.externalDeps ?? []).filter((d) => d !== '');
  if (externalDeps.length) {
    L.push(`${indent}<Option ${formatXmlAttr('external_deps', externalDeps.map((d) => unix(d)).join(';'))} />`);
  }
  const additionalOutput = (t.additionalOutput ?? []).filter((d) => d !== '');
  if (additionalOutput.length) {
    L.push(`${indent}<Option ${formatXmlAttr('additional_output', additionalOutput.map((d) => unix(d)).join(';'))} />`);
  }

  // 4) 目标类型 / 编译器 / 执行参数
  L.push(`${indent}<Option ${formatXmlAttr('type', String(t.targetType))} />`);
  L.push(`${indent}<Option ${formatXmlAttr('compiler', t.compilerId)} />`);
  if (t.targetType === TargetType.ConsoleOnly && !t.useConsoleRunner) {
    L.push(`${indent}<Option ${formatXmlAttr('use_console_runner', '0')} />`);
  }
  if (t.executionParameters) {
    L.push(`${indent}<Option ${formatXmlAttr('parameters', t.executionParameters)} />`);
  }
  if (t.hostApplication) {
    L.push(`${indent}<Option ${formatXmlAttr('host_application', unix(t.hostApplication))} />`);
    L.push(`${indent}<Option ${formatXmlAttr('run_host_application_in_terminal', t.runHostApplicationInTerminal ? '1' : '0')} />`);
  }

  if ((t.targetType === TargetType.StaticLib || t.targetType === TargetType.DynamicLib) && t.createDefFile) {
    L.push(`${indent}<Option ${formatXmlAttr('createDefFile', '1')} />`);
  }
  if (t.targetType === TargetType.DynamicLib && t.createStaticLib) {
    L.push(`${indent}<Option ${formatXmlAttr('createStaticLib', '1')} />`);
  }
  writeRelations(L, indent, t);
  // 目标级未映射 Option 固定追加在已知 Option 之后（保持相对顺序）
  for (const group of passthroughTargetOptions(rawProject, t.title)) {
    L.push(`${indent}<Option${formatAttrs(group)} />`);
  }

  // 5) 构建脚本 / 编译选项 / 链接选项 / 命令 / 环境 / make 命令
  for (const s of t.buildScripts ?? []) {
    L.push(`${indent}<Script ${formatXmlAttr('file', unix(s))} />`);
  }
  writeCompiler(L, indent, t.compilerOptions, t.includeDirs);
  writeResourceCompiler(L, indent, t.resourceCompilerOptions, t.resourceIncludeDirs);
  writeLinker(L, indent, t.linkerOptions, t.linkLibs, t.libDirs, t.linkerExecutable);
  writeExtraCommands(L, indent, t.commandsBeforeBuild, t.commandsAfterBuild, t.alwaysRunPostBuildSteps);
  writeEnvironment(L, indent, t.envVars);
  writeMakeCommands(L, t.makeCommands, targetMakeCommands(rawProject, t.title), indent);

  // 插件自定义目标子元素（模型未映射）原样透传
  writeUnknownChildren(L, indent, rawTargetNode(rawProject, t.title), new Set([
    'Option', 'Compiler', 'ResourceCompiler', 'Linker', 'ExtraCommands', 'MakeCommands', 'Environment', 'Script',
  ]));
  L.push('\t\t\t</Target>');
}

/** `<Option>` 属性名对应的 SaveUnit 顺序（未知属性排最后） */
function unitOptionRank(keys: string[]): number {
  const has = (name: string): boolean => keys.includes(name);
  if (has('compilerVar')) return 0;
  if (has('compile')) return 1;
  if (has('link')) return 2;
  if (has('weight')) return 3;
  if (has('virtualFolder')) return 4;
  if (has('glob')) return 5;
  if (has('compiler') && has('buildCommand')) return 6;
  if (has('target')) return 7;
  return 8;
}

function writeUnit(L: string[], f: ProjectFile, totalTargets: number, rawUnit?: unknown): void {
  const baseAttrs: Array<[string, string]> = [];
  // compilerVar：对齐 SaveUnit 的按扩展名默认值条件（.c→CC、Win .rc→WINDRES、其它→CPP）
  if (shouldWriteCompilerVar(f.relativeFilename, f.compilerVar)) {
    baseAttrs.push(['compilerVar', f.compilerVar]);
  }
  // compile/link：对齐 SaveUnit 的「不等于该文件类型默认值才写」
  if (f.compile !== defaultCompile(f.relativeFilename)) {
    baseAttrs.push(['compile', f.compile ? '1' : '0']);
  }
  if (f.link !== defaultLink(f.relativeFilename)) {
    baseAttrs.push(['link', f.link ? '1' : '0']);
  }
  if (f.weight !== 50) baseAttrs.push(['weight', String(f.weight)]);
  if (f.virtualFolder) baseAttrs.push(['virtualFolder', unix(f.virtualFolder)]);

  const customOptions: string[] = [];
  for (const [compiler, c] of Object.entries(f.customBuildCommands)) {
    if (!c || !c.command) continue;
    customOptions.push(
      `${formatXmlAttr('compiler', compiler)} ${formatXmlAttr('use', c.use ? '1' : '0')} ${formatXmlAttr('buildCommand', c.command.replace(/\n/g, '\\n'))}`,
    );
  }

  const targetAttrs: Array<[string, string]> = [];
  // CB SaveUnit：显式目标只在「数量 != 项目目标数」时逐个写；0 个目标时总是写伪目标
  if (f.buildTargets.length === 0) {
    targetAttrs.push(['target', '<{~None~}>']);
  } else if (f.buildTargets.length !== totalTargets) {
    for (const bt of f.buildTargets) targetAttrs.push(['target', bt]);
  }
  // 插件自定义 Option 属性（模型未映射）原样透传（一个原始 Option 仍写成一个 Option）
  const passthroughOptions: RawOptionAttrs[] = passthroughUnitOptions(rawUnit);

  const hasUnknownChildren = !!rawUnit && typeof rawUnit === 'object'
    && Object.keys(rawUnit as Record<string, unknown>).some((k) =>
      !k.startsWith('@_') && k !== '#text' && k !== '__cdata' && k !== '#comment' && k !== 'Option');

  const optionItems: Array<{ rank: number; order: number; text: string }> = [];
  let order = 0;
  for (const [key, value] of baseAttrs) {
    optionItems.push({ rank: unitOptionRank([key]), order: order++, text: formatXmlAttr(key, value) });
  }
  for (const option of customOptions) {
    optionItems.push({ rank: 6, order: order++, text: option });
  }
  for (const [key, value] of targetAttrs) {
    optionItems.push({ rank: 7, order: order++, text: formatXmlAttr(key, value) });
  }
  for (const group of passthroughOptions) {
    optionItems.push({
      rank: unitOptionRank(group.map(([key]) => key)),
      order: order++,
      text: formatAttrs(group).trim(),
    });
  }
  optionItems.sort((a, b) => (a.rank === b.rank ? a.order - b.order : a.rank - b.rank));

  if (!optionItems.length && !hasUnknownChildren) {
    L.push(`\t\t<Unit ${formatXmlAttr('filename', f.relativeFilename)} />`);
  } else {
    L.push(`\t\t<Unit ${formatXmlAttr('filename', f.relativeFilename)}>`);
    for (const item of optionItems) L.push(`\t\t\t<Option ${item.text} />`);
    writeUnknownChildren(L, '\t\t\t', rawUnit, new Set(['Option']));
    L.push('\t\t</Unit>');
  }
}

function writeExtensions(L: string[], extensions: unknown): void {
  const raw = Array.isArray(extensions) ? extensions[0] : extensions;
  if (!raw || typeof raw !== 'object') {
    L.push('\t\t<Extensions />');
    return;
  }

  const entries: Array<{ key: string; value: unknown; index: number }> = [];
  const comments: string[] = [];
  let index = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key.startsWith('@_') || key === '#text' || key === '__cdata') continue;
    if (key === '#comment') {
      for (const part of Array.isArray(value) ? value : [value]) comments.push(String(part));
      continue;
    }
    for (const item of Array.isArray(value) ? value : [value]) {
      entries.push({ key, value: item, index: index++ });
    }
  }

  // CB ProjectLoader::ExportTargetAsProject：按标签名 + 原索引排序，跳过空元素
  entries.sort((a, b) => (a.key === b.key ? a.index - b.index : a.key < b.key ? -1 : 1));
  const kept = entries.filter((entry) => !isEmptyRawNode(entry.value));
  if (!kept.length && !comments.length) {
    L.push('\t\t<Extensions />');
    return;
  }

  L.push('\t\t<Extensions>');
  for (const entry of kept) L.push(...rawNodeLines(entry.key, entry.value, 3));
  // CB 会丢弃注释；这里保留（放在直接子元素之后，内容不丢）
  for (const comment of comments) L.push(`\t\t\t<!--${comment}-->`);
  L.push('\t\t</Extensions>');
}

/** 工程根路径比较（去尾斜杠；Windows 大小写不敏感） */
function sameProjectPath(a: string, b: string): boolean {
  const norm = (p: string): string => unix(p).replace(/\/+$/, '');
  const na = norm(a);
  const nb = norm(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

export interface ProjectSerializeOptions {
  /** XML 声明中的编码；必须与最终写盘编码一致（默认 UTF-8） */
  encoding?: TextEncoding;
}

/** 将 Project 模型序列化为 .cbp XML 文本 */
export function serializeProject(project: Project, options: ProjectSerializeOptions = {}): string {
  const L: string[] = [];
  L.push(xmlDeclaration(options.encoding));
  L.push('<CodeBlocks_project_file>');
  L.push('\t<FileVersion major="1" minor="6" />');
  L.push('\t<Project>');

  // ---- 项目级 Option：严格按 ProjectLoader::ExportTargetAsProject 的顺序 ----
  L.push(`\t\t<Option ${formatXmlAttr('title', project.title)} />`);
  if (project.platforms !== PLATFORM_ALL) {
    L.push(`\t\t<Option ${formatXmlAttr('platforms', formatPlatforms(project.platforms))} />`);
  }
  if (project.makefile && project.makefile !== 'Makefile') {
    L.push(`\t\t<Option ${formatXmlAttr('makefile', unix(project.makefile))} />`);
  }
  if (project.makefileIsCustom) {
    L.push(`\t\t<Option ${formatXmlAttr('makefile_is_custom', '1')} />`);
  }
  // CB 只在 execution_dir != 工程根时写
  if (project.executionDir && !sameProjectPath(project.executionDir, project.basePath)) {
    L.push(`\t\t<Option ${formatXmlAttr('execution_dir', unix(project.executionDir))} />`);
  }
  if (project.pchMode !== 1) {
    L.push(`\t\t<Option ${formatXmlAttr('pch_mode', String(project.pchMode))} />`);
  }
  // 默认执行目标（CB projectloader.cpp:1506：非空且不等于第一个目标才写）
  if (project.defaultExecuteTarget && project.defaultExecuteTarget !== (project.buildTargets[0]?.title ?? '')) {
    L.push(`\t\t<Option ${formatXmlAttr('default_target', project.defaultExecuteTarget)} />`);
  }
  L.push(`\t\t<Option ${formatXmlAttr('compiler', project.compilerId)} />`);
  if (project.virtualFolders.length) {
    L.push(`\t\t<Option ${formatXmlAttr('virtualFolders', project.virtualFolders.map((v) => unix(v)).join(';'))} />`);
  }
  if (project.extendedObjNames) {
    L.push(`\t\t<Option ${formatXmlAttr('extended_obj_names', '1')} />`);
  }
  // show_notes 在 check_files 之前（CB 顺序）
  if (project.showNotesOnLoad || project.notes) {
    const show = project.showNotesOnLoad ? '1' : '0';
    if (project.notes) {
      L.push(`\t\t<Option ${formatXmlAttr('show_notes', show)}>`);
      L.push('\t\t\t<notes>');
      L.push(`\t\t\t\t<![CDATA[${project.notes}]]>`);
      L.push('\t\t\t</notes>');
      L.push('\t\t</Option>');
    } else {
      L.push(`\t\t<Option ${formatXmlAttr('show_notes', show)} />`);
    }
  }
  if (!project.checkForExternallyModifiedFiles) {
    L.push(`\t\t<Option ${formatXmlAttr('check_files', '0')} />`);
  }
  // 未映射的项目 Option 追加在已知项之后（CB 会丢弃，这里以数据安全优先）
  for (const group of passthroughProjectOptions(project.rawProject)) {
    L.push(`\t\t<Option${formatAttrs(group)} />`);
  }

  // 项目级 MakeCommands 位于 <Build> 之前
  writeMakeCommands(L, project.makeCommands, (project.rawProject as any)?.MakeCommands, '\t\t');

  L.push('\t\t<Build>');
  // CB：先写项目级构建脚本，再写 Target，最后写项目级 Environment
  for (const s of project.buildScripts ?? []) {
    L.push(`\t\t\t<Script ${formatXmlAttr('file', unix(s))} />`);
  }
  for (const t of project.buildTargets) {
    writeTarget(L, t, project.rawProject);
  }
  writeEnvironment(L, '\t\t\t', project.envVars);
  L.push('\t\t</Build>');

  if (project.virtualTargets.length) {
    L.push('\t\t<VirtualTargets>');
    for (const vt of project.virtualTargets) {
      L.push(`\t\t\t<Add ${formatXmlAttr('alias', vt.title)} ${formatXmlAttr('targets', vt.targets.join(';'))} />`);
    }
    L.push('\t\t</VirtualTargets>');
  }

  writeCompiler(L, '\t\t', project.compilerOptions, project.includeDirs);
  writeResourceCompiler(L, '\t\t', project.resourceCompilerOptions, project.resourceIncludeDirs);
  writeLinker(L, '\t\t', project.linkerOptions, project.linkLibs, project.libDirs);
  writeExtraCommands(L, '\t\t', project.commandsBeforeBuild, project.commandsAfterBuild, project.alwaysRunPostBuildSteps);

  // UnitsGlob 在 Unit 之前原样透传（CB 先写 glob，再写按文件名排序的 Unit）
  for (const glob of asArray<any>((project.rawProject as any)?.UnitsGlob)) {
    L.push(...rawNodeLines('UnitsGlob', glob, 2));
  }

  // Unit 原始节点索引：透传未知 Option 属性与插件子元素（避免逐文件 O(n²) 查找）
  const rawUnitByRel = new Map<string, unknown>();
  for (const u of asArray<any>((project.rawProject as any)?.Unit)) {
    const name = String(u?.['@_filename'] ?? '').replace(/\\/g, '/').toLowerCase();
    if (name) rawUnitByRel.set(name, u);
  }

  // CB 用 ProjectFile::CompareProjectFiles（relativeFilename 排序）后写 Unit
  const files = project.files
    .filter((f) => !f.autoGeneratedBy) // projectloader.cpp:1794-1795
    .slice()
    .sort((a, b) => {
      const an = unix(a.relativeFilename);
      const bn = unix(b.relativeFilename);
      return an < bn ? -1 : an > bn ? 1 : 0;
    });
  for (const f of files) {
    writeUnit(L, f, project.buildTargets.length, rawUnitByRel.get(unix(f.relativeFilename).toLowerCase()));
  }

  writeExtensions(L, project.extensions);

  // 插件自定义项目子元素（模型未映射）原样透传
  writeUnknownChildren(L, '\t\t', project.rawProject, new Set([
    'Option', 'Build', 'VirtualTargets', 'Compiler', 'ResourceCompiler', 'Linker', 'ExtraCommands',
    'UnitsGlob', 'Unit', 'Extensions', 'MakeCommands',
  ]));

  L.push('\t</Project>');
  L.push('</CodeBlocks_project_file>');
  return L.join('\n') + '\n';
}
