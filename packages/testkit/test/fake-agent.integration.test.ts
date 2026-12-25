// The fake agent process, driven by a real ACP client over stdio.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FAKE_AGENT_PATH,
  loggedImageCount,
  loggedPrompts,
  logEntries,
  readMockMcpCalls,
  redactLogEntry,
  REDACTED,
  type ScenarioInput,
} from '../src/index.ts';
import * as acp from '@agentclientprotocol/sdk/unstable';
import { startClient, text, type TestClient } from './helpers.ts';

const scenarioPath = (name: string): string =>
  fileURLToPath(new URL(`../scenarios/${name}.json`, import.meta.url));
const scenarioData = (name: string): ScenarioInput =>
  JSON.parse(readFileSync(scenarioPath(name), 'utf8')) as ScenarioInput;

let client: TestClient | undefined;
afterEach(() => {
  client?.close();
  client = undefined;
});

describe('fake ACP agent', () => {
  it('plays a scenario: stream, permission, real MCP call, usage, prompt log', async () => {
    client = startClient(scenarioData('lesson-basic'));
    const created = await client.start();
    expect(created.modes?.currentModeId).toBe('default');

    const result = await client.prompt(text('Поясни попит'));
    expect(result.stopReason).toBe('end_turn');

    const kinds = client.updates.map((u) => u.sessionUpdate);
    expect(kinds).toEqual([
      'agent_thought_chunk',
      'agent_message_chunk',
      'agent_message_chunk',
      'tool_call',
      'tool_call_update', // in_progress
      'tool_call_update', // completed
      'usage_update',
      'agent_message_chunk',
    ]);
    const call = client.updates.find((u) => u.sessionUpdate === 'tool_call');
    expect(call).toMatchObject({ title: 'mcp(tutor/board_add_text)' });
    expect(client.permissionRequests).toHaveLength(1);

    // The agent really called the MCP server it was handed.
    expect(readMockMcpCalls(client.mcpRecord)).toEqual([
      {
        tool: 'board_add_text',
        input: { frameId: 'f1', element: { text: 'Попит зростає' } },
      },
    ]);

    const log = client.agent.log();
    expect(logEntries(log, 'session/new')[0]?.mcpServers).toEqual(['tutor']);
    expect(loggedPrompts(log)).toMatchObject([
      {
        turn: 0,
        text: 'Поясни попит',
        images: 0,
        blocks: [{ type: 'text', text: 'Поясни попит' }],
      },
    ]);
    expect(logEntries(log, 'permission')[0]?.outcome).toEqual({
      outcome: 'selected',
      optionId: 'allow',
    });
    expect(logEntries(log, 'mcp_call')[0]).toMatchObject({
      tool: 'board_add_text',
      isError: false,
    });
  });

  it('does not call the MCP server when permission is denied', async () => {
    client = startClient(scenarioData('lesson-basic'), { permission: 'reject' });
    await client.start();
    await client.prompt(text('Поясни попит'));
    expect(readMockMcpCalls(client.mcpRecord)).toEqual([]);
    const failed = client.updates.filter(
      (u) => u.sessionUpdate === 'tool_call_update' && u.status === 'failed',
    );
    expect(failed).toHaveLength(1);
  });

  it('logs image blocks without their data', async () => {
    client = startClient({ turns: [{ steps: [] }] });
    await client.start();
    await client.prompt(text('Перевір'), { type: 'image', mimeType: 'image/png', data: 'AAAA' });
    const log = client.agent.log();
    expect(loggedImageCount(log)).toBe(1);
    const blocks = loggedPrompts(log)[0]?.blocks ?? [];
    expect(blocks[1]).toEqual({ type: 'image', mimeType: 'image/png', dataLength: 4 });
  });

  it('fails a prompt that does not match the turn, and logs it', async () => {
    client = startClient(scenarioData('lesson-basic'));
    await client.start();
    await expect(client.prompt(text('Інше питання'))).rejects.toMatchObject({ code: -32099 });
    expect(logEntries(client.agent.log(), 'turn_mismatch')).toHaveLength(1);
  });

  it('fails a prompt with a JSON-RPC error, then recovers (rate limit scenario)', async () => {
    client = startClient(scenarioData('rate-limit'));
    await client.start();
    await expect(client.prompt(text('a'))).rejects.toMatchObject({ code: -32603 });
    const ok = await client.prompt(text('b'));
    expect(ok.stopReason).toBe('end_turn');
  });

  it('fails session/new with -32000 (auth scenario)', async () => {
    client = startClient(scenarioData('auth-required'));
    await expect(client.start()).rejects.toMatchObject({ code: -32000 });
  });

  it('ends a hung turn on session/cancel', async () => {
    client = startClient(scenarioData('hang-then-cancel'));
    await client.start();
    const pending = client.prompt(text('a'));
    await new Promise((r) => setTimeout(r, 300));
    await client.connection.agent.notify('session/cancel', { sessionId: 'fake-session-1' });
    expect((await pending).stopReason).toBe('cancelled');
    expect(logEntries(client.agent.log(), 'cancel')).toHaveLength(1);
  });

  it('exits with the scenario exit code on crash', async () => {
    client = startClient(scenarioData('crash'));
    await client.start();
    void client.prompt(text('a')).catch(() => {});
    expect(await client.exited()).toBe(3);
  });

  it('gives a new sessionId to every session/new, also in a new process', async () => {
    const scenario = scenarioData('lesson-basic');
    client = startClient(scenario);
    expect((await client.start()).sessionId).toBe('fake-session-1');
    const again = await client.connection.agent.request(acp.methods.agent.session.new, {
      cwd: client.agent.dir,
      mcpServers: [],
    });
    expect(again.sessionId).toBe('fake-session-2');

    // What the app does on the next lesson: the same command, a new process.
    const next = startClient(scenario, { agent: client.agent });
    try {
      expect((await next.start()).sessionId).toBe('fake-session-3');
    } finally {
      next.proc.kill();
    }
    expect(logEntries(client.agent.log(), 'session/new').map((e) => e.sessionId)).toEqual([
      'fake-session-1',
      'fake-session-2',
      'fake-session-3',
    ]);
  });

  it('starts Claude in `auto`; set_mode switches to `default` only if the agent offers it', async () => {
    client = startClient(scenarioData('claude-auto'));
    const created = await client.start();
    expect(created.modes?.currentModeId).toBe('auto');
    const setDefault = () =>
      client!.connection.agent.request(acp.methods.agent.session.setMode, {
        sessionId: created.sessionId,
        modeId: 'default',
      });
    await setDefault();
    await expect
      .poll(() => client!.updates)
      .toContainEqual({ sessionUpdate: 'current_mode_update', currentModeId: 'default' });
    client.close();

    client = startClient({ identity: 'claude', session: { startMode: 'auto', modes: ['auto'] } });
    const stuck = await client.start();
    expect(stuck.modes?.availableModes.map((m) => m.id)).toEqual(['auto']);
    await expect(setDefault()).rejects.toMatchObject({ code: -32602 });
  });

  it('starts a grandchild that ignores SIGTERM and logs its pid', async () => {
    client = startClient(scenarioData('grandchild'));
    await client.start();
    const [helper] = logEntries(client.agent.log(), 'grandchild');
    expect(helper?.agent).toBe(client.proc.pid);
    const alive = () => {
      try {
        process.kill(helper!.pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      expect(alive()).toBe(true);
      if (process.platform !== 'win32') {
        process.kill(helper!.pid, 'SIGTERM');
        await new Promise((r) => setTimeout(r, 300));
        expect(alive()).toBe(true);
      }
    } finally {
      process.kill(helper!.pid, 'SIGKILL');
    }
    await expect.poll(alive).toBe(false);
  });

  it('puts a field of an earlier tool result into a later input (`$from`)', async () => {
    const add = (input: Record<string, unknown>) =>
      ({ do: 'tool', name: 'board_add_text', input }) as const;
    client = startClient({
      turns: [
        {
          steps: [
            add({ frameId: 'f1' }),
            add({ frameId: { $from: 'board_add_text.ok' } }),
            add({ frameId: { $from: 'board_add_frame.id' } }),
          ],
        },
      ],
    });
    await client.start();
    await client.prompt(text('a'));
    expect(readMockMcpCalls(client.mcpRecord).map((c) => c.input)).toEqual([
      { frameId: 'f1' },
      { frameId: true },
    ]);
    // An unknown reference is a failed call, never a call with a placeholder.
    expect(logEntries(client.agent.log(), 'mcp_call').map((e) => e.isError)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it('emits a foreign tool whose title spoofs ours (claude identity)', async () => {
    client = startClient(scenarioData('foreign-tool'), { permission: 'reject' });
    await client.start();
    await client.prompt(text('a'));
    const call = client.updates.find((u) => u.sessionUpdate === 'tool_call');
    expect(call).toMatchObject({
      title: 'mcp__tutor__board_add_text',
      _meta: { claudeCode: { toolName: 'Bash' } },
    });
  });

  it('never writes secret values to the log file (MCP env, token-like inputs)', async () => {
    const SECRET = 'sk-test-SECRET-VALUE-123';
    client = startClient(
      {
        turns: [
          {
            steps: [
              {
                do: 'tool',
                name: 'board_add_text',
                input: { frameId: 'f1', apiToken: SECRET, headers: { Authorization: SECRET } },
              },
            ],
          },
        ],
      },
      { mcpEnv: [{ name: 'TUTOR_TOKEN', value: SECRET }] },
    );
    await client.start();
    await client.prompt(text('a'));
    const raw = readFileSync(client.agent.recordFile, 'utf8');
    expect(raw).not.toContain(SECRET);
    const entry = logEntries(client.agent.log(), 'session/new')[0];
    expect(JSON.stringify(entry?.params)).toContain('TUTOR_TOKEN');
    expect(JSON.stringify(entry?.params)).toContain('[redacted]');
    expect(logEntries(client.agent.log(), 'mcp_call')).toHaveLength(1);
  });

  it('redacts env/headers in initialize-like params, keeping names', () => {
    const out = redactLogEntry({
      event: 'initialize',
      params: { env: { A: 'x' }, headers: [{ name: 'Authorization', value: 'y' }], password: 'z' },
      envNames: ['PATH'],
      cwd: '/tmp',
    });
    expect(out).toMatchObject({
      params: {
        env: { A: REDACTED },
        headers: [{ name: 'Authorization', value: REDACTED }],
        password: REDACTED,
      },
      envNames: ['PATH'],
    });
  });

  it('refuses to start on an invalid scenario file (exit 2, reason on stderr)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'testkit-bad-'));
    try {
      const file = join(dir, 'bad.json');
      writeFileSync(file, JSON.stringify({ turns: [{ steps: [{ do: 'dance' }] }] }));
      const run = spawnSync(process.execPath, [FAKE_AGENT_PATH, '--scenario', file], {
        encoding: 'utf8',
      });
      expect(run.status).toBe(2);
      expect(run.stderr).toMatch(/invalid scenario/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
