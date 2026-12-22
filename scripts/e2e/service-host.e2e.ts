// SHELL-03 e2e: the real app (built main + MCP server artifact), the fake ACP agent from
// @tutor/testkit, headless. No model, no network.
//   1. start -> ACP session with the fake agent -> the agent calls board_add_frame on OUR MCP
//      server process -> the command reaches the renderer over the board channel and IPC ->
//      the renderer's result goes back to the agent -> closing the window leaves no processes.
//   2. the fake agent CLI crashes mid-turn -> `agent:event` process_exit reaches the renderer,
//      the app stays alive and can start a new session; quitting leaves no processes.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AgentEventPayload,
  AgentTurnPayload,
  BoardCommandPushPayload,
  PromptResult,
} from '@tutor/contracts';
import { launchTutorApp, type TutorApp } from '@tutor/testkit/electron';
import { afterEach, describe, expect, it } from 'vitest';

type Proc = { pid: number; ppid: number; args: string };

function processTable(): Proc[] {
  if (process.platform === 'win32') {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)" }',
      ],
      { encoding: 'utf8' },
    );
    return parseTable(out);
  }
  return parseTable(execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8' }));
}

function parseTable(out: string): Proc[] {
  return out
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s?(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] ?? '' }));
}

/** Every process below `root` (children, grandchildren, ...). */
function descendants(root: number): Proc[] {
  const table = processTable();
  const found: Proc[] = [];
  const queue = [root];
  while (queue.length) {
    const parent = queue.shift()!;
    for (const p of table) {
      if (p.ppid === parent && !found.some((f) => f.pid === p.pid)) {
        found.push(p);
        queue.push(p.pid);
      }
    }
  }
  return found;
}

function alive(pids: readonly number[]): number[] {
  const live = new Set(processTable().map((p) => p.pid));
  return pids.filter((pid) => live.has(pid));
}

async function waitGone(pids: readonly number[], ms = 15_000): Promise<number[]> {
  const deadline = Date.now() + ms;
  let left = alive(pids);
  while (left.length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    left = alive(left);
  }
  return left;
}

type E2EHooks = {
  startSession(): Promise<string>;
  status(): { storage: string; boardChannel: boolean; sessionId: string | null };
  logFile: string;
};

const hooks = (tutor: TutorApp) => ({
  startSession: () =>
    tutor.app.evaluate(() =>
      (globalThis as unknown as { __tutorE2E: E2EHooks }).__tutorE2E.startSession(),
    ),
  status: () =>
    tutor.app.evaluate(() =>
      (globalThis as unknown as { __tutorE2E: E2EHooks }).__tutorE2E.status(),
    ),
});

/** Renderer stand-in for <Board/>: records `board:command`, answers with a frame id. */
async function installBoardResponder(tutor: TutorApp): Promise<void> {
  await tutor.page.evaluate(() => {
    type Bridge = {
      on(channel: string, listener: (payload: unknown) => void): unknown;
      invoke(channel: string, payload: unknown): Promise<unknown>;
    };
    const w = window as unknown as {
      tutor: Bridge;
      __board: unknown[];
      __events: unknown[];
      __turns: unknown[];
    };
    w.__board = [];
    w.__events = [];
    w.__turns = [];
    w.tutor.on('agent:turn', (payload) => w.__turns.push(payload));
    w.tutor.on('agent:event', (payload) => w.__events.push(payload));
    w.tutor.on('board:command', (payload) => {
      w.__board.push(payload);
      const { requestId } = payload as { requestId: string };
      void w.tutor.invoke('board:command-result', {
        requestId,
        result: { ok: true, data: { method: 'add', output: { id: 'frame-1' } } },
      });
    });
  });
}

const rendererState = (tutor: TutorApp) =>
  tutor.page.evaluate(() => {
    const w = window as unknown as {
      __board: unknown[];
      __events: unknown[];
      __turns: unknown[];
    };
    return { board: w.__board, events: w.__events, turns: w.__turns };
  }) as Promise<{
    board: BoardCommandPushPayload[];
    events: AgentEventPayload[];
    turns: AgentTurnPayload[];
  }>;

const prompt = (tutor: TutorApp, sessionId: string, text: string) =>
  tutor.page.evaluate(
    ({ sessionId, text }) =>
      (
        window as unknown as { tutor: { invoke(c: string, p: unknown): Promise<unknown> } }
      ).tutor.invoke('agent:prompt', { sessionId, blocks: [{ type: 'text', text }] }),
    { sessionId, text },
  ) as Promise<PromptResult>;

/** Texts of the prompts the fake agent really received, over all its sessions. */
const received = (tutor: TutorApp, text: string): number =>
  tutor.agent!.log().filter((e) => e.event === 'prompt' && JSON.stringify(e).includes(text)).length;

const env = { TUTOR_E2E_HOOKS: '1' };

describe('service host (SHELL-03)', () => {
  let tutor: TutorApp | undefined;
  afterEach(async () => {
    await tutor?.close();
    tutor = undefined;
  });

  it('agent board_add_frame reaches the board; closing the window leaves no child processes', async () => {
    tutor = await launchTutorApp({
      env,
      scenario: {
        turns: [
          {
            when: { contains: ['Поясни'], image: false },
            steps: [
              {
                do: 'tool',
                server: 'tutor',
                name: 'board_add_frame',
                input: { element: { frame: 'Крок 1: попит' } },
              },
              { do: 'say', text: 'Готово.' },
            ],
          },
          { when: { contains: ['Друге'], image: false }, steps: [{ do: 'say', text: 'Так.' }] },
        ],
      },
    });
    const h = hooks(tutor);
    expect(await h.status()).toMatchObject({
      storage: 'open',
      boardChannel: true,
      sessionId: null,
    });
    await installBoardResponder(tutor);

    const sessionId = await h.startSession();
    // Two prompts at once: the queue runs them one after another (SHELL-07).
    const [result, second] = await Promise.all([
      prompt(tutor, sessionId, 'Поясни попит'),
      prompt(tutor, sessionId, 'Друге питання'),
    ]);
    expect(result.stopReason).toBe('end_turn');
    expect(second.stopReason).toBe('end_turn');

    // The renderer got exactly the agent's command, validated, without coordinates.
    const state = await rendererState(tutor);
    expect(state.turns.map((t) => `${t.kind}:${t.state}`)).toEqual([
      'chat:started',
      'chat:finished',
      'chat:started',
      'chat:finished',
    ]);
    expect(state.turns[0]!.turnId).toBe(state.turns[1]!.turnId);
    expect(state.board).toHaveLength(1);
    expect(state.board[0]!.expiresAt).toBeGreaterThan(0);
    expect(state.board[0]!.command).toEqual({
      method: 'add',
      input: { element: { frame: 'Крок 1: попит' } },
    });
    // ...and its answer went back through our MCP server to the agent.
    const calls = tutor.agent!.log().filter((e) => e.event === 'mcp_call');
    expect(calls).toEqual([
      expect.objectContaining({
        tool: 'board_add_frame',
        isError: false,
        result: { id: 'frame-1' },
      }),
    ]);
    const kinds = state.events.map((e) => `${e.sessionId}:${e.event.type}`);
    expect(kinds).toContain(`${sessionId}:tool_call`);
    expect(kinds).toContain(`${sessionId}:text_delta`);

    // The process tree under the app: the fake agent CLI and our MCP server below it.
    const mainPid = tutor.app.process().pid!;
    const tree = descendants(mainPid);
    const agentProc = tree.find((p) => p.args.includes('fake-agent'));
    const mcpProc = tree.find((p) => p.args.includes('mcp-server.js'));
    expect(agentProc, 'fake agent process').toBeDefined();
    expect(mcpProc, 'MCP server process').toBeDefined();
    expect(mcpProc!.ppid).toBe(agentProc!.pid);
    let token: string | undefined;
    if (process.platform === 'linux') {
      // The board token reaches the MCP process only through its environment...
      const environ = readFileSync(`/proc/${agentProc!.pid}/environ`, 'utf8').split('\0');
      expect(environ.some((v) => v.startsWith('TUTOR_BOARD_TOKEN='))).toBe(false);
      token = readFileSync(`/proc/${mcpProc!.pid}/environ`, 'utf8')
        .split('\0')
        .find((v) => v.startsWith('TUTOR_BOARD_TOKEN='))
        ?.slice('TUTOR_BOARD_TOKEN='.length);
      expect(token).toMatch(/^[0-9a-f]{64}$/);
    }

    // Close the window (not app.quit): the app shuts down by itself on Linux/Windows.
    const closed = tutor.app.waitForEvent('close', { timeout: 30_000 });
    await tutor.app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.close();
    });
    await closed;
    expect(await waitGone([mainPid, ...tree.map((p) => p.pid)])).toEqual([]);

    // File log in userData/logs: session lifecycle, no secrets.
    const log = readFileSync(join(tutor.userData, 'logs', 'main.log'), 'utf8');
    expect(log).toMatch(/agent session \S+ started/);
    expect(log).toMatch(/agent session \S+ stopped/);
    if (token) expect(log).not.toContain(token);
  });

  it('fake agent crash -> process_exit event in the UI, the app stays alive', async () => {
    tutor = await launchTutorApp({
      env,
      scenario: {
        turns: [
          {
            steps: [
              { do: 'say', text: 'Зараз впаду' },
              { do: 'wait', ms: 500 },
              { do: 'crash', exitCode: 3 },
            ],
          },
        ],
      },
    });
    const h = hooks(tutor);
    await installBoardResponder(tutor);
    const sessionId = await h.startSession();
    const [result, queued] = await Promise.all([
      prompt(tutor, sessionId, 'Привіт'),
      prompt(tutor, sessionId, 'Питання в черзі').catch((error: unknown) => String(error)),
    ]);
    expect(['error', 'killed']).toContain(result.stopReason);
    // The queued prompt was rejected without reaching the agent and without a turn event.
    expect(queued).toContain('[invalid_session]');
    expect(received(tutor, 'Питання в черзі')).toBe(0);

    await expect
      .poll(async () => (await rendererState(tutor!)).events.map((e) => e.event))
      .toContainEqual({ type: 'process_exit', code: 3, signal: null });
    expect((await h.status()).sessionId).toBeNull();
    expect((await rendererState(tutor)).turns.map((t) => t.state)).toEqual(['started', 'finished']);

    // Alive: window present, IPC answers, a new session can be started.
    expect(tutor.app.windows()).toHaveLength(1);
    const config: unknown = await tutor.page.evaluate(() =>
      (
        window as unknown as { tutor: { invoke(c: string, p: unknown): Promise<unknown> } }
      ).tutor.invoke('config:get', {}),
    );
    expect(config).toMatchObject({ provider: 'antigravity' });
    const next = await h.startSession();
    expect(next).not.toBe('');
    expect((await h.status()).sessionId).toBe(next);
    // Repeating the rejected prompt delivers it exactly once.
    await prompt(tutor, next, 'Питання в черзі');
    expect(received(tutor, 'Питання в черзі')).toBe(1);
    await h.startSession();

    // Quit (app.quit -> graceful shutdown): nothing left behind.
    const mainPid = tutor.app.process().pid!;
    const tree = descendants(mainPid);
    expect(tree.some((p) => p.args.includes('fake-agent'))).toBe(true);
    await tutor.close();
    tutor = undefined;
    expect(await waitGone([mainPid, ...tree.map((p) => p.pid)])).toEqual([]);
  });
});
