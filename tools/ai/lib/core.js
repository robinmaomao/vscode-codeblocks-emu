// AI 开发经验库共享核心：经验条目读写/校验/哈希、INDEX 生成、git 状态采集与本地归档。
// CLI（tools/ai/experience.js）与 Agent hooks（tools/ai/hooks/*.js）共用；仅使用 Node 内置模块。
// 测试隔离：AI_EXPERIENCE_ROOT 覆盖仓库根，AI_EXPERIENCE_STATE_DIR 覆盖本地归档目录（默认 <root>/.cb-tools/ai-sessions）。
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const CATEGORIES = ['build', 'clangd', 'project-io', 'ui', 'debug', 'tests-ci', 'release', 'workflow'];
const REQUIRED_SECTIONS = ['## 现象', '## 根因', '## 修复', '## 验证', '## 可复用规则', '## 相关'];
const PLACEHOLDER = '（待补充）';
const ENTRY_FILE_RE = /^(EXP-\d{4,})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
const MAX_TRANSCRIPT_BYTES = 5 * 1024 * 1024;
const ARCHIVE_RETENTION_DAYS = 90;

// 与 tests/contract/test-doc-consistency.js 的 D6 规则保持同款（docs/README.md「敏感信息约定」）。
const PRIVACY_DENY = [
  { re: /boombox/i, hint: '内部工程代号 → demo_*' },
  { re: /config_boombox/i, hint: '内部配置头名 → demo_config.h' },
  { re: /\bBTHID\b/i, hint: '内部功能宏 → FEATURE_X' },
  { re: /\bFUNC_[A-Z0-9_]+\b/, hint: '真实功能宏名 → FEATURE_X' },
  { re: /ab_gatt/i, hint: '真实工程文件 → demo_app.c' },
  { re: /\bfunc_bt\b/i, hint: '真实工程文件 → demo_unit.c' },
  { re: /[A-Za-z]:\\\\?(?:Users\\\\?|私人|内部|个人)/i, hint: '个人目录 → D:\\work\\demo-workspace' },
];

function repoRoot() {
  return process.env.AI_EXPERIENCE_ROOT
    ? path.resolve(process.env.AI_EXPERIENCE_ROOT)
    : path.resolve(__dirname, '..', '..', '..');
}

function experienceDir(root = repoRoot()) {
  return path.join(root, 'docs', 'dev', 'experience');
}

function stateDir(root = repoRoot()) {
  return process.env.AI_EXPERIENCE_STATE_DIR
    ? path.resolve(process.env.AI_EXPERIENCE_STATE_DIR)
    : path.join(root, '.cb-tools', 'ai-sessions');
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex');
}

function toPosix(p) {
  return String(p).replace(/\\/g, '/');
}

function today(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

function dateOffset(days, now = new Date()) {
  const d = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return today(d);
}

function sessionKey(id) {
  return String(id || 'unknown').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'unknown';
}

/** 读取 hook 的 stdin JSON；空输入 / TTY / 非法 JSON 一律返回 {}。 */
function readHookInput() {
  try {
    if (process.stdin.isTTY) return {};
    const raw = fs.readFileSync(0, 'utf8');
    if (!raw || !raw.trim()) return {};
    const obj = JSON.parse(raw.replace(/^\uFEFF/, ''));
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

/** 解析简单 YAML frontmatter（key: value / key: [a, b]）。 */
function parseFrontmatter(text) {
  const src = String(text || '').replace(/\r\n/g, '\n');
  if (!src.startsWith('---\n')) return { data: {}, body: src, error: '缺少 YAML frontmatter（文件须以 --- 开头）' };
  const end = src.indexOf('\n---\n', 4);
  if (end < 0) return { data: {}, body: src, error: 'YAML frontmatter 未闭合（缺少结束的 ---）' };
  const header = src.slice(4, end);
  const body = src.slice(end + 5);
  const data = {};
  for (const line of header.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    let raw = m[2].trim();
    if (raw.startsWith('[') && raw.endsWith(']')) {
      data[key] = raw.slice(1, -1).split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    } else {
      raw = raw.replace(/^['"]|['"]$/g, '');
      data[key] = raw;
    }
  }
  return { data, body, error: '' };
}

function listEntries(root = repoRoot()) {
  const dir = experienceDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => ENTRY_FILE_RE.test(f))
    .sort()
    .map((file) => {
      const full = path.join(dir, file);
      const fm = parseFrontmatter(readText(full));
      return {
        file,
        full,
        rel: toPosix(path.relative(root, full)),
        id: String(fm.data.id || file.slice(0, 8)),
        title: String(fm.data.title || ''),
        category: String(fm.data.category || ''),
        date: String(fm.data.date || ''),
        version: String(fm.data.version || ''),
        tags: Array.isArray(fm.data.tags) ? fm.data.tags : [],
      };
    });
}

/** 经验库 EXP-*.md 逐文件哈希快照（相对仓库根的 posix 路径 → sha1）。 */
function expFileHashes(root = repoRoot()) {
  const map = {};
  for (const e of listEntries(root)) map[e.rel] = sha1(readText(e.full));
  return map;
}

/** 本轮是否新增/修改了 EXP-*.md（只改 README/INDEX 不算）。 */
function hasExpUpdate(baseline, current) {
  const base = baseline || {};
  for (const [rel, hash] of Object.entries(current || {})) {
    if (base[rel] !== hash) return true;
  }
  return false;
}

function escapeCell(s) {
  return String(s || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function generateIndex(root = repoRoot()) {
  const entries = listEntries(root);
  const lines = [
    '<!-- 由 tools/ai/experience.js 生成；请勿手工编辑，改动请运行 npm run ai:experience -- index -->',
    '# 经验库索引',
    '',
    `> 共 ${entries.length} 条 ｜ 说明见 [README.md](./README.md)。`,
    '',
    '| ID | 标题 | 分类 | 日期 | 版本 | 文件 |',
    '|----|------|------|------|------|------|',
    ...entries.map((e) => `| ${e.id} | ${escapeCell(e.title)} | ${escapeCell(e.category)} | ${escapeCell(e.date)} | ${escapeCell(e.version)} | [${e.file}](${e.file}) |`),
    '',
  ];
  return lines.join('\n');
}

function indexFile(root = repoRoot()) {
  return path.join(experienceDir(root), 'INDEX.md');
}

function writeIndex(root = repoRoot()) {
  const file = indexFile(root);
  writeText(file, generateIndex(root));
  return file;
}

function checkLinks(root, file, rel, text, errors) {
  const re = /\]\(([^)\s]+)\)/g;
  let m;
  while ((m = re.exec(text))) {
    const target = m[1].replace(/^<|>$/g, '');
    if (/^(https?:|mailto:|#)/i.test(target)) continue;
    const clean = target.split('#')[0];
    if (!clean) continue;
    const abs = path.resolve(path.dirname(file), clean);
    if (!fs.existsSync(abs)) errors.push(`${rel}: 相对链接不可解析 -> ${target}`);
  }
  return errors;
}

function privacyErrors(rel, text, errors) {
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const { re, hint } of PRIVACY_DENY) {
      const m = lines[i].match(re);
      if (m) errors.push(`${rel}:${i + 1} 含敏感标识「${m[0]}」；应改为 ${hint}`);
    }
  }
  return errors;
}

function validateEntry(root, entry) {
  const errors = [];
  const text = readText(entry.full);
  const fm = parseFrontmatter(text);
  if (fm.error) {
    errors.push(`${entry.rel}: ${fm.error}`);
    return errors;
  }
  const idFromFile = (entry.file.match(ENTRY_FILE_RE) || [])[1] || '';
  if (fm.data.id !== idFromFile) errors.push(`${entry.rel}: frontmatter id 与文件名不一致（got=${JSON.stringify(fm.data.id)} want=${JSON.stringify(idFromFile)}）`);
  if (!fm.data.title) errors.push(`${entry.rel}: 缺少 title`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fm.data.date || ''))) errors.push(`${entry.rel}: date 须为 YYYY-MM-DD（got=${JSON.stringify(fm.data.date)}）`);
  if (!fm.data.version) errors.push(`${entry.rel}: 缺少 version`);
  if (!CATEGORIES.includes(String(fm.data.category || ''))) errors.push(`${entry.rel}: category 非法（got=${JSON.stringify(fm.data.category)} 允许=${CATEGORIES.join('|')}）`);
  if (!Array.isArray(fm.data.tags) || fm.data.tags.length === 0) errors.push(`${entry.rel}: tags 须为非空数组`);

  const lines = fm.body.split('\n');
  for (const section of REQUIRED_SECTIONS) {
    const idx = lines.findIndex((l) => l.trim() === section);
    if (idx < 0) {
      errors.push(`${entry.rel}: 缺少章节「${section}」`);
      continue;
    }
    let end = lines.length;
    for (let i = idx + 1; i < lines.length; i++) {
      if (/^##\s+/.test(lines[i])) { end = i; break; }
    }
    const content = lines.slice(idx + 1, end).join('\n').trim();
    if (!content || content === PLACEHOLDER) errors.push(`${entry.rel}: 章节「${section}」未填写`);
  }
  privacyErrors(entry.rel, text, errors);
  checkLinks(root, entry.full, entry.rel, text, errors);
  return errors;
}

/** 校验全部经验条目 + INDEX 同步；返回 { ok, errors, entries }。 */
function checkAll(root = repoRoot()) {
  const errors = [];
  const entries = listEntries(root);
  const seen = new Map();
  let expected = 1;
  for (const e of entries) {
    const num = Number((e.file.match(ENTRY_FILE_RE) || [])[1]?.slice(4) || 0);
    if (seen.has(num)) errors.push(`${e.rel}: ID 重复（EXP-${String(num).padStart(4, '0')} 已存在于 ${seen.get(num)}）`);
    else seen.set(num, e.file);
    if (num !== expected) errors.push(`${e.rel}: ID 不连续（期望 EXP-${String(expected).padStart(4, '0')}，got=${e.file.slice(0, 8)}）`);
    expected = num + 1;
    errors.push(...validateEntry(root, e));
  }
  const idx = indexFile(root);
  if (!fs.existsSync(idx)) {
    errors.push('docs/dev/experience/INDEX.md 不存在（运行 npm run ai:experience -- index）');
  } else {
    const want = generateIndex(root).replace(/\r\n/g, '\n');
    const got = readText(idx).replace(/\r\n/g, '\n');
    if (got !== want) errors.push('docs/dev/experience/INDEX.md 与条目不同步（运行 npm run ai:experience -- index）');
  }
  privacyErrors('docs/dev/experience/INDEX.md', readText(idx), errors);
  return { ok: errors.length === 0, errors, entries };
}

function git(root, args, timeout = 5000) {
  try {
    const r = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd: root,
      encoding: 'utf8',
      timeout,
      windowsHide: true,
    });
    if (r.error || r.status !== 0) {
      return { ok: false, out: r.stdout || '', err: String((r.stderr || (r.error && r.error.message) || '')).trim() };
    }
    return { ok: true, out: r.stdout || '', err: '' };
  } catch (e) {
    return { ok: false, out: '', err: String((e && e.message) || e) };
  }
}

function gitHead(root) {
  const r = git(root, ['rev-parse', 'HEAD']);
  return r.ok ? r.out.trim() : '';
}

function gitStatus(root) {
  const r = git(root, ['status', '--porcelain', '--untracked-files=all']);
  if (!r.ok) return { ok: false, files: [], raw: '' };
  const files = [];
  for (const line of r.out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let p = line.slice(3).trim();
    const arrow = p.indexOf(' -> ');
    if (arrow >= 0) p = p.slice(arrow + 4).trim();
    p = p.replace(/^"(.*)"$/, '$1');
    files.push(p);
  }
  return { ok: true, files, raw: r.out };
}

function gitDiffStat(root) {
  const r = git(root, ['diff', '--stat']);
  return r.ok ? r.out.trim() : '';
}

/** 业务改动：排除经验库自身与本地状态目录。 */
function isBusinessFile(file) {
  const p = toPosix(file);
  return !p.startsWith('docs/dev/experience/') && !p.startsWith('.cb-tools/');
}

function pruneArchives(state, now = new Date()) {
  try {
    const dir = path.join(state, 'archive');
    if (!fs.existsSync(dir)) return;
    const cutoff = dateOffset(ARCHIVE_RETENTION_DAYS, now);
    for (const name of fs.readdirSync(dir)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(name) && name < cutoff) {
        fs.rmSync(path.join(dir, name), { recursive: true, force: true });
      }
    }
  } catch { /* 清理失败不影响主流程 */ }
}

/**
 * 归档本轮（本地 .cb-tools/ai-sessions/archive/YYYY-MM-DD/），并追加本地 INDEX.md。
 * info: { sessionId, outcome, business, expUpdated, validationOk?, validationErrors?, skipReason?, input? }
 */
function archiveRound(root, state, info) {
  try {
    const now = new Date();
    const date = today(now);
    const p = (n) => String(n).padStart(2, '0');
    const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
    const short = sessionKey(info.sessionId || 'unknown').slice(0, 12);
    const dir = path.join(state, 'archive', date);
    fs.mkdirSync(dir, { recursive: true });
    let base = `${time}-${short}`;
    let n = 2;
    while (fs.existsSync(path.join(dir, `${base}.json`))) base = `${time}-${short}-${n++}`;

    const input = info.input || {};
    const transcriptPath = String(input.transcript_path || input.transcriptPath || '');
    let transcriptArchived = '';
    if (transcriptPath) {
      try {
        const st = fs.statSync(transcriptPath);
        if (st.isFile() && st.size <= MAX_TRANSCRIPT_BYTES) {
          const dest = path.join(dir, `${base}.transcript.jsonl`);
          fs.copyFileSync(transcriptPath, dest);
          transcriptArchived = toPosix(path.relative(state, dest));
        }
      } catch { /* transcript 不存在/不可读则跳过 */ }
    }

    const record = {
      archivedAt: now.toISOString(),
      sessionId: info.sessionId || '',
      outcome: info.outcome || '',
      businessFiles: info.business || [],
      expUpdated: !!info.expUpdated,
      validationOk: info.validationOk === undefined ? undefined : !!info.validationOk,
      validationErrors: info.validationErrors || [],
      skipReason: info.skipReason || undefined,
      transcriptArchived: transcriptArchived || undefined,
      gitHead: gitHead(root),
      diffStat: gitDiffStat(root),
    };
    const file = path.join(dir, `${base}.json`);
    writeText(file, JSON.stringify(record, null, 2) + '\n');

    const index = path.join(state, 'INDEX.md');
    if (!fs.existsSync(index)) {
      writeText(index, [
        '# AI 会话归档索引（本地）',
        '',
        '> 仅本机保留（`.cb-tools/` 已 gitignore）；每条对应一轮 `agentStop` 归档。',
        '',
        '| 时间 | 会话 | 结果 | 业务改动文件数 | 经验库更新 | 归档 |',
        '|------|------|------|----------------|------------|------|',
        '',
      ].join('\n'));
    }
    fs.appendFileSync(index, `| ${record.archivedAt} | ${short} | ${record.outcome} | ${record.businessFiles.length} | ${record.expUpdated ? 'yes' : 'no'} | [${base}.json](./archive/${date}/${base}.json) |\n`, 'utf8');
    pruneArchives(state, now);
  } catch { /* 归档失败不影响放行/阻断决策 */ }
}

module.exports = {
  CATEGORIES,
  REQUIRED_SECTIONS,
  PLACEHOLDER,
  ENTRY_FILE_RE,
  MAX_TRANSCRIPT_BYTES,
  ARCHIVE_RETENTION_DAYS,
  PRIVACY_DENY,
  repoRoot,
  experienceDir,
  stateDir,
  readText,
  writeText,
  readJson,
  sha1,
  toPosix,
  today,
  sessionKey,
  readHookInput,
  parseFrontmatter,
  listEntries,
  expFileHashes,
  hasExpUpdate,
  escapeCell,
  generateIndex,
  indexFile,
  writeIndex,
  checkLinks,
  privacyErrors,
  validateEntry,
  checkAll,
  git,
  gitHead,
  gitStatus,
  gitDiffStat,
  isBusinessFile,
  pruneArchives,
  archiveRound,
};
