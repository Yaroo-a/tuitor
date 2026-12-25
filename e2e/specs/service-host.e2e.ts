// Moved from scripts/e2e/ (SHELL-03/08/09) by QA-02.
// SHELL-03 e2e: the real app (built main + MCP server artifact), the fake ACP agent from
// @tutor/testkit, headless. No model, no network.
//   1. start -> ACP session with the fake agent -> the agent calls board_add_frame on OUR MCP
//      server process -> the command reaches the renderer over the board channel and IPC ->
//      the renderer's result goes back to the agent -> closing the window leaves no processes.
//   2. the fake agent CLI crashes mid-turn -> `agent:event` process_exit reaches the renderer,
//      the app stays alive and can start a new session; quitting leaves no processes.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchTutorApp, type TutorApp } from '@tutor/testkit/electron';
import { afterEach, describe, expect, it } from 'vitest';
import {
  courseConfig,
  descendants,
  invoke,
  prompt,
  recordPushes,
  rendererState,
  startLesson,
  waitGone,
} from './helpers.js';

/** The agent CLI and our MCP server, not Electron's own helper processes. */
const ownProcess = (p: { args: string }): boolean => /fake-agent|mcp-server\.js/.test(p.args);

/** Texts of the prompts the fake agent really received, over all its sessions. */
const received = (tutor: TutorApp, text: string): number =>
  tutor.agent!.log().filter((e) => e.event === 'prompt' && JSON.stringify(e).includes(text)).length;

describe('service host (SHELL-03)', () => {
  let tutor: TutorApp | undefined;
  afterEach(async () => {
    await tutor?.close();
    tutor = undefined;
  });

  it('agent board_add_frame reaches the board; closing the window leaves no child processes', async () => {
    tutor = await launchTutorApp({
      config: courseConfig,
      scenario: {
        turns: [
          { steps: [] }, // the lesson stage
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
    // Services are up and no agent runs before the lesson starts.
    const mainLog = join(tutor.userData, 'logs', 'main.log');
    expect(readFileSync(mainLog, 'utf8')).toContain('board channel listening');
    expect(readFileSync(mainLog, 'utf8')).not.toContain('storage failed');
    expect(existsSync(join(tutor.userData, 'tutor.sqlite'))).toBe(true);
    expect(tutor.agent!.log()).toEqual([]);
    await recordPushes(tutor, true);

    const { sessionId } = await startLesson(tutor);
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
      'stage:started',
      'stage:finished',
      'chat:started',
      'chat:finished',
      'chat:started',
      'chat:finished',
    ]);
    expect(state.turns[2]!.turnId).toBe(state.turns[3]!.turnId);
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

    // Close the window (not app.quit): the app shuts down by itself on Linux/Windows. On macOS
    // it stays running, but the lesson and its processes still end with the window.
    const closed = tutor.app.waitForEvent('close', { timeout: 30_000 });
    await tutor.app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.close();
    });
    if (process.platform === 'darwin') {
      expect(await waitGone(tree.filter(ownProcess).map((p) => p.pid))).toEqual([]);
      await tutor.app.evaluate(({ app }) => app.quit()).catch(() => undefined);
    }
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
      config: courseConfig,
      scenario: {
        turns: [
          { steps: [] }, // the lesson stage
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
    await recordPushes(tutor);
    const { sessionId } = await startLesson(tutor);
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
    await expect(invoke(tutor, 'agent:cancel', { sessionId })).rejects.toThrow('[invalid_session]');
    expect((await rendererState(tutor)).turns.map((t) => `${t.kind}:${t.state}`)).toEqual([
      'stage:started',
      'stage:finished',
      'chat:started',
      'chat:finished',
    ]);

    // Alive: window present, IPC answers, a new session can be started.
    expect(tutor.app.windows()).toHaveLength(1);
    expect(await invoke(tutor, 'config:get', {})).toMatchObject({ provider: 'antigravity' });
    const { sessionId: next } = await startLesson(tutor);
    await expect(invoke(tutor, 'agent:cancel', { sessionId: next })).resolves.toEqual({
      cancelled: true,
    });
    // Repeating the rejected prompt delivers it exactly once.
    // The second agent plays the same scenario, so this turn crashes it too.
    const repeated = await prompt(tutor, next, 'Питання в черзі');
    expect(['error', 'killed']).toContain(repeated.stopReason);
    expect(received(tutor, 'Питання в черзі')).toBe(1);
    // The turn can end before the app learns of the exit (the pipe closes first, seen on
    // Windows); until then the lesson is still active. The UI learns it from `process_exit`.
    await expect
      .poll(
        async () =>
          (await rendererState(tutor!)).events.filter((e) => e.event.type === 'process_exit')
            .length,
      )
      .toBe(2);
    await startLesson(tutor);

    // Quit (app.quit -> graceful shutdown): nothing left behind.
    const mainPid = tutor.app.process().pid!;
    const tree = descendants(mainPid);
    expect(tree.some((p) => p.args.includes('fake-agent'))).toBe(true);
    await tutor.close();
    tutor = undefined;
    expect(await waitGone([mainPid, ...tree.map((p) => p.pid)])).toEqual([]);
  });
});
