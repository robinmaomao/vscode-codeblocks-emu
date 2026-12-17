#!/usr/bin/env node
// Agent hook: userPromptSubmitted（VS Code 内部事件 UserPromptSubmit）—— 记录本轮基线，供 agentStop 判定。
// 基线：prompt 摘要、git HEAD/status、docs/dev/experience/EXP-*.md 逐文件哈希快照、blockedCount=0。
// 输出：{}；任何异常都不影响对话（exit 0）。
'use strict';

const path = require('path');
const core = require('../lib/core.js');

try {
  const input = core.readHookInput();
  const root = core.repoRoot();
  const state = core.stateDir(root);
  const sessionId = String(input.session_id || input.sessionId || `session-${Date.now()}`);
  const key = core.sessionKey(sessionId);
  const status = core.gitStatus(root);
  const record = {
    sessionId,
    startedAt: new Date().toISOString(),
    promptDigest: String(input.prompt || '').slice(0, 500),
    cwd: String(input.cwd || root),
    gitHead: core.gitHead(root),
    statusOk: status.ok,
    statusFiles: status.files,
    expFiles: core.expFileHashes(root),
    blockedCount: 0,
  };
  core.writeText(path.join(state, 'state', `${key}.json`), JSON.stringify(record, null, 2) + '\n');
  core.writeText(path.join(state, 'current.json'), JSON.stringify({ sessionId, updatedAt: new Date().toISOString() }, null, 2) + '\n');
} catch { /* 永远放行 */ }
process.stdout.write('{}');
