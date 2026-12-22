// Integration: AcpAgentProvider/AcpAgentSession against the fake ACP agent (real child
// process, real NDJSON over stdio). No real agent CLI and no model are involved.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentSessionEvent, type AgentSession } from '@tutor/contracts';
import { AgentBridgeError, sessionEventStream } from '../src/index.js';
import {
  collect,
  fakeProvider,
  harness,
  isAlive,
  permissionLog,
  PNG_1X1,
  TUTOR_MCP,
  waitFor,
  type Harness,
} from './helpers.js';

let h: Harness;
const sessions: AgentSession[] = [];
beforeEach(() => {
  h = harness();
});
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.kill()));
  h.cleanup();
});

async function treePids(): Promise<{ agent: number; grandchild: number }> {
  await waitFor(() => byEvent('pids').length > 0);
  const [entry] = byEvent('pids');
  return { agent: entry?.agent as number, grandchild: entry?.grandchild as number };
}

function byEvent(name: string): Record<string, unknown>[] {
  return h.records().filter((r) => r.event === name);
}

async function expectBridgeError(
  promise: Promise<unknown>,
  kind: AgentBridgeError['kind'],
): Promise<AgentBridgeError> {
  const error = await promise.then(
    () => {
      throw new Error('expected the promise to reject');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AgentBridgeError);
  expect((error as AgentBridgeError).kind).toBe(kind);
  return error as AgentBridgeError;
}

describe('chat turn (agy identity)', () => {
  it('streams text, thoughts, tool calls and usage; allows only our tool', async () => {
    const perms = permissionLog();
    const provider = fakeProvider(h, { scenario: 'chat' });
    const session = await provider.spawn({
      mcpServers: [TUTOR_MCP],
      onPermissionRequest: perms.handler,
    });
    sessions.push(session);
    const events = collect(session);

    const result = await session.prompt([
      { type: 'text', text: 'Check my answer' },
      { type: 'image', mimeType: 'image/png', data: PNG_1X1 },
    ]);

    expect(result).toEqual({
      stopReason: 'end_turn',
      usage: {
        inputTokens: 120,
        outputTokens: 30,
        thoughtTokens: 5,
        cachedReadTokens: 100,
        totalTokens: 155,
      },
    });
    // Every event is a valid contract event.
    for (const e of events) expect(AgentSessionEvent.safeParse(e).success).toBe(true);
    expect(events).toEqual([
      { type: 'thought_delta', text: 'Plan the answer.' },
      { type: 'text_delta', text: 'Hello, ' },
      {
        type: 'tool_call',
        callId: 'call-ours',
        identity: { serverName: 'tutor', toolName: 'board_add_text' },
        title: 'mcp(tutor/board_add_text)',
      },
      { type: 'tool_call_update', callId: 'call-ours', status: 'pending' },
      { type: 'tool_call_update', callId: 'call-ours', status: 'in_progress' },
      { type: 'tool_call_update', callId: 'call-ours', status: 'completed', detail: 'ok' },
      {
        type: 'tool_call',
        callId: 'call-foreign',
        identity: { serverName: 'other-server', toolName: 'board_add_text' },
        title: 'mcp(other-server/board_add_text)',
      },
      { type: 'tool_call_update', callId: 'call-foreign', status: 'pending' },
      {
        type: 'tool_call_update',
        callId: 'call-foreign',
        status: 'failed',
        detail: 'user denied permission',
      },
      { type: 'usage_update', context: { used: 3700, size: 1_000_000 } },
      { type: 'session_info', title: 'Fake lesson' },
      { type: 'text_delta', text: 'world.' },
    ]);

    // The host handler is asked only about tools of a server we started.
    expect(perms.calls).toHaveLength(1);
    expect(perms.calls[0]).toMatchObject({
      identity: { serverName: 'tutor', toolName: 'board_add_text' },
      options: ['allow', 'deny'],
    });
    expect(byEvent('permission').map((r) => r.outcome)).toEqual([
      { outcome: 'selected', optionId: 'allow' },
      { outcome: 'selected', optionId: 'reject' },
    ]);

    // The agent got text + PNG image blocks.
    expect(byEvent('prompt')[0]?.blocks).toEqual([
      { type: 'text', text: 'Check my answer' },
      { type: 'image', mimeType: 'image/png', dataLength: PNG_1X1.length },
    ]);
  });

  it('starts the agent safely: no fs/terminal, our MCP over stdio, filtered env, effort', async () => {
    const provider = fakeProvider(h, { scenario: 'chat' });
    const session = await provider.spawn({
      mcpServers: [TUTOR_MCP],
      onPermissionRequest: () => Promise.resolve('deny'),
    });
    sessions.push(session);

    const [init] = byEvent('initialize');
    expect(init?.params).toMatchObject({
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    const envNames = init?.envNames as string[];
    expect(envNames).toContain('FAKE_PROVIDER_VAR');
    expect(envNames).not.toContain('ANTHROPIC_BASE_URL');
    expect(envNames).not.toContain('CLAUDE_CODE_X');

    const [created] = byEvent('session/new');
    expect(created?.params).toEqual({
      cwd: h.dir,
      mcpServers: [
        {
          name: 'tutor',
          command: 'node',
          args: ['tutor-mcp.js'],
          env: [{ name: 'TUTOR_IPC', value: 'pipe-1' }],
        },
      ],
    });
    // agy already starts in `default`: no mode switch. Effort from config (default `low`).
    expect(byEvent('set_mode')).toEqual([]);
    expect(byEvent('set_config_option')[0]?.params).toMatchObject({
      sessionId: 'fake-session-1',
      configId: 'thought_level',
      value: 'low',
    });
    expect(session.capabilities).toMatchObject({ imagePrompts: true, mcp: { http: false } });
  });

  it('denies when the host handler throws', async () => {
    const provider = fakeProvider(h, { scenario: 'chat' });
    const session = await provider.spawn({
      mcpServers: [TUTOR_MCP],
      onPermissionRequest: () => Promise.reject(new Error('host crashed')),
    });
    sessions.push(session);
    await session.prompt([{ type: 'text', text: 'hi' }]);
    expect(byEvent('permission').map((r) => r.outcome)).toEqual([
      { outcome: 'selected', optionId: 'reject' },
      { outcome: 'selected', optionId: 'reject' },
    ]);
  });

  it('rejects a second turn while one is running, and invalid prompts', async () => {
    const provider = fakeProvider(h, { scenario: 'cancel' });
    const session = await provider.spawn({
      mcpServers: [TUTOR_MCP],
      onPermissionRequest: () => Promise.resolve('deny'),
    });
    sessions.push(session);
    const events = collect(session);
    const first = session.prompt([{ type: 'text', text: 'one' }]);
    await waitFor(() => events.some((e) => e.type === 'text_delta'));
    await expect(session.prompt([{ type: 'text', text: 'two' }])).rejects.toThrow(/in progress/);
    await expect(session.prompt([])).rejects.toThrow(TypeError);
    await session.cancel();
    expect((await first).stopReason).toBe('cancelled');
  });
});

describe('Claude Code profile', () => {
  it('switches auto -> default, sends isolation _meta, ignores spoofed titles', async () => {
    const perms = permissionLog();
    const provider = fakeProvider(h, { scenario: 'auto-mode', id: 'claude-code' });
    const session = await provider.spawn({
      mcpServers: [TUTOR_MCP],
      onPermissionRequest: perms.handler,
    });
    sessions.push(session);
    const events = collect(session);

    expect(byEvent('session/new')[0]?.params).toMatchObject({
      _meta: {
        claudeCode: {
          options: {
            settingSources: [],
            strictMcpConfig: true,
            tools: [],
            skills: [],
            persistSession: false,
          },
        },
      },
    });
    expect(byEvent('set_mode').map((r) => r.params)).toEqual([
      { sessionId: 'fake-session-1', modeId: 'default' },
    ]);
    expect(byEvent('set_config_option')[0]?.params).toMatchObject({ configId: 'effort' });

    const result = await session.prompt([{ type: 'text', text: 'hi' }]);
    expect(result.stopReason).toBe('end_turn');
    // Our tool by `_meta.claudeCode.toolName`; the Bash call titled like our tool is denied
    // without asking the host; `allow_always` is never chosen.
    expect(byEvent('permission').map((r) => r.outcome)).toEqual([
      { outcome: 'selected', optionId: 'allow' },
      { outcome: 'selected', optionId: 'reject' },
    ]);
    expect(perms.calls).toHaveLength(1);
    const toolCalls = events.filter((e) => e.type === 'tool_call');
    expect(toolCalls.map((e) => e.identity)).toEqual([
      { serverName: 'tutor', toolName: 'board_add_text' },
      null,
    ]);
  });

  it('fails closed when the agent has no default mode', async () => {
    const provider = fakeProvider(h, { scenario: 'no-default-mode', id: 'claude-code' });
    await expectBridgeError(
      provider.spawn({
        mcpServers: [TUTOR_MCP],
        onPermissionRequest: () => Promise.resolve('allow'),
      }),
      'policy_unsupported',
    );
  });

  it('fails closed when the agent does not report modes', async () => {
    const provider = fakeProvider(h, { scenario: 'no-modes', id: 'claude-code' });
    await expectBridgeError(
      provider.spawn({
        mcpServers: [TUTOR_MCP],
        onPermissionRequest: () => Promise.resolve('allow'),
      }),
      'policy_unsupported',
    );
  });

  it('retries session/new on -32603 org_config_required_unavailable', async () => {
    const provider = fakeProvider(h, {
      scenario: 'org-retry',
      id: 'claude-code',
      extra: { sessionNewRetry: { attempts: 5, delayMs: 10 } },
    });
    const session = await provider.spawn({
      mcpServers: [TUTOR_MCP],
      onPermissionRequest: () => Promise.resolve('deny'),
    });
    sessions.push(session);
    expect(byEvent('session/new').map((r) => r.attempt)).toEqual([1, 2, 3]);
  });
});

describe('start-up failures', () => {
  it('maps -32000 on session/new to auth required', async () => {
    const loginCommand = { command: 'agy', args: ['acp', '--login'] };
    const provider = fakeProvider(h, { scenario: 'auth', extra: { loginCommand } });
    const error = await expectBridgeError(
      provider.spawn({ mcpServers: [], onPermissionRequest: () => Promise.resolve('deny') }),
      'auth_required',
    );
    expect(error.auth).toEqual({
      status: 'required',
      reason: 'Authentication required',
      onboarding: 'login',
      loginCommand,
    });
    expect(await provider.getAuthStatus()).toMatchObject({ status: 'required' });
  });

  it('reports ok auth status without a prompt', async () => {
    const provider = fakeProvider(h, { scenario: 'chat' });
    expect(await provider.getAuthStatus()).toEqual({ status: 'ok' });
    expect(byEvent('prompt')).toEqual([]);
  });

  it('reports a missing CLI', async () => {
    const provider = fakeProvider(h, { scenario: 'chat', command: 'tutor-no-such-agent-cli' });
    const error = await expectBridgeError(
      provider.spawn({ mcpServers: [], onPermissionRequest: () => Promise.resolve('deny') }),
      'cli_missing',
    );
    expect(error.message).toContain('tutor-no-such-agent-cli');
    expect(error.message).toContain('PATH');
    // Detected before spawning: the agent never ran.
    expect(byEvent('initialize')).toEqual([]);
    expect(await provider.getAuthStatus()).toMatchObject({
      status: 'unavailable',
      onboarding: 'other',
    });
  });

  it('times out a hanging initialize and kills the agent', async () => {
    const provider = fakeProvider(h, { scenario: 'init-hang', timeouts: { initializeMs: 1000 } });
    await expectBridgeError(
      provider.spawn({ mcpServers: [], onPermissionRequest: () => Promise.resolve('deny') }),
      'timeout',
    );
  });

  it('refuses HTTP MCP when the agent does not declare it', async () => {
    const provider = fakeProvider(h, { scenario: 'chat' });
    await expectBridgeError(
      provider.spawn({
        mcpServers: [{ name: 'tutor', transport: 'http', url: 'http://127.0.0.1:4000/mcp' }],
        onPermissionRequest: () => Promise.resolve('deny'),
      }),
      'policy_unsupported',
    );
  });
});

describe('turn lifecycle', () => {
  it('cancel() ends the turn with cancelled and usage', async () => {
    const provider = fakeProvider(h, { scenario: 'cancel' });
    const session = await provider.spawn({
      mcpServers: [],
      onPermissionRequest: () => Promise.resolve('deny'),
    });
    sessions.push(session);
    const events = collect(session);
    const turn = session.prompt([{ type: 'text', text: 'long question' }]);
    await waitFor(() => events.some((e) => e.type === 'text_delta'));
    await session.cancel();
    const result = await turn;
    expect(result.stopReason).toBe('cancelled');
    expect(result.usage?.totalTokens).toBe(155);
    expect(byEvent('cancel')).toHaveLength(1);
  });

  it('turn timeout -> session/cancel -> grace -> kill of the whole tree', async () => {
    // turnMs 5000 is the contract minimum (SessionTimeouts); bounds below are generous.
    const provider = fakeProvider(h, {
      scenario: 'hang',
      timeouts: { turnMs: 5000, cancelGraceMs: 500 },
      extraArgs: ['--grandchild'],
    });
    const session = await provider.spawn({
      mcpServers: [],
      onPermissionRequest: () => Promise.resolve('deny'),
    });
    sessions.push(session);
    const events = collect(session);
    const pids = await treePids();
    const started = Date.now();
    const result = await session.prompt([{ type: 'text', text: 'hang please' }]);
    const elapsed = Date.now() - started;

    expect(result.stopReason).toBe('timeout');
    expect(result.errorMessage).toMatch(/timed out.*killed/);
    expect(byEvent('cancel')).toHaveLength(1);
    expect(elapsed).toBeGreaterThanOrEqual(4900);
    expect(elapsed).toBeLessThan(20_000);
    await waitFor(() => events.some((e) => e.type === 'process_exit'));
    // Agent and its helper (both ignore SIGTERM) are gone.
    await waitFor(() => !isAlive(pids.agent) && !isAlive(pids.grandchild));
    expect(await session.prompt([{ type: 'text', text: 'again' }])).toMatchObject({
      stopReason: 'error',
    });
  }, 40_000);

  it('kill() terminates the agent and the processes it started', async () => {
    const provider = fakeProvider(h, { scenario: 'chat', extraArgs: ['--grandchild'] });
    const session = await provider.spawn({
      mcpServers: [],
      onPermissionRequest: () => Promise.resolve('deny'),
    });
    sessions.push(session);
    const pids = await treePids();
    expect(isAlive(pids.grandchild)).toBe(true);
    await session.kill();
    expect(isAlive(pids.agent)).toBe(false);
    await waitFor(() => !isAlive(pids.grandchild));
  });

  // Windows: `taskkill /T` walks the tree from a live root; once the agent itself has crashed
  // its orphans cannot be found that way (documented limitation in process.ts).
  it.skipIf(process.platform === 'win32')(
    'an agent crash does not leave its helpers behind (POSIX)',
    async () => {
      const provider = fakeProvider(h, { scenario: 'crash', extraArgs: ['--grandchild'] });
      const session = await provider.spawn({
        mcpServers: [],
        onPermissionRequest: () => Promise.resolve('deny'),
      });
      sessions.push(session);
      const pids = await treePids();
      const result = await session.prompt([{ type: 'text', text: 'crash' }]);
      expect(result.stopReason).toBe('error');
      await waitFor(() => !isAlive(pids.agent) && !isAlive(pids.grandchild));
    },
  );

  it('user cancel on a hanging agent kills it after the grace', async () => {
    const provider = fakeProvider(h, { scenario: 'hang', timeouts: { cancelGraceMs: 500 } });
    const session = await provider.spawn({
      mcpServers: [],
      onPermissionRequest: () => Promise.resolve('deny'),
    });
    sessions.push(session);
    const turn = session.prompt([{ type: 'text', text: 'hang please' }]);
    await waitFor(() => byEvent('prompt').length > 0);
    await session.cancel();
    const result = await turn;
    expect(result.stopReason).toBe('killed');
  });

  it('an agent crash ends the turn with error and process_exit', async () => {
    const provider = fakeProvider(h, { scenario: 'crash' });
    const session = await provider.spawn({
      mcpServers: [],
      onPermissionRequest: () => Promise.resolve('deny'),
    });
    sessions.push(session);
    const events = collect(session);
    const result = await session.prompt([{ type: 'text', text: 'crash' }]);
    expect(result.stopReason).toBe('error');
    await waitFor(() => events.some((e) => e.type === 'process_exit'));
    expect(events.find((e) => e.type === 'process_exit')).toMatchObject({ code: 3 });
  });

  it('maps a quota error to limit_reached', async () => {
    const provider = fakeProvider(h, { scenario: 'prompt-error' });
    const session = await provider.spawn({
      mcpServers: [],
      onPermissionRequest: () => Promise.resolve('deny'),
    });
    sessions.push(session);
    const result = await session.prompt([{ type: 'text', text: 'hi' }]);
    expect(result.stopReason).toBe('limit_reached');
  });

  it('emits auth_required when a turn fails with -32000', async () => {
    const provider = fakeProvider(h, { scenario: 'prompt-auth' });
    const session = await provider.spawn({
      mcpServers: [],
      onPermissionRequest: () => Promise.resolve('deny'),
    });
    sessions.push(session);
    const events = collect(session);
    const result = await session.prompt([{ type: 'text', text: 'hi' }]);
    expect(result.stopReason).toBe('error');
    expect(events).toContainEqual({
      type: 'auth_required',
      status: { status: 'required', reason: 'Authentication required', onboarding: 'login' },
    });
  });

  it('refuses image prompts when the agent cannot take images', async () => {
    const provider = fakeProvider(h, { scenario: 'no-image' });
    const session = await provider.spawn({
      mcpServers: [],
      onPermissionRequest: () => Promise.resolve('deny'),
    });
    sessions.push(session);
    await expect(
      session.prompt([{ type: 'image', mimeType: 'image/png', data: PNG_1X1 }]),
    ).rejects.toThrow(/image/);
  });
});

describe('event stream for IPC', () => {
  it('sessionEventStream yields chat events in order and ends on process exit', async () => {
    const provider = fakeProvider(h, { scenario: 'chat' });
    const session = await provider.spawn({
      mcpServers: [TUTOR_MCP],
      onPermissionRequest: () => Promise.resolve('allow'),
    });
    sessions.push(session);
    const received: string[] = [];
    const consumer = (async () => {
      for await (const event of sessionEventStream(session)) received.push(event.type);
    })();
    await session.prompt([{ type: 'text', text: 'hi' }]);
    await session.kill();
    await consumer;
    expect(received[0]).toBe('thought_delta');
    expect(received).toContain('text_delta');
    expect(received).toContain('tool_call');
    expect(received.at(-1)).toBe('process_exit');
  });
});
