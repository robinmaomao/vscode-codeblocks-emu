#!/usr/bin/env node
// AI 开发经验库 CLI（docs/dev/experience）：
//   node tools/ai/experience.js new <slug> --title "..." --category <cat> [--version x.y.z] [--tags a,b] [--date YYYY-MM-DD]
//   node tools/ai/experience.js index
//   node tools/ai/experience.js check
//   node tools/ai/experience.js skip --reason "..."
//   node tools/ai/experience.js status
// npm 脚本：npm run ai:experience -- <子命令>；npm run ai:experience:check
'use strict';

const fs = require('fs');
const path = require('path');
const core = require('./lib/core.js');

function parseArgs(argv) {
  const cmd = argv[0] || 'status';
  const positional = [];
  const opts = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        opts[key] = next;
        i++;
      } else {
        opts[key] = 'true';
      }
    } else {
      positional.push(a);
    }
  }
  return { cmd, positional, opts };
}

function usage() {
  return [
    '用法：node tools/ai/experience.js <new|index|check|skip|status> [...选项]',
    '  new <slug> --title "标题" --category <build|clangd|project-io|ui|debug|tests-ci|release|workflow> [--version x.y.z] [--tags a,b] [--date YYYY-MM-DD]',
    '  index                         重建 docs/dev/experience/INDEX.md',
    '  check                         校验全部经验条目与索引（失败退出码 1）',
    '  skip --reason "原因"          本轮无需沉淀经验（供 agentStop hook 放行）',
    '  status                        查看经验库与本地归档状态',
  ].join('\n');
}

function nextId(root) {
  let max = 0;
  for (const e of core.listEntries(root)) {
    const m = e.file.match(/^EXP-(\d{4,})-/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `EXP-${String(max + 1).padStart(4, '0')}`;
}

function template({ id, title, date, version, category, tags }) {
  const heading = `# ${id} ${title}`;
  return [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    `date: ${date}`,
    `version: ${version}`,
    `category: ${category}`,
    `tags: [${tags.join(', ')}]`,
    '---',
    '',
    heading,
    '',
    '> 一句话结论（可选）：便于在索引/注入摘要里快速回忆。',
    '',
    '## 现象',
    '',
    core.PLACEHOLDER,
    '',
    '## 根因',
    '',
    core.PLACEHOLDER,
    '',
    '## 修复',
    '',
    core.PLACEHOLDER,
    '',
    '## 验证',
    '',
    core.PLACEHOLDER,
    '',
    '## 可复用规则',
    '',
    core.PLACEHOLDER,
    '',
    '## 相关',
    '',
    core.PLACEHOLDER,
    '',
  ].join('\n');
}

function cmdNew(root, positional, opts) {
  const slug = positional[0];
  const title = opts.title && opts.title !== 'true' ? opts.title : '';
  const category = opts.category && opts.category !== 'true' ? opts.category : '';
  const version = opts.version && opts.version !== 'true'
    ? opts.version
    : (core.readJson(path.join(root, 'package.json')) || {}).version || 'dev';
  const date = opts.date && opts.date !== 'true' ? opts.date : core.today();
  const tags = opts.tags && opts.tags !== 'true' ? opts.tags.split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    console.error('错误：缺少或非法的 <slug>（小写字母/数字/连字符，例：pre-build-script-hang）');
    console.error(usage());
    return 1;
  }
  if (!title) { console.error('错误：缺少 --title "标题"'); return 1; }
  if (!core.CATEGORIES.includes(category)) {
    console.error(`错误：--category 须为 ${core.CATEGORIES.join(' | ')} 之一（got=${JSON.stringify(category)}）`);
    return 1;
  }
  if (tags.length === 0) tags.push(category);
  const id = nextId(root);
  const file = path.join(core.experienceDir(root), `${id}-${slug}.md`);
  if (fs.existsSync(file)) { console.error(`错误：文件已存在 ${file}`); return 1; }
  core.writeText(file, template({ id, title, date, version, category, tags }));
  core.writeIndex(root);
  console.log(`created ${core.toPosix(path.relative(root, file))}（并已刷新 docs/dev/experience/INDEX.md）`);
  console.log('下一步：填写六段内容（把「（待补充）」替换为实际内容并脱敏），然后运行：');
  console.log('  npm.cmd run ai:experience -- index && npm.cmd run ai:experience -- check');
  return 0;
}

function cmdIndex(root) {
  core.writeIndex(root);
  console.log(`updated docs/dev/experience/INDEX.md（${core.listEntries(root).length} 条）`);
  return 0;
}

function cmdCheck(root) {
  const res = core.checkAll(root);
  if (res.ok) {
    console.log(`OK   docs/dev/experience 校验通过（${res.entries.length} 条）`);
    return 0;
  }
  for (const e of res.errors) console.log(`FAIL ${e}`);
  console.log(`docs/dev/experience 校验失败：${res.errors.length} 项`);
  return 1;
}

function cmdSkip(root, opts) {
  const reason = opts.reason && opts.reason !== 'true' ? String(opts.reason).trim() : '';
  if (!reason) { console.error('错误：缺少 --reason "原因"'); return 1; }
  const state = core.stateDir(root);
  const current = core.readJson(path.join(state, 'current.json'));
  const sessionId = current && current.sessionId ? current.sessionId : null;
  core.writeText(path.join(state, 'skip.json'), JSON.stringify({ sessionId, reason, createdAt: new Date().toISOString() }, null, 2) + '\n');
  console.log(`skip marker written（session=${sessionId || '*'}）：${reason}`);
  return 0;
}

function cmdStatus(root) {
  const state = core.stateDir(root);
  const entries = core.listEntries(root);
  const current = core.readJson(path.join(state, 'current.json'));
  const skip = core.readJson(path.join(state, 'skip.json'));
  let archives = 0;
  try {
    for (const d of fs.readdirSync(path.join(state, 'archive'))) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) archives += fs.readdirSync(path.join(state, 'archive', d)).filter((f) => f.endsWith('.json')).length;
    }
  } catch { /* 无归档 */ }
  console.log(`仓库根：${root}`);
  console.log(`经验库：docs/dev/experience（${entries.length} 条）`);
  console.log(`当前会话：${current && current.sessionId ? current.sessionId : '（无）'}`);
  console.log(`skip 标记：${skip ? `${skip.sessionId || '*'} - ${skip.reason}` : '（无）'}`);
  console.log(`本地归档：${archives} 条（${core.toPosix(path.relative(root, state)) || state}）`);
  return 0;
}

function main() {
  const root = core.repoRoot();
  const { cmd, positional, opts } = parseArgs(process.argv.slice(2));
  switch (cmd) {
    case 'new': return cmdNew(root, positional, opts);
    case 'index': return cmdIndex(root);
    case 'check': return cmdCheck(root);
    case 'skip': return cmdSkip(root, opts);
    case 'status': return cmdStatus(root);
    case 'help':
    case '--help':
    case '-h':
      console.log(usage());
      return 0;
    default:
      console.error(`未知子命令：${cmd}`);
      console.error(usage());
      return 1;
  }
}

try {
  process.exitCode = main();
} catch (e) {
  console.error('experience CLI 异常：', (e && e.stack) || e);
  process.exitCode = 2;
}
