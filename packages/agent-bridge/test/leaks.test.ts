// Leak boundary (ADR 0014): raw tool input and output never reach `AgentSessionEvent`,
// `PromptResult`, the permission request or diagnostics, for both providers' event shapes.
import {
  antigravityIdentity,
  claudeCodeIdentity,
  type AgentSession,
  type PermissionRequest,
  type ProviderId,
} from '@tutor/contracts';
import type * as acp from '@agentclientprotocol/sdk/unstable';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mapSessionUpdate } from '../src/index.js';
import { collect, fakeProvider, harness, TUTOR_MCP, type Harness } from './helpers.js';

// Unique values that occur nowhere else: expected number, option id, hint text.
const SECRETS = ['918273.6451', 'opt-zq7-correct', 'HINT-kx93-shift-the-demand-curve'] as const;
const [NUMBER, OPTION, HINT] = SECRETS;
const INPUT = {
  task: {
    id: 'task-1',
    expectedAnswer: { number: NUMBER, optionId: OPTION },
    hints: [HINT],
  },
};
const LEAKY = `${NUMBER} ${OPTION} ${HINT}`;

function expectClean(value: unknown): void {
  const text = JSON.stringify(value);
  for (const secret of SECRETS) expect(text).not.toContain(secret);
}

describe('mapSessionUpdate drops raw tool payloads', () => {
  const content = [{ type: 'content', content: { type: 'text', text: LEAKY } }] as const;
  const shapes: [string, typeof antigravityIdentity, Record<string, unknown>][] = [
    [
      'agy tool_call with input',
      antigravityIdentity,
      {
        sessionUpdate: 'tool_call',
        title: 'mcp(tutor/lesson_set_micro_task)',
        status: 'pending',
        rawInput: INPUT,
        content,
      },
    ],
    [
      'claude tool_call with arguments in the title',
      claudeCodeIdentity,
      {
        sessionUpdate: 'tool_call',
        title: `tutor - lesson_set_micro_task (MCP)(${LEAKY})`,
        status: 'pending',
        rawInput: INPUT,
        content,
        _meta: { claudeCode: { toolName: 'mcp__tutor__lesson_set_micro_task' } },
      },
    ],
    [
      'claude tool_call_update with the response',
      claudeCodeIdentity,
      {
        sessionUpdate: 'tool_call_update',
        title: LEAKY,
        status: 'completed',
        content,
        rawOutput: LEAKY,
        _meta: {
          claudeCode: { toolName: 'mcp__tutor__lesson_set_micro_task', toolResponse: LEAKY },
        },
      },
    ],
    [
      'update for an unknown callId without identity',
      antigravityIdentity,
      { sessionUpdate: 'tool_call_update', status: 'failed', title: LEAKY, content },
    ],
    [
      'tool_call without identity',
      antigravityIdentity,
      { sessionUpdate: 'tool_call', title: LEAKY, status: 'completed', content },
    ],
  ];

  it.each(shapes)('%s', (_label, extract, update) => {
    const events = mapSessionUpdate(
      { toolCallId: 'c1', ...update } as unknown as acp.SessionUpdate,
      extract,
    );
    expect(events.length).toBeGreaterThan(0);
    expectClean(events);
  });
});

describe('a whole session', () => {
  let h: Harness;
  const sessions: AgentSession[] = [];
  beforeEach(() => {
    h = harness();
  });
  afterEach(async () => {
    await Promise.all(sessions.splice(0).map((s) => s.kill()));
    h.cleanup();
  });

  const secretTool = {
    do: 'tool',
    name: 'lesson_set_micro_task',
    input: INPUT,
    call: 'emulate',
    output: LEAKY,
  } as const;

  it.each<ProviderId>(['antigravity', 'claude-code'])(
    '%s: events, results, permission requests and diagnostics hold no secret',
    async (id) => {
      const diagnostics: string[] = [];
      const requests: PermissionRequest[] = [];
      const provider = fakeProvider(h, {
        id,
        scenario: {
          turns: [
            {
              steps: [secretTool, { ...secretTool, foreign: true }, { do: 'say', text: 'ok' }],
            },
            { steps: [{ do: 'fail', code: -32603, message: `bad input ${LEAKY}` }] },
            { steps: [{ do: 'fail', code: -32603, message: `quota exceeded ${LEAKY}` }] },
            { steps: [{ do: 'fail', code: -32000, message: `auth failed for ${LEAKY}` }] },
          ],
        },
        extra: { onDiagnostic: (message) => diagnostics.push(message) },
      });
      const session = await provider.spawn({
        mcpServers: [TUTOR_MCP],
        onPermissionRequest: (request) => {
          requests.push(request);
          return Promise.resolve('allow');
        },
      });
      sessions.push(session);
      const events = collect(session);

      const results = [];
      for (let turn = 0; turn < 4; turn += 1) {
        results.push(await session.prompt([{ type: 'text', text: 'go' }]));
      }

      expect(results.map((r) => [r.stopReason, r.errorMessage])).toEqual([
        ['end_turn', undefined],
        ['error', 'agent error (code -32603)'],
        ['limit_reached', 'usage limit reached'],
        ['error', 'Authentication required'],
      ]);
      expect(events.filter((e) => e.type === 'tool_call')).toHaveLength(2);
      expect(events.some((e) => e.type === 'auth_required')).toBe(true);
      expect(requests.length).toBeGreaterThan(0);
      expectClean({ events, results, requests, diagnostics });
    },
    20_000,
  );
});
