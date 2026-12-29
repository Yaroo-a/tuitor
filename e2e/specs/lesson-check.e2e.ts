// Moved from scripts/e2e/ (SHELL-03/08/09) by QA-02.
// SHELL-09 e2e: `lesson:check` in the built app with the fake ACP agent, our MCP server process and
// the real <Board/>. No model, no network.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  BoardCommandResultRequest,
  FrameSnapshot,
  LessonCheckRequest,
} from '@tutor/contracts';
import { createFakeAgent, type FakeAgent, type ScenarioInput } from '@tutor/testkit';
import { launchTutorApp, REPO_ROOT, type TutorApp } from '@tutor/testkit/electron';
import { afterEach, describe, expect, it } from 'vitest';
import {
  courseConfig,
  descendants,
  invoke,
  overviewTurn,
  recordPushes,
  rendererState,
  startCase,
  waitGone,
} from './helpers.js';

type Turn = NonNullable<ScenarioInput['turns']>[number];
type Step = Turn['steps'][number];

const HINT = 'Secret hint 7f3';
const RUBRIC = 'Secret rubric 7f3: the curve moves right.';
const OPTIONS = [
  { id: 'up', label: 'Зросте' },
  { id: 'down', label: 'Впаде' },
];
const tool = (name: string, input: Record<string, unknown>): Step => ({
  ...{ do: 'tool', server: 'tutor' },
  ...{ name, input },
});
const stage = (task: Record<string, unknown>, element: Record<string, unknown>): Turn => ({
  steps: [
    tool('board_add_frame', { element: { frame: 'Крок 1: попит' } }),
    tool('lesson_set_micro_task', {
      task: {
        ...{ id: 'task-1', conceptId: 'demand', prompt: 'Що станеться з попитом?' },
        ...{ hints: [{ level: 'hint', text: HINT }], ...task },
      },
    }),
    tool('board_add_answer_frame', { frameId: 't1', element: { answer: 'task-1', ...element } }),
  ],
});

describe('lesson:check (SHELL-09)', () => {
  let tutor: TutorApp | undefined;
  let agent: FakeAgent | undefined;
  afterEach(async () => {
    await tutor?.close();
    agent?.cleanup();
    tutor = agent = undefined;
  });

  /** Everything the app has sent to the agent, as JSON-RPC lines. */
  const stdinFile = () => join(agent!.dir, 'stdin.jsonl');

  /** Launches the app, runs the stage and returns a `lesson:check` for its task and frame. */
  async function ready(turns: Turn[]) {
    agent = createFakeAgent({ turns: [overviewTurn, ...turns] });
    const { command, args } = agent.command;
    const tee = join(REPO_ROOT, 'e2e/specs/tee-stdin.mjs');
    tutor = await launchTutorApp({
      config: {
        ...courseConfig,
        provider: 'antigravity',
        providers: {
          antigravity: {
            id: 'antigravity',
            command: { command, args: [tee, stdinFile(), command, ...args] },
          },
        },
      },
    });
    const app = tutor;
    await recordPushes(app);
    const { lessonId } = await startCase(app);
    await expect
      .poll(async () => (await rendererState(app)).turns.at(-1), { timeout: 20_000 })
      .toMatchObject({ kind: 'stage', state: 'finished', taskReady: true });
    const frame = app.page.locator('[data-answer-frame-id]').first();
    const frameId = (await frame.getAttribute('data-answer-frame-id'))!;
    const check = (extra: Partial<LessonCheckRequest>) =>
      invoke(app, 'lesson:check', {
        ...{ lessonId, taskId: 'task-1', frameId, confidence: 'confident', answer: null },
        ...extra,
      });
    return { app, frame, frameId, check };
  }

  /** Params of every `session/prompt` that reached the agent process. */
  const sentPrompts = () => {
    const lines = existsSync(stdinFile()) ? readFileSync(stdinFile(), 'utf8').split('\n') : [];
    return lines
      .filter((line) => line.trim() !== '')
      .map(
        (line) =>
          JSON.parse(line) as {
            method?: string;
            params: { prompt: { type: string; text?: string; data?: string; mimeType?: string }[] };
          },
      )
      .filter((message) => message.method === 'session/prompt')
      .map((message) => message.params.prompt);
  };
  const mainLog = () => readFileSync(join(tutor!.userData, 'logs', 'main.log'), 'utf8');

  it('a choice is graded by code: no model turn, also after the CLI died', async () => {
    const { app, check } = await ready([
      stage(
        {
          ...{ check: 'choice', options: OPTIONS },
          expectedAnswer: { check: 'choice', optionId: 'up' },
        },
        { check: 'choice', options: OPTIONS },
      ),
    ]);
    const choose = (optionId: string) => ({ answer: { check: 'choice' as const, optionId } });
    await expect(check({ ...choose('up'), taskId: 'other' })).rejects.toThrow('[task_mismatch]');
    await expect(check({ ...choose('up'), frameId: 't1' })).rejects.toThrow('[frame_mismatch]');
    await expect(check(choose('down'))).resolves.toMatchObject({
      verdict: { status: 'wrong', checkedBy: 'code' },
    });

    const cli = descendants(app.app.process().pid!).filter((p) =>
      /fake-agent|mcp-server\.js/.test(p.args),
    );
    expect(cli.length).toBeGreaterThanOrEqual(2);
    for (const { pid } of cli) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone with its parent.
      }
    }
    expect(await waitGone(cli.map((p) => p.pid))).toEqual([]);
    await expect
      .poll(async () => (await rendererState(app)).events.map((e) => e.event.type))
      .toContain('process_exit');
    await expect(check(choose('up'))).resolves.toMatchObject({ verdict: { status: 'correct' } });

    const state = await rendererState(app);
    expect(state.app.filter((e) => e.type !== 'lesson_stage_changed')).toMatchObject([
      { type: 'task_wrong', checkedBy: 'code', attempt: 1 },
      { type: 'task_correct', checkedBy: 'code', attempt: 2 },
    ]);
    expect(sentPrompts()).toHaveLength(2);
    expect(state.turns.every((turn) => turn.kind === 'stage')).toBe(true);
    for (const text of [JSON.stringify(state), mainLog()]) expect(text).not.toContain(HINT);
  });

  it('freehand: the agent gets one image, the PNG of the answer frame, and gives the verdict', async () => {
    const summary = 'Напрямок правильний.';
    const { app, frame, frameId, check } = await ready([
      stage({ check: 'freehand', rubric: RUBRIC }, { check: 'freehand' }),
      { when: { image: true }, steps: [{ do: 'say', text: 'Дивлюся.' }] },
      {
        when: { image: true, contains: [RUBRIC, 'не дуже'] },
        steps: [
          tool('submit_verdict', { taskId: 'task-1', status: 'correct', summary }),
          { do: 'hang' },
        ],
      },
    ]);
    // What the real board answers to main, taken at the IPC boundary.
    await app.app.evaluate(({ ipcMain }) => {
      type Handler = (event: unknown, request: unknown) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const original = handlers.get('board:command-result')!;
      const results: unknown[] = [];
      (globalThis as { __results?: unknown[] }).__results = results;
      handlers.set('board:command-result', (event, request) => {
        results.push(request);
        return original(event, request);
      });
    });
    const snapshots = async (): Promise<FrameSnapshot[]> => {
      const results = (await app.app.evaluate(
        () => (globalThis as { __results?: unknown[] }).__results,
      )) as BoardCommandResultRequest[];
      return results.flatMap(({ result }) =>
        result.ok && result.data.method === 'snapshotFrame' ? [result.data.output] : [],
      );
    };

    // No `submit_verdict` in this turn: no retry, no attempt.
    await expect(check({})).rejects.toThrow('[no_verdict]');
    expect(sentPrompts()).toHaveLength(3);

    // The student's stroke: the answer frame has to be inside the window, with the pen chosen.
    await app.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900);
    });
    await expect.poll(() => app.page.evaluate(() => window.innerWidth)).toBe(1600);
    await app.page.locator('[data-testid="toolbar-freedraw"]').click({ force: true });
    const box = (await frame.boundingBox())!;
    await app.page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4);
    await app.page.mouse.down();
    await app.page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 8 });
    await app.page.mouse.up();
    await expect(check({ confidence: 'unsure' })).resolves.toEqual({
      verdict: {
        ...{ taskId: 'task-1', frameId, status: 'correct', summary },
        ...{ checkedBy: 'model', nextHintAvailable: false },
      },
    });

    // The verdict is here while the model still talks.
    const state = await rendererState(app);
    expect(state.turns.at(-1)).toMatchObject({ kind: 'check', state: 'started' });
    expect(state.app.filter((e) => e.type !== 'lesson_stage_changed')).toMatchObject([
      { type: 'task_correct', checkedBy: 'model', confidence: 'unsure', attempt: 1 },
    ]);

    const taken = await snapshots();
    expect(taken.map((s) => s.frameId)).toEqual([frameId, frameId]);
    const prompts = sentPrompts();
    expect(prompts).toHaveLength(4);
    expect(prompts.slice(0, 2).map((prompt) => prompt.map((block) => block.type))).toEqual([
      ['text'],
      ['text'],
    ]);
    for (const [index, { image }] of taken.entries()) {
      const blocks = prompts[index + 2]!;
      expect(blocks.map((block) => block.type)).toEqual(['text', 'image']);
      expect(blocks[1]!.mimeType).toBe('image/png');
      expect(blocks[1]!.data === image.data).toBe(true);
      const bytes = Buffer.from(image.data, 'base64');
      expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
      // IHDR: width and height, with the proportions of the frame on the screen.
      expect(bytes.readUInt32BE(16) / bytes.readUInt32BE(20)).toBeCloseTo(
        box.width / box.height,
        1,
      );
    }
    expect(taken[0]!.image.data === taken[1]!.image.data).toBe(false); // the stroke is on it

    for (const text of [JSON.stringify(state), mainLog()]) {
      expect(text).not.toContain(HINT);
      expect(text).not.toContain(RUBRIC);
    }
    expect(mainLog()).not.toContain(summary);
  });
});
