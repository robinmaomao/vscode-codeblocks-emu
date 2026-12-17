#!/usr/bin/env node
// Agent hook: agentStop（VS Code 内部事件 Stop）—— 归档本轮；若本轮改了仓库文件但未新增/更新
// docs/dev/experience/EXP-*.md，则返回 decision=block 强制补写经验条目（同一轮最多阻断 MAX_BLOCKS 次）。
// 输出：{"hookSpecificOutput":{"hookEventName":"Stop","decision":"block","reason":"..."}} 或 {}；永远 exit 0。
'use strict';

const fs = require('fs');
const path = require('path');
const core = require('../lib/core.js');

const MAX_BLOCKS = 2;

function block(reason) {
  return { hookSpecificOutput: { hookEventName: 'Stop', decision: 'block', reason } };
}

function run() {
  const input = core.readHookInput();
  const root = core.repoRoot();
  const state = core.stateDir(root);
  const sessionId = String(input.session_id || input.sessionId || '');
  const key = core.sessionKey(sessionId || 'unknown');
  const stopHookActive = input.stop_hook_active === true || input.stopHookActive === true;

  // 1) 显式禁用：环境变量或 <state>/disabled 文件
  if (process.env.AI_EXPERIENCE_HOOKS === 'off' || fs.existsSync(path.join(state, 'disabled'))) return {};

  const baselineFile = path.join(state, 'state', `${key}.json`);
  const baseline = core.readJson(baselineFile);
  const expNow = core.expFileHashes(root);
  const status = core.gitStatus(root);
  const business = status.ok ? status.files.filter((f) => core.isBusinessFile(f)) : [];
  const expUpdated = baseline ? core.hasExpUpdate(baseline.expFiles || {}, expNow) : false;
  const check = expUpdated ? core.checkAll(root) : { ok: true, errors: [] };
  const info = { sessionId, input, business, expUpdated, validationOk: check.ok, validationErrors: check.errors };

  // 2) 无 baseline（userPromptSubmitted 未触发/首次）：以当前状态初始化并放行，避免误伤
  if (!baseline) {
    try {
      const now = {
        sessionId,
        startedAt: new Date().toISOString(),
        promptDigest: '',
        expFiles: expNow,
        blockedCount: 0,
        note: 'no-baseline',
      };
      core.writeText(baselineFile, JSON.stringify(now, null, 2) + '\n');
    } catch { /* ignore */ }
    core.archiveRound(root, state, { ...info, outcome: 'no-baseline' });
    return {};
  }

  // 3) 本轮已被上一次 block 强制续写：放行，防止死循环（VS Code 另有 8 次连续 block 兜底）
  if (stopHookActive) {
    core.archiveRound(root, state, { ...info, outcome: 'stop-hook-active' });
    return {};
  }

  // 4) skip 标记（本轮确属 trivial 改动）
  const skipFile = path.join(state, 'skip.json');
  const skip = core.readJson(skipFile);
  if (skip && (skip.sessionId === null || skip.sessionId === undefined || skip.sessionId === sessionId)) {
    try { fs.unlinkSync(skipFile); } catch { /* ignore */ }
    core.archiveRound(root, state, { ...info, outcome: 'skipped', skipReason: skip.reason || '' });
    return {};
  }

  // 5) 无 git / 无业务改动：只归档，不阻断
  if (!status.ok) {
    core.archiveRound(root, state, { ...info, outcome: 'no-git' });
    return {};
  }
  if (business.length === 0) {
    core.archiveRound(root, state, { ...info, outcome: 'no-change' });
    return {};
  }

  // 6) 经验条目已新增/修改且校验通过
  if (expUpdated && check.ok) {
    core.archiveRound(root, state, { ...info, outcome: 'updated' });
    return {};
  }

  // 7) 需要阻断：同一轮最多 MAX_BLOCKS 次
  const blockedCount = Number(baseline.blockedCount || 0);
  if (blockedCount >= MAX_BLOCKS) {
    core.archiveRound(root, state, { ...info, outcome: 'max-blocks' });
    return {};
  }
  baseline.blockedCount = blockedCount + 1;
  baseline.lastBlockedAt = new Date().toISOString();
  try { core.writeText(baselineFile, JSON.stringify(baseline, null, 2) + '\n'); } catch { /* ignore */ }

  const list = business.slice(0, 8).join(', ') + (business.length > 8 ? ` 等 ${business.length} 个` : '');
  if (expUpdated && !check.ok) {
    core.archiveRound(root, state, { ...info, outcome: 'blocked-invalid' });
    const detail = check.errors.slice(0, 12).map((e) => `- ${e}`).join('\n');
    return block([
      'docs/dev/experience 校验未通过，请修复后重新结束本轮：',
      detail,
      '修复后运行：npm.cmd run ai:experience -- index && npm.cmd run ai:experience -- check',
      `（同一轮最多阻断 ${MAX_BLOCKS} 次，之后自动放行）`,
    ].join('\n'));
  }

  core.archiveRound(root, state, { ...info, outcome: 'blocked' });
  return block([
    `本轮修改了仓库文件（${list}），但未新增或更新 docs/dev/experience/EXP-*.md。`,
    '请按 .github/skills/experience-capture/SKILL.md 收口：',
    '1) npm.cmd run ai:experience -- new <slug> --title "..." --category <build|clangd|project-io|ui|debug|tests-ci|release|workflow>',
    '2) 填写六段内容（## 现象 / ## 根因 / ## 修复 / ## 验证 / ## 可复用规则 / ## 相关）并脱敏（不要写真实工程名/宏名/个人目录）',
    '3) npm.cmd run ai:experience -- index && npm.cmd run ai:experience -- check',
    '若本轮确属 trivial 改动（无需沉淀），运行：npm.cmd run ai:experience -- skip --reason "原因"',
    `（同一轮最多阻断 ${MAX_BLOCKS} 次，之后自动放行）`,
  ].join('\n'));
}

let out = {};
try {
  out = run();
} catch {
  out = {};
}
process.stdout.write(JSON.stringify(out));
