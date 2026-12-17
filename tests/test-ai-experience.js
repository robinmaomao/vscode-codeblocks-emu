// AI 开发工作流回归：experience CLI（docs/dev/experience）+ Agent hooks（sessionStart / userPromptSubmitted / agentStop）
// + 仓库配置守卫（.github/** 指令/Skills/Prompts/Agents/hooks、package.json 脚本、.vscode 设置、VSIX 排除）。
// 隔离：临时 git 仓库 + AI_EXPERIENCE_ROOT / AI_EXPERIENCE_STATE_DIR 指向 os.tmpdir()；不触碰真实经验库与 .cb-tools。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const core = require('../tools/ai/lib/core.js');

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'tools', 'ai', 'experience.js');
const HOOK_SESSION = path.join(ROOT, 'tools', 'ai', 'hooks', 'session-start.js');
const HOOK_START = path.join(ROOT, 'tools', 'ai', 'hooks', 'round-start.js');
const HOOK_STOP = path.join(ROOT, 'tools', 'ai', 'hooks', 'round-stop.js');

let pass = 0;
let fail = 0;
const failedNames = [];
function check(name, cond, got, want) {
  if (cond) {
    pass++;
    console.log('OK   ' + name);
  } else {
    fail++;
    failedNames.push(name);
    console.log(`FAIL ${name}  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
  }
}

function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-ai-exp-'));
  const repo = path.join(tmp, 'repo');
  const state = path.join(tmp, 'state');
  const expDir = path.join(repo, 'docs', 'dev', 'experience');
  fs.mkdirSync(expDir, { recursive: true });
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'originium-ide', version: '9.9.9' }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.cb-tools/\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'src', 'demo.c'), 'int main(void) { return 0; }\n', 'utf8');
  fs.writeFileSync(path.join(expDir, 'README.md'), '# 经验库说明\n', 'utf8');

  const baseEnv = { ...process.env, AI_EXPERIENCE_ROOT: repo, AI_EXPERIENCE_STATE_DIR: state };
  function git(args) {
    return spawnSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: repo, encoding: 'utf8', env: baseEnv, windowsHide: true, timeout: 20000 });
  }
  function cli(args, env = {}) {
    return spawnSync(process.execPath, [CLI, ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...baseEnv, ...env },
      windowsHide: true,
      timeout: 30000,
    });
  }
  function runHook(script, input, env = {}) {
    const payload = typeof input === 'string' ? input : JSON.stringify(input ?? {});
    const r = spawnSync(process.execPath, [script], {
      cwd: repo,
      input: payload,
      encoding: 'utf8',
      env: { ...baseEnv, ...env },
      windowsHide: true,
      timeout: 30000,
    });
    let json = null;
    try { json = JSON.parse((r.stdout || '').trim() || '{}'); } catch { json = null; }
    return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', json };
  }
  function archiveFiles() {
    const dir = path.join(state, 'archive', core.today());
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((f) => /^\d{6}-.*\.json$/.test(f))
      .map((f) => {
        const full = path.join(dir, f);
        return { file: f, full, data: JSON.parse(fs.readFileSync(full, 'utf8')), mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => a.mtime - b.mtime || a.file.localeCompare(b.file));
  }
  function latestArchive() {
    const list = archiveFiles();
    return list.length ? list[list.length - 1].data : null;
  }
  function resetDemo() {
    fs.writeFileSync(path.join(repo, 'src', 'demo.c'), 'int main(void) { return 0; }\n', 'utf8');
  }
  function fillEntry(file) {
    const full = path.join(expDir, file);
    const text = fs.readFileSync(full, 'utf8').replace(/（待补充）/g, '示例内容（demo_config.h / demo_unit.c）');
    fs.writeFileSync(full, text, 'utf8');
  }
  function newValidEntry(slug, title, category) {
    const r = cli(['new', slug, '--title', title, '--category', category, '--tags', 'demo,test']);
    const m = /(EXP-\d{4,}-[a-z0-9-]+\.md)/.exec(r.stdout || '');
    if (!m) return { r, file: '' };
    fillEntry(m[1]);
    cli(['index']);
    return { r, file: m[1] };
  }

  try {
    // 准备临时 git 仓库
    const init = git(['init', '-q']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    const add0 = git(['add', '-A']);
    const commit0 = git(['commit', '-q', '-m', 'init']);
    check('0 临时 git 仓库初始化成功', init.status === 0 && add0.status === 0 && commit0.status === 0, { init: init.stderr, add: add0.stderr, commit: commit0.stderr }, 'ok');

    // ---------- 1. CLI：new / index / check ----------
    const rNew1 = cli(['new', 'demo-entry', '--title', '示例经验：演示流程', '--category', 'build', '--tags', 'demo,test']);
    const f1 = path.join(expDir, 'EXP-0001-demo-entry.md');
    check('1 CLI new 创建 EXP-0001 并刷新 INDEX', rNew1.status === 0 && fs.existsSync(f1) && fs.readFileSync(path.join(expDir, 'INDEX.md'), 'utf8').includes('EXP-0001-demo-entry.md'), rNew1.stdout + rNew1.stderr, 'EXP-0001-demo-entry.md');
    const c1 = fs.readFileSync(f1, 'utf8');
    check('2 CLI new 模板含 frontmatter 与六段骨架', ['id: EXP-0001', 'category: build', '## 现象', '## 根因', '## 修复', '## 验证', '## 可复用规则', '## 相关'].every((s) => c1.includes(s)), c1.slice(0, 200), 'template');
    const chkPlaceholder = cli(['check']);
    check('3 CLI check 拒绝占位符未填写的条目', chkPlaceholder.status === 1 && /未填写/.test(chkPlaceholder.stdout), chkPlaceholder.stdout, '未填写');
    fillEntry('EXP-0001-demo-entry.md');
    cli(['index']);
    const chk1 = cli(['check']);
    check('4 CLI check 通过（填写 + index 后）', chk1.status === 0 && /OK/.test(chk1.stdout), chk1.stdout, 'OK');
    const rNew2 = cli(['new', 'second-entry', '--title', '第二条经验', '--category', 'clangd']);
    check('5 CLI new 递增分配 EXP-0002', rNew2.status === 0 && fs.existsSync(path.join(expDir, 'EXP-0002-second-entry.md')), rNew2.stdout, 'EXP-0002-second-entry.md');
    fillEntry('EXP-0002-second-entry.md');
    cli(['index']);
    check('6 两条有效条目 check 通过', cli(['check']).status === 0, cli(['check']).stdout, 'OK');

    // 非法输入
    const badCat = cli(['new', 'bad-cat', '--title', 'x', '--category', 'nope']);
    check('7 CLI 拒绝非法 category', badCat.status === 1 && /--category/.test(badCat.stderr), badCat.stderr, '--category');
    const badSlug = cli(['new', 'Bad Slug', '--title', 'x', '--category', 'build']);
    check('8 CLI 拒绝非法 slug', badSlug.status === 1 && /slug/.test(badSlug.stderr), badSlug.stderr, 'slug');
    // 隐私 / 坏链接 / INDEX 漂移 / ID 断号
    const orig1 = fs.readFileSync(f1, 'utf8');
    fs.writeFileSync(f1, orig1 + '\n联系：C:\\Users\\demo\n', 'utf8');
    const chkPrivacy = cli(['check']);
    check('9 CLI check 拦截敏感标识（个人目录）', chkPrivacy.status === 1 && /敏感标识/.test(chkPrivacy.stdout), chkPrivacy.stdout, '敏感标识');
    fs.writeFileSync(f1, orig1 + '\n[坏链接](./nope.md)\n', 'utf8');
    const chkLink = cli(['check']);
    check('10 CLI check 拦截不可解析的相对链接', chkLink.status === 1 && /相对链接不可解析/.test(chkLink.stdout), chkLink.stdout, '相对链接不可解析');
    fs.writeFileSync(f1, orig1, 'utf8');
    fs.appendFileSync(path.join(expDir, 'INDEX.md'), '\n<!-- drift -->\n', 'utf8');
    const chkDrift = cli(['check']);
    check('11 CLI check 拦截 INDEX 不同步', chkDrift.status === 1 && /INDEX\.md 与条目不同步/.test(chkDrift.stdout), chkDrift.stdout, 'INDEX.md 与条目不同步');
    cli(['index']);
    const f2 = path.join(expDir, 'EXP-0002-second-entry.md');
    const f2Content = fs.readFileSync(f2, 'utf8');
    fs.writeFileSync(path.join(expDir, 'EXP-0003-second-entry.md'), f2Content.replace('id: EXP-0002', 'id: EXP-0003'), 'utf8');
    fs.unlinkSync(f2);
    const chkGap = cli(['check']);
    check('12 CLI check 拦截 ID 断号', chkGap.status === 1 && /ID 不连续/.test(chkGap.stdout), chkGap.stdout, 'ID 不连续');
    fs.writeFileSync(f2, f2Content, 'utf8');
    fs.unlinkSync(path.join(expDir, 'EXP-0003-second-entry.md'));
    cli(['index']);
    check('13 恢复后 check 通过', cli(['check']).status === 0, cli(['check']).stdout, 'OK');

    // skip / status
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, 'current.json'), JSON.stringify({ sessionId: 'cli-sess' }), 'utf8');
    const rSkip = cli(['skip', '--reason', 'trivial 改动']);
    const skipData = JSON.parse(fs.readFileSync(path.join(state, 'skip.json'), 'utf8'));
    check('14 CLI skip 写入当前会话标记', rSkip.status === 0 && skipData.sessionId === 'cli-sess' && skipData.reason === 'trivial 改动', skipData, { sessionId: 'cli-sess' });
    fs.unlinkSync(path.join(state, 'skip.json'));
    const rStatus = cli(['status']);
    check('15 CLI status 输出经验库与会话状态', rStatus.status === 0 && /经验库/.test(rStatus.stdout) && /cli-sess/.test(rStatus.stdout), rStatus.stdout, 'status');

    // 提交种子，保证 hook 测试基线干净
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'seed experience entries']);

    // ---------- 2. Hooks：agentStop 阻断 / 放行 ----------
    // Round A：有业务改动 + EXP 未变 → block
    const startA = runHook(HOOK_START, { hook_event_name: 'UserPromptSubmit', session_id: 'sess-A', timestamp: Date.now(), cwd: repo, prompt: '实现 demo 功能' });
    check('16 round-start 放行并写 baseline（含 expFiles 快照）', startA.status === 0 && startA.stdout === '{}' && fs.existsSync(path.join(state, 'state', 'sess-A.json')) && Object.keys(JSON.parse(fs.readFileSync(path.join(state, 'state', 'sess-A.json'), 'utf8')).expFiles).length >= 2, startA.stdout, '{}');
    fs.appendFileSync(path.join(repo, 'src', 'demo.c'), '// A\n', 'utf8');
    const stopA = runHook(HOOK_STOP, { hook_event_name: 'Stop', session_id: 'sess-A', stop_hook_active: false, transcript_path: '' });
    const aOut = stopA.json && stopA.json.hookSpecificOutput;
    check('17 agentStop 阻断：decision=block + 合法 hookSpecificOutput', stopA.status === 0 && aOut && aOut.hookEventName === 'Stop' && aOut.decision === 'block', stopA.json, 'block');
    check('18 阻断 reason 含 exact 命令与经验收口指引', /experience-capture/.test(aOut?.reason || '') && /ai:experience -- new/.test(aOut?.reason || '') && /src\/demo\.c/.test(aOut?.reason || '') && /skip --reason/.test(aOut?.reason || ''), aOut?.reason, 'reason');
    check('19 阻断后 baseline blockedCount=1 且归档 outcome=blocked', JSON.parse(fs.readFileSync(path.join(state, 'state', 'sess-A.json'), 'utf8')).blockedCount === 1 && latestArchive()?.outcome === 'blocked' && latestArchive()?.businessFiles.includes('src/demo.c'), { latest: latestArchive()?.outcome }, 'blocked');
    const stopA2 = runHook(HOOK_STOP, { hook_event_name: 'Stop', session_id: 'sess-A', stop_hook_active: true });
    check('20 stop_hook_active=true 直接放行（防死循环）并归档 stop-hook-active', stopA2.status === 0 && stopA2.stdout === '{}' && latestArchive()?.outcome === 'stop-hook-active', { out: stopA2.stdout, latest: latestArchive()?.outcome }, '{}');
    resetDemo();

    // Round B：新增有效 EXP + transcript 归档 → 放行 updated
    runHook(HOOK_START, { session_id: 'sess-B', prompt: '修复 demo 并记录经验' });
    fs.appendFileSync(path.join(repo, 'src', 'demo.c'), '// B\n', 'utf8');
    const transcript = path.join(tmp, 'transcript.jsonl');
    fs.writeFileSync(transcript, '{"type":"user","message":"hi"}\n', 'utf8');
    const bEntry = newValidEntry('demo-fix', '演示修复经验', 'build');
    check('21 新建有效 EXP-0003 并通过 check', /^EXP-0003-/.test(bEntry.file) && cli(['check']).status === 0, bEntry.file, 'EXP-0003-*.md');
    const stopB = runHook(HOOK_STOP, { session_id: 'sess-B', stop_hook_active: false, transcript_path: transcript });
    check('22 EXP 已新增且校验通过 → 放行 {}（outcome=updated）', stopB.status === 0 && stopB.stdout === '{}' && latestArchive()?.outcome === 'updated' && latestArchive()?.validationOk === true, { out: stopB.stdout, latest: latestArchive()?.outcome }, '{}');
    const archivedTranscript = latestArchive()?.transcriptArchived;
    check('23 transcript ≤5MB 复制到本机归档目录', typeof archivedTranscript === 'string' && archivedTranscript.endsWith('.transcript.jsonl') && fs.existsSync(path.join(state, archivedTranscript)), archivedTranscript, '*.transcript.jsonl');
    resetDemo();

    // Round C：只改 README/INDEX 不算更新，有业务改动仍 block
    runHook(HOOK_START, { session_id: 'sess-C', prompt: 'docs tweak' });
    fs.appendFileSync(path.join(repo, 'src', 'demo.c'), '// C\n', 'utf8');
    fs.appendFileSync(path.join(expDir, 'README.md'), '\n<!-- c -->\n', 'utf8');
    fs.appendFileSync(path.join(expDir, 'INDEX.md'), '\n<!-- c -->\n', 'utf8');
    const stopC = runHook(HOOK_STOP, { session_id: 'sess-C', stop_hook_active: false });
    check('24 只改 README/INDEX 不算更新 EXP → 仍 block', stopC.json?.hookSpecificOutput?.decision === 'block' && latestArchive()?.outcome === 'blocked', stopC.json, 'block');
    resetDemo();

    // Round D：无业务改动 → 放行 no-change
    runHook(HOOK_START, { session_id: 'sess-D', prompt: '纯问答' });
    const stopD = runHook(HOOK_STOP, { session_id: 'sess-D', stop_hook_active: false });
    check('25 无业务改动只归档不阻断（outcome=no-change）', stopD.status === 0 && stopD.stdout === '{}' && latestArchive()?.outcome === 'no-change', { out: stopD.stdout, latest: latestArchive()?.outcome }, '{}');

    // Round E：skip 标记 → 消费并放行
    runHook(HOOK_START, { session_id: 'sess-E', prompt: 'typo' });
    fs.appendFileSync(path.join(repo, 'src', 'demo.c'), '// E\n', 'utf8');
    const skipE = cli(['skip', '--reason', '文本微调']);
    const stopE = runHook(HOOK_STOP, { session_id: 'sess-E', stop_hook_active: false });
    check('26 skip 标记被消费并放行（outcome=skipped）', skipE.status === 0 && stopE.stdout === '{}' && !fs.existsSync(path.join(state, 'skip.json')) && latestArchive()?.outcome === 'skipped' && latestArchive()?.skipReason === '文本微调', { out: stopE.stdout, latest: latestArchive()?.outcome, skipExists: fs.existsSync(path.join(state, 'skip.json')) }, '{}');
    resetDemo();

    // Round F：禁用（环境变量 / disabled 文件）
    runHook(HOOK_START, { session_id: 'sess-F', prompt: 'off' });
    fs.appendFileSync(path.join(repo, 'src', 'demo.c'), '// F\n', 'utf8');
    const stopF1 = runHook(HOOK_STOP, { session_id: 'sess-F', stop_hook_active: false }, { AI_EXPERIENCE_HOOKS: 'off' });
    fs.writeFileSync(path.join(state, 'disabled'), '1', 'utf8');
    const stopF2 = runHook(HOOK_STOP, { session_id: 'sess-F', stop_hook_active: false });
    fs.unlinkSync(path.join(state, 'disabled'));
    check('27 AI_EXPERIENCE_HOOKS=off 与 disabled 文件均放行', stopF1.stdout === '{}' && stopF2.stdout === '{}' && !stopF1.json?.hookSpecificOutput && !stopF2.json?.hookSpecificOutput, { a: stopF1.stdout, b: stopF2.stdout }, '{}');
    resetDemo();

    // Round G：非法 stdin → 永远 exit 0 + {}
    const badStop = runHook(HOOK_STOP, 'not json');
    const emptyStop = runHook(HOOK_STOP, '');
    const badStart = runHook(HOOK_START, '{{{');
    check('28 非法/空 stdin 仍 exit 0 且输出 {}', badStop.status === 0 && badStop.stdout === '{}' && emptyStop.status === 0 && emptyStop.stdout === '{}' && badStart.status === 0 && badStart.stdout === '{}', { a: badStop.stdout, b: emptyStop.stdout, c: badStart.stdout }, '{}');

    // Round H：无 baseline → 放行 no-baseline
    fs.appendFileSync(path.join(repo, 'src', 'demo.c'), '// H\n', 'utf8');
    const stopH = runHook(HOOK_STOP, { session_id: 'sess-H-nobaseline', stop_hook_active: false });
    check('29 无 baseline 时放行并初始化基线（outcome=no-baseline）', stopH.status === 0 && stopH.stdout === '{}' && latestArchive()?.outcome === 'no-baseline' && fs.existsSync(path.join(state, 'state', 'sess-H-nobaseline.json')), { out: stopH.stdout, latest: latestArchive()?.outcome }, '{}');
    resetDemo();

    // Round I：同轮最多阻断 2 次
    runHook(HOOK_START, { session_id: 'sess-I', prompt: 'max blocks' });
    fs.appendFileSync(path.join(repo, 'src', 'demo.c'), '// I\n', 'utf8');
    const i1 = runHook(HOOK_STOP, { session_id: 'sess-I', stop_hook_active: false });
    const i2 = runHook(HOOK_STOP, { session_id: 'sess-I', stop_hook_active: false });
    const i3 = runHook(HOOK_STOP, { session_id: 'sess-I', stop_hook_active: false });
    check('30 同轮最多阻断 2 次，第 3 次强制放行（outcome=max-blocks）', i1.json?.hookSpecificOutput?.decision === 'block' && i2.json?.hookSpecificOutput?.decision === 'block' && i3.stdout === '{}' && latestArchive()?.outcome === 'max-blocks', { i1: i1.json?.hookSpecificOutput?.decision, i2: i2.json?.hookSpecificOutput?.decision, i3: i3.stdout, latest: latestArchive()?.outcome }, 'block,block,{}');
    resetDemo();

    // Round J：EXP 已改但校验未通过 → block 附错误；修复后放行
    runHook(HOOK_START, { session_id: 'sess-J', prompt: 'invalid exp' });
    fs.appendFileSync(path.join(repo, 'src', 'demo.c'), '// J\n', 'utf8');
    const rNewJ = cli(['new', 'half-baked', '--title', '未填写条目', '--category', 'build', '--tags', 'x']);
    const jFile = (/EXP-\d{4,}-[a-z0-9-]+\.md/.exec(rNewJ.stdout) || [''])[0];
    const stopJ1 = runHook(HOOK_STOP, { session_id: 'sess-J', stop_hook_active: false });
    check('31 EXP 有改动但校验未通过 → block 并附校验错误（outcome=blocked-invalid）', stopJ1.json?.hookSpecificOutput?.decision === 'block' && /校验未通过/.test(stopJ1.json?.hookSpecificOutput?.reason || '') && /未填写/.test(stopJ1.json?.hookSpecificOutput?.reason || '') && latestArchive()?.outcome === 'blocked-invalid', stopJ1.json, 'blocked-invalid');
    fillEntry(jFile);
    cli(['index']);
    const stopJ2 = runHook(HOOK_STOP, { session_id: 'sess-J', stop_hook_active: false });
    check('32 修复条目后放行（outcome=updated）', stopJ2.status === 0 && stopJ2.stdout === '{}' && latestArchive()?.outcome === 'updated', { out: stopJ2.stdout, latest: latestArchive()?.outcome }, '{}');
    resetDemo();

    // ---------- 3. sessionStart ----------
    const ss = runHook(HOOK_SESSION, { hook_event_name: 'SessionStart', session_id: 'sess-S', cwd: repo });
    const ssOut = ss.json?.hookSpecificOutput;
    check('33 sessionStart 注入 additionalContext（含近期 EXPERIENCE 条目与提醒）', ss.status === 0 && ssOut?.hookEventName === 'SessionStart' && /experience-capture/.test(ssOut?.additionalContext || '') && /EXP-0001/.test(ssOut?.additionalContext || '') && /近期经验/.test(ssOut?.additionalContext || ''), ssOut?.additionalContext?.slice(0, 120), 'additionalContext');
    const idxFile = path.join(expDir, 'INDEX.md');
    const idxBackup = fs.readFileSync(idxFile, 'utf8');
    fs.unlinkSync(idxFile);
    const ssMissing = runHook(HOOK_SESSION, {});
    check('34 sessionStart 缺 INDEX 时优雅降级（exit 0，仍含收口提醒）', ssMissing.status === 0 && /experience-capture/.test(ssMissing.json?.hookSpecificOutput?.additionalContext || ''), ssMissing.json, 'graceful');
    fs.writeFileSync(idxFile, idxBackup, 'utf8');

    // ---------- 4. 仓库配置守卫（真实仓库根） ----------
    const hookCfg = JSON.parse(fs.readFileSync(path.join(ROOT, '.github', 'hooks', 'ai-experience.json'), 'utf8'));
    const hookCommands = ['sessionStart', 'userPromptSubmitted', 'agentStop'].flatMap((ev) => (hookCfg.hooks?.[ev] || []).map((e) => e.command));
    check('35 .github/hooks/ai-experience.json 合法且引用脚本存在', hookCfg.version === 1 && hookCommands.length === 3 && hookCommands.every((c) => /^node /.test(c) && fs.existsSync(path.join(ROOT, c.replace(/^node\s+/, '')))), hookCommands, '3 existing scripts');

    const copilotInstr = fs.readFileSync(path.join(ROOT, '.github', 'copilot-instructions.md'), 'utf8');
    check('36 常驻指令 .github/copilot-instructions.md 含每轮收口与工作流链接', copilotInstr.includes('每轮收口') && copilotInstr.includes('docs/dev/ai-workflow.md') && copilotInstr.includes('docs/dev/experience/INDEX.md'), copilotInstr.length, 'content');

    const instrDir = path.join(ROOT, '.github', 'instructions');
    const instrFiles = fs.readdirSync(instrDir).filter((f) => f.endsWith('.instructions.md')).sort();
    const instrOk = instrFiles.length >= 5 && instrFiles.every((f) => {
      const fm = core.parseFrontmatter(fs.readFileSync(path.join(instrDir, f), 'utf8'));
      return !fm.error && !!fm.data.description && !!fm.data.applyTo;
    });
    check('37 路径级 instructions 5 份且含 description + applyTo', instrOk, instrFiles, '5 files');
    check('38 instructions 覆盖 5 个领域', ['build-engine', 'clangd-tools', 'docs-release', 'tests-ci', 'agent-api'].every((n) => instrFiles.includes(`${n}.instructions.md`)), instrFiles, '5 domains');

    const skillsDir = path.join(ROOT, '.github', 'skills');
    const skillNames = fs.readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    const skillOk = ['cb-porting', 'experience-capture', 'release-workflow', 'root-cause-triage'].every((n) => skillNames.includes(n)) && skillNames.every((n) => {
      const p = path.join(skillsDir, n, 'SKILL.md');
      if (!fs.existsSync(p)) return false;
      const fm = core.parseFrontmatter(fs.readFileSync(p, 'utf8'));
      return !fm.error && fm.data.name === n && !!fm.data.description;
    });
    check('39 .github/skills 4 个 Skill 且 name 与目录一致', skillOk, skillNames, '4 skills');

    const promptDir = path.join(ROOT, '.github', 'prompts');
    const promptFiles = fs.readdirSync(promptDir).filter((f) => f.endsWith('.prompt.md')).sort();
    const promptOk = ['port-cb.prompt.md', 'release.prompt.md', 'retro.prompt.md', 'triage-ci.prompt.md'].every((n) => promptFiles.includes(n)) && promptFiles.every((f) => {
      const fm = core.parseFrontmatter(fs.readFileSync(path.join(promptDir, f), 'utf8'));
      return !fm.error && !!fm.data.description;
    });
    check('40 .github/prompts 4 个 Prompt 且 frontmatter 含 description', promptOk, promptFiles, '4 prompts');

    const agentDir = path.join(ROOT, '.github', 'agents');
    const agentFiles = fs.readdirSync(agentDir).filter((f) => f.endsWith('.agent.md')).sort();
    const agentOk = ['code-review.agent.md', 'experience-curator.agent.md', 'test-triage.agent.md'].every((n) => agentFiles.includes(n)) && agentFiles.every((f) => {
      const fm = core.parseFrontmatter(fs.readFileSync(path.join(agentDir, f), 'utf8'));
      return !fm.error && !!fm.data.description;
    });
    check('41 .github/agents 3 个 Agent 且 frontmatter 含 description', agentOk, agentFiles, '3 agents');

    // .github/**/*.md 隐私扫描（与 D6 同款规则）
    const mdFiles = [];
    (function walk(dir) {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (ent.name.endsWith('.md')) mdFiles.push(p);
      }
    })(path.join(ROOT, '.github'));
    const privacyHits = [];
    for (const f of mdFiles) {
      const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        for (const { re, hint } of core.PRIVACY_DENY) {
          if (re.test(lines[i])) privacyHits.push(`${path.relative(ROOT, f)}:${i + 1} (${hint})`);
        }
      }
    }
    check('42 .github/**/*.md 无敏感标识', privacyHits.length === 0, privacyHits.slice(0, 5), 'none');

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    check('43 package.json 声明 ai:experience 脚本', pkg.scripts?.['ai:experience'] === 'node tools/ai/experience.js' && pkg.scripts?.['ai:experience:check'] === 'node tools/ai/experience.js check', { a: pkg.scripts?.['ai:experience'], b: pkg.scripts?.['ai:experience:check'] }, 'scripts');
    const settings = JSON.parse(fs.readFileSync(path.join(ROOT, '.vscode', 'settings.json'), 'utf8'));
    check('44 .vscode/settings.json 固定 chat.useHooks=true', settings['chat.useHooks'] === true, settings['chat.useHooks'], true);
    const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
    const vscodeignore = fs.readFileSync(path.join(ROOT, '.vscodeignore'), 'utf8');
    check('45 归档仅本机（.gitignore 含 .cb-tools/）且 VSIX 排除 .github/** 与 tools/**', gitignore.includes('.cb-tools/') && vscodeignore.includes('.github/**') && vscodeignore.includes('tools/**'), { gitignore: gitignore.includes('.cb-tools/'), vscodeignore: vscodeignore.includes('.github/**') && vscodeignore.includes('tools/**') }, true);

    // 真实仓库经验库 check（不设 AI_EXPERIENCE_ROOT）
    const realEnv = { ...process.env };
    delete realEnv.AI_EXPERIENCE_ROOT;
    delete realEnv.AI_EXPERIENCE_STATE_DIR;
    const realCheck = spawnSync(process.execPath, [CLI, 'check'], { cwd: ROOT, encoding: 'utf8', env: realEnv, windowsHide: true, timeout: 30000 });
    check('46 真实仓库 docs/dev/experience 校验通过（种子条目 + INDEX）', realCheck.status === 0 && /OK/.test(realCheck.stdout), realCheck.stdout + realCheck.stderr, 'OK');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  if (fail) for (const f of failedNames) console.log('FAIL ' + f);
  console.log(`AI 开发工作流（经验库 + hooks）: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
}

try {
  main();
} catch (e) {
  console.error('测试异常:', e);
  process.exit(2);
}
