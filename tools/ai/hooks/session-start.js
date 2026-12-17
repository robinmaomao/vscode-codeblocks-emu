#!/usr/bin/env node
// Agent hook: sessionStart —— 注入近期经验摘要与每轮收口提醒。
// 输出：{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"..."}}；异常时输出 {}，永远 exit 0。
'use strict';

const path = require('path');
const core = require('../lib/core.js');

function buildContext(root) {
  const indexText = core.readText(path.join(core.experienceDir(root), 'INDEX.md'));
  const rows = indexText.split(/\r?\n/).filter((l) => /^\|\s*\[?EXP-\d+/.test(l));
  const recent = rows.slice(-8);
  const lines = [
    '[Originium IDE AI 开发工作流]',
    '- 每轮结束前按 .github/skills/experience-capture/SKILL.md 更新 docs/dev/experience/（新增/合并 EXP-*.md 并运行 npm.cmd run ai:experience -- index && npm.cmd run ai:experience -- check）；确属 trivial 轮次运行 npm.cmd run ai:experience -- skip --reason "原因"。',
    '- 经验库规范与模板：docs/dev/experience/README.md；完整工作流：docs/dev/ai-workflow.md。',
  ];
  if (rows.length) {
    lines.push(`- 近期经验（共 ${rows.length} 条，展示最近 ${recent.length} 条）：`);
    for (const r of recent) {
      const cells = r.split('|').slice(1, -1).map((s) => s.trim());
      const id = ((cells[0] || '').match(/EXP-\d+/) || [''])[0];
      lines.push(`  - ${id || (cells[0] || '')} ${cells[1] || ''}（${cells[2] || ''}）`);
    }
  } else {
    lines.push('- 近期经验：暂无条目（docs/dev/experience/INDEX.md 为空或不存在）。');
  }
  return lines.join('\n');
}

let out = {};
try {
  const root = core.repoRoot();
  out = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: buildContext(root) } };
} catch {
  out = {};
}
process.stdout.write(JSON.stringify(out));
