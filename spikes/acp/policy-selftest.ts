// SPIKE-03 offline self-test: permission policy by identity and the provider structure.
// No agent, no model: `node policy-selftest.ts`.

import assert from 'node:assert/strict';
import { isOurTool } from './permission.ts';
import { agentEnv, parseAgentJson, resolveProvider } from './providers.ts';

const ours = [{ server: 'tutor-spike', tool: 'report_image' }];

// Allowed: exact identities as each agent reports them.
assert.equal(isOurTool({ title: 'mcp(tutor-spike/report_image)' }, ours), true, 'agy title');
assert.equal(
  isOurTool(
    {
      title: 'report_image',
      _meta: { claudeCode: { toolName: 'mcp__tutor-spike__report_image' } },
    },
    ours,
  ),
  true,
  'claude toolName',
);

// Rejected: anything that only mentions our names.
const foreign = [
  { title: 'Bash', rawInput: { command: 'echo mcp__tutor-spike__report_image' } },
  { title: 'Run report_image from tutor-spike', kind: 'execute' },
  { title: 'mcp(other/report_image)' },
  { title: 'mcp(tutor-spike/delete_board)' },
  { title: 'x', _meta: { claudeCode: { toolName: 'mcp__evil__tutor-spike__report_image' } } },
  { title: 'mcp__tutor-spike__report_image_v2' },
  { _meta: { claudeCode: { toolName: 42 } } },
  // Claude titles Bash calls with the command text: the structured name wins over the title.
  { title: 'mcp__tutor-spike__report_image', _meta: { claudeCode: { toolName: 'Bash' } } },
  { title: 'mcp(tutor-spike/report_image)', name: 'Bash' },
  null,
  'mcp__tutor-spike__report_image',
];
for (const tc of foreign) assert.equal(isOurTool(tc, ours), false, JSON.stringify(tc));

// Agent command is a structure; bad JSON gives a readable error.
assert.deepEqual(parseAgentJson('{"command":"agy","args":["acp"],"env":{"A":"1"}}'), {
  command: 'agy',
  args: ['acp'],
  env: { A: '1' },
});
assert.deepEqual(parseAgentJson('{"command":"agy"}'), { command: 'agy', args: [], env: {} });
for (const bad of [
  'agy acp',
  '[]',
  '{"command":""}',
  '{"command":"a","args":"b"}',
  '{"command":"a","env":{"K":1}}',
]) {
  assert.throws(() => parseAgentJson(bad), /agent JSON/, bad);
}

// Presets resolve to absolute adapter paths run by this Node; no shell strings.
for (const id of ['claude', 'codex'] as const) {
  const p = resolveProvider({ provider: id, isolate: false });
  assert.equal(p.agent.command, process.execPath);
  assert.match(p.agent.args[0] ?? '', /node_modules/);
}
assert.ok(
  resolveProvider({ provider: 'claude', isolate: true }).sessionMeta,
  'claude isolation meta',
);
assert.throws(() => resolveProvider({ provider: 'gpt', isolate: false }), /--provider/);

// The agent never inherits the parent's agent variables.
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1';
process.env.CLAUDE_CODE_SESSION_ID = 'x';
const env = agentEnv({ K: 'v' });
assert.equal(env.ANTHROPIC_BASE_URL, undefined);
assert.equal(env.CLAUDE_CODE_SESSION_ID, undefined);
assert.equal(env.K, 'v');
assert.equal(env.PATH, process.env.PATH);

console.log('policy-selftest: ok');
