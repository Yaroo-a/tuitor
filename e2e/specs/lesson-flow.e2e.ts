// QA-02, M1 criterion (docs/TASKS.md): one lesson through the real window of the built app with
// the fake ACP agent: clicks, keys and pointer events only. No model, no network.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeAgent, loggedPrompts, logEntries } from '@tutor/testkit';
import type { FakeAgent, ScenarioInput } from '@tutor/testkit';
import { launchTutorApp, REPO_ROOT, type TutorApp } from '@tutor/testkit/electron';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  courseConfig,
  descendants,
  overviewTurn,
  recordPushes,
  rendererState,
  waitGone,
} from './helpers.js';
import {
  answerFrame,
  answerFrames,
  ask,
  chatText,
  drawStroke,
  frameIds,
  inWindow,
  newFrameId,
  nextButton,
  startButton,
  stopButton,
  useDefaultWindowSize,
  verdict,
} from './ui.js';

type Turn = NonNullable<ScenarioInput['turns']>[number];
type Step = Turn['steps'][number];

const HINT = 'Secret hint 7f3';
const RUBRIC = 'Secret rubric 7f3: the curve moves right.';
const EXPECTED = 4815.5;
const QUESTION = 'Поясни ще раз, будь ласка';
const ANSWER = 'Попит зростає, тож крива йде праворуч.';
const SUMMARY = 'Напрямок правильний.';
const COMMENT = 'Тут крива зсунута правильно.';

const tool = (name: string, input: Record<string, unknown>): Step => ({
  do: 'tool',
  server: 'tutor',
  name,
  input,
});
const stage = (
  task: Record<string, unknown>,
  element: Record<string, unknown>,
  taskId = 'task-1',
): Turn => ({
  steps: [
    tool('board_add_frame', { element: { frame: 'Крок 1: попит' } }),
    tool('lesson_set_micro_task', {
      task: {
        id: taskId,
        conceptId: 'demand',
        prompt: 'Що станеться з попитом?',
        hints: [{ level: 'hint', text: HINT }],
        ...task,
      },
    }),
    tool('board_add_answer_frame', {
      frameId: { $from: 'board_add_frame.id' },
      element: { answer: taskId, ...element },
    }),
  ],
});
const freehandStage = stage({ check: 'freehand', rubric: RUBRIC }, { check: 'freehand' });
const checkTurn: Turn = {
  when: { image: true, contains: [RUBRIC] },
  steps: [
    tool('submit_verdict', {
      taskId: 'task-1',
      status: 'correct',
      summary: SUMMARY,
      comments: [{ text: COMMENT, region: { x: 0.25, y: 0.3, width: 0.4, height: 0.4 } }],
    }),
  ],
};
const chatTurn: Turn = {
  when: { image: false, contains: [QUESTION] },
  steps: [{ do: 'say', text: ANSWER }],
};

const verdictPanel = (frameId: string) => `[data-verdict-panel-for="${frameId}"]`;

interface WirePrompt {
  readonly sessionId: string;
  readonly prompt: { type: string; text?: string; data?: string; mimeType?: string }[];
}

describe('lesson flow through the window', () => {
  let tutor: TutorApp | undefined;
  let agent: FakeAgent | undefined;
  const cleanup = async () => {
    await tutor?.close();
    agent?.cleanup();
    tutor = agent = undefined;
  };
  afterEach(cleanup);

  /** The app with a fake agent behind `tee-stdin.mjs`, which keeps the images sent to it. */
  async function launch(scenario: ScenarioInput): Promise<TutorApp> {
    agent = createFakeAgent(scenario);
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
    await startButton(tutor).waitFor();
    await useDefaultWindowSize(tutor);
    // Passive observation only. All interactions in these scenarios go through the UI.
    await recordPushes(tutor);
    return tutor;
  }

  const stdinFile = () => join(agent!.dir, 'stdin.jsonl');
  /** Every `session/prompt` that reached an agent process, as it was on the wire. */
  const wirePrompts = (): WirePrompt[] =>
    (existsSync(stdinFile()) ? readFileSync(stdinFile(), 'utf8').split('\n') : [])
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as { method?: string; params: WirePrompt })
      .filter((message) => message.method === 'session/prompt')
      .map((message) => message.params);
  const blockTypes = () => wirePrompts().map((p) => p.prompt.map((b) => b.type).join('+'));
  const sessions = () =>
    logEntries(agent!.log(), 'session/new').map((entry) => entry.sessionId as string);
  /** `vi.waitFor`, not `expect.poll`: used in a hook too. */
  const stageFinished = (count: number) =>
    vi.waitFor(
      async () => {
        const finished = (await rendererState(tutor!)).turns.filter(
          (t) => t.kind === 'stage' && t.state === 'finished' && t.taskReady === true,
        );
        expect(finished).toHaveLength(count);
      },
      { timeout: 30_000, interval: 100 },
    );
  const agentTree = () =>
    descendants(tutor!.app.process().pid!)
      .filter((p) => /fake-agent|mcp-server\.js|setInterval/.test(p.args))
      .map((p) => p.pid);
  /** Nothing about the reference answer is anywhere in the page. */
  const expectNoLeak = async () => {
    const dom = await tutor!.page.content();
    const state = JSON.stringify(await rendererState(tutor!));
    for (const secret of [HINT, RUBRIC, 'expectedAnswer', 'rubric', String(EXPECTED)]) {
      expect(dom).not.toContain(secret);
      expect(state).not.toContain(secret);
    }
  };
  const idle = () => new Promise((r) => setTimeout(r, 1500));

  /** Draws in the frame, picks a confidence and presses «Перевір» or the hotkey. */
  async function checkDrawing(frameId: string, how: 'button' | 'hotkey') {
    const frame = answerFrame(tutor!, frameId);
    const button = frame.getByRole('button', { name: 'Перевір' });
    const before = wirePrompts().length;
    expect(await button.isDisabled()).toBe(true);
    await drawStroke(tutor!, frameId);
    expect(await button.isDisabled()).toBe(true); // no confidence yet
    await frame.getByRole('radio', { name: 'Не дуже' }).check();
    await expect.poll(() => button.isEnabled()).toBe(true);
    await idle();
    expect(wirePrompts()).toHaveLength(before); // drawing and confidence ask nobody

    const box = (await frame.boundingBox())!;
    if (how === 'button') await button.click();
    else await tutor!.page.keyboard.press('Control+Enter');
    await verdict(tutor!, frameId).waitFor();
    expect(await verdict(tutor!, frameId).getAttribute('data-verdict-status')).toBe('correct');
    // The board brings the verdict into view itself, by the button and by the hotkey.
    await expect.poll(() => inWindow(tutor!, verdictPanel(frameId))).toBe(true);

    const prompts = wirePrompts();
    expect(prompts).toHaveLength(before + 1);
    const blocks = prompts.at(-1)!.prompt;
    expect(blocks.map((b) => b.type)).toEqual(['text', 'image']);
    expect(blocks[1]!.mimeType).toBe('image/png');
    const png = Buffer.from(blocks[1]!.data!, 'base64');
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    // IHDR: the picture has the proportions of the answer frame, not of the board or the window.
    expect(png.readUInt32BE(16) / png.readUInt32BE(20)).toBeCloseTo(box.width / box.height, 1);
  }

  it('start, task, stroke, verdict on the board, chat, stop, then a second lesson', async () => {
    const app = await launch({ turns: [overviewTurn, freehandStage, checkTurn, chatTurn] });
    // The pen is the active tool right after start.
    await expect
      .poll(() => app.page.locator('[data-testid="toolbar-freedraw"]').isChecked())
      .toBe(true);
    // Without an action of the student no agent runs at all.
    await idle();
    expect(agent!.log()).toEqual([]);
    expect(wirePrompts()).toEqual([]);

    await startButton(app).click();
    await nextButton(app).click();
    const first = await newFrameId(app);
    await stageFinished(1);
    await idle();
    expect(blockTypes()).toEqual(['text', 'text']);
    await expectNoLeak();

    await checkDrawing(first, 'button');
    const panel = verdictPanel(first);
    expect(await app.page.locator(panel).innerText()).toContain(SUMMARY);
    expect(await app.page.locator(panel).innerText()).toContain(COMMENT);
    // The comment is anchored to a region over the handwriting, inside the answer frame.
    const region = (await verdict(app, first)
      .locator('[data-verdict-region-index="1"]')
      .boundingBox())!;
    const frame = (await answerFrame(app, first).boundingBox())!;
    expect(region.x).toBeGreaterThanOrEqual(frame.x - 1);
    expect(region.y).toBeGreaterThanOrEqual(frame.y - 1);
    expect(region.x + region.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
    expect(region.y + region.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
    expect(await verdict(app, first).getAttribute('data-verdict-stale')).toBe('false');
    await expectNoLeak();

    await ask(app, QUESTION);
    await expect.poll(() => chatText(app)).toContain(ANSWER);
    expect(blockTypes()).toEqual(['text', 'text', 'text+image', 'text']);

    const tree = agentTree();
    expect(tree.length).toBeGreaterThanOrEqual(2);
    await stopButton(app).click();
    await expect.poll(() => chatText(app)).toContain('Урок зупинено.');
    expect(await waitGone(tree)).toEqual([]);
    await idle();
    expect(wirePrompts()).toHaveLength(4);

    const before = await frameIds(app);
    await startButton(app).click();
    await nextButton(app).click();
    const second = await newFrameId(app, before);
    await stageFinished(2);
    expect(sessions()).toHaveLength(2);
    expect(new Set(sessions()).size).toBe(2);
    const turnSessions = [...new Set((await rendererState(app)).turns.map((t) => t.sessionId))];
    expect(turnSessions).toEqual(sessions());

    // The check of the second lesson, by the hotkey this time.
    await checkDrawing(second, 'hotkey');
    await ask(app, QUESTION);
    await expect.poll(() => chatText(app)).toContain(ANSWER);
    expect(await chatText(app)).not.toContain('Урок зупинено. Почни новий урок');
    expect(wirePrompts().map((p) => p.sessionId)).toEqual(
      [0, 0, 0, 0, 1, 1, 1, 1].map((lesson) => sessions()[lesson]),
    );
    expect(blockTypes()).toEqual([
      'text',
      'text',
      'text+image',
      'text',
      'text',
      'text',
      'text+image',
      'text',
    ]);
    expect(loggedPrompts(agent!.log()).map((p) => p.images)).toEqual([0, 0, 1, 0, 0, 0, 1, 0]);
    expect(logEntries(agent!.log(), 'turn_mismatch')).toEqual([]);
    expect(logEntries(agent!.log(), 'no_turn')).toEqual([]);
    await expectNoLeak();
  });

  it('a number is checked by code, by button and by hotkey: no model call', async () => {
    const app = await launch({
      turns: [
        overviewTurn,
        stage(
          { check: 'number', expectedAnswer: { check: 'number', value: EXPECTED } },
          { check: 'number' },
        ),
      ],
    });
    await startButton(app).click();
    await nextButton(app).click();
    const id = await newFrameId(app);
    await stageFinished(1);
    const frame = answerFrame(app, id);
    const input = frame.getByRole('textbox', { name: 'Відповідь' });
    await input.fill('100');
    await frame.getByRole('radio', { name: 'Впевнено' }).check();
    await frame.getByRole('button', { name: 'Перевір' }).click();
    await expect.poll(() => verdict(app, id).getAttribute('data-verdict-status')).toBe('wrong');
    await expect.poll(() => inWindow(app, verdictPanel(id))).toBe(true);
    await expectNoLeak();

    // A second attempt, by the hotkey from the number field.
    await input.fill(String(EXPECTED));
    // The board handles `focusout` in a `setTimeout(0)`; a key sent before it has run would leave
    // the scroll to the verdict waiting for a blur. A timer queued here runs after that one.
    await app.page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
    await input.press('Control+Enter');
    await expect.poll(() => verdict(app, id).getAttribute('data-verdict-status')).toBe('correct');
    await expect.poll(() => inWindow(app, verdictPanel(id))).toBe(true);
    await idle();
    expect(blockTypes()).toEqual(['text', 'text']);
    expect((await rendererState(app)).turns.every((t) => t.kind === 'stage')).toBe(true);
    expect(await answerFrames(app).count()).toBe(1);
  });

  it('the agent dies in the middle of a lesson: stop, then a new lesson works', async () => {
    const app = await launch({
      session: { grandchild: true },
      turns: [
        overviewTurn,
        freehandStage,
        chatTurn,
        {
          steps: [
            { do: 'say', text: 'Зараз' },
            { do: 'crash', exitCode: 3 },
          ],
        },
      ],
    });
    await startButton(app).click();
    await nextButton(app).click();
    const first = await newFrameId(app);
    await stageFinished(1);
    await ask(app, QUESTION);
    await expect.poll(() => chatText(app)).toContain(ANSWER);
    const tree = agentTree();
    expect(tree.length).toBeGreaterThanOrEqual(3); // agent, its helper, our MCP server

    await ask(app, 'Ще одне питання');
    await expect.poll(() => chatText(app)).toContain('Процес агента завершився.');
    expect(await waitGone(tree)).toEqual([]);

    // A drawn answer needs the model: the student is told, nothing is started behind their back.
    const frame = answerFrame(app, first);
    await drawStroke(app, first);
    await frame.getByRole('radio', { name: 'Не дуже' }).check();
    await frame.getByRole('button', { name: 'Перевір' }).click();
    await expect.poll(() => chatText(app)).toContain('Сесію тютора завершено.');
    await idle();
    expect(sessions()).toHaveLength(1);
    expect(blockTypes()).toEqual(['text', 'text', 'text', 'text']);

    await stopButton(app).click();
    await expect.poll(() => chatText(app)).toContain('Урок зупинено.');
    const before = await frameIds(app);
    await startButton(app).click();
    await nextButton(app).click();
    await newFrameId(app, before);
    await stageFinished(2);
    await ask(app, QUESTION);
    await expect.poll(() => chatText(app)).toContain(ANSWER);
    expect(sessions()).toHaveLength(2);
    expect(new Set(sessions()).size).toBe(2);
    expect(wirePrompts().at(-1)!.sessionId).toBe(sessions()[1]);

    const second = agentTree();
    expect(second.length).toBeGreaterThanOrEqual(2); // else the wait below checks nothing
    await stopButton(app).click();
    expect(await waitGone(second)).toEqual([]);
  });

  it('advances from overview to summary with eight stage turns, plus a student question', async () => {
    const frameId = { $from: 'board_add_frame.id' };
    const title = (frame: string) => tool('board_add_frame', { element: { frame } });
    const line = (text: string) => tool('board_add_text', { frameId, element: { text } });
    const tasks = Array.from({ length: 5 }, (_, i) =>
      stage(
        { check: 'number', tolerance: 0, expectedAnswer: { check: 'number', value: EXPECTED } },
        { check: 'number' },
        `task-${i + 1}`,
      ),
    );
    const app = await launch({
      turns: [
        {
          steps: [
            title('Загальна картина'),
            line('Попит'),
            line('Ціна'),
            line('Дохід'),
            line('Зайвий рядок'),
          ],
        },
        tasks[0]!,
        chatTurn,
        ...tasks.slice(1),
        {
          steps: [
            title('Зсув'),
            tool('board_add_curve', {
              frameId,
              element: { curve: 'demand', shift: { from: 0, to: 20 } },
            }),
          ],
        },
        {
          steps: [title('Підсумок'), line('Вища ціна зменшує обсяг попиту за інших рівних умов.')],
        },
      ],
    });
    const next = nextButton(app);
    const latest = async () => (await rendererState(app)).lessons.at(-1);
    await startButton(app).click();
    await next.waitFor();
    expect(await latest()).toMatchObject({ now: 'read_step', task: null });
    expect((await latest())!.stages.slice(0, 2)).toMatchObject([
      { id: 'recap', status: 'skipped', skipReason: expect.any(String) as string },
      { id: 'overview', status: 'current' },
    ]);
    expect(wirePrompts()).toHaveLength(1);
    expect(
      logEntries(agent!.log(), 'mcp_call')
        .filter((e) => e.tool === 'board_add_text')
        .map((e) => e.isError),
    ).toEqual([false, false, false, true]);
    expect(JSON.stringify((await rendererState(app)).board)).not.toContain('Зайвий рядок');
    await expectNoLeak();
    for (let i = 1; i <= 5; i++) {
      const before = await frameIds(app);
      if (i === 1) await next.press('Enter');
      else await next.click();
      const id = await newFrameId(app, before);
      await stageFinished(i);
      await expect.poll(latest).toMatchObject({
        now: 'solve_task',
        task: { taskId: `task-${i}`, frameId: id },
        step: i <= 4 ? { current: i, total: 4 } : { current: 1, total: 2 },
      });
      expect((await latest())!.stages.find((stage) => stage.status === 'current')?.id).toBe(
        i <= 4 ? 'case' : 'live_graphs',
      );
      expect(await next.count()).toBe(0);
      if (i === 1) {
        await ask(app, QUESTION);
        await expect.poll(() => chatText(app)).toContain(ANSWER);
        expect((await latest())!.task?.frameId).toBe(id);
      }
      const answer = answerFrame(app, id);
      await answer.getByRole('textbox', { name: 'Відповідь' }).fill(String(EXPECTED));
      await answer.getByRole('radio', { name: 'Впевнено' }).check();
      await answer.getByRole('button', { name: 'Перевір' }).click();
      await expect.poll(() => verdict(app, id).getAttribute('data-verdict-status')).toBe('correct');
      await next.waitFor();
      expect(wirePrompts()).toHaveLength(i + 2); // overview, question and i tasks
    }
    await next.click();
    await expect
      .poll(latest, { timeout: 20_000 })
      .toMatchObject({ now: 'read_step', task: null, controls: ['next'] });
    expect(wirePrompts()).toHaveLength(8);
    await next.click();
    await app.page.getByText('урок добігає кінця', { exact: true }).waitFor();
    expect(await next.count()).toBe(0);
    await idle();
    const state = await rendererState(app);
    expect(state.lessons.at(-1)!.stages.map((s) => s.status)).toEqual([
      'skipped',
      'done',
      'done',
      'done',
      'done',
    ]);
    expect(
      state.app.filter((e) => e.type === 'lesson_stage_changed').map((e) => e.stageId),
    ).toEqual(['overview', 'case', 'live_graphs', 'summary']);
    expect(
      state.turns.flatMap((t) =>
        t.kind === 'stage' && t.state === 'finished' ? [t.taskReady] : [],
      ),
    ).toEqual([undefined, true, true, true, true, true, undefined, undefined]);
    expect(await chatText(app)).not.toContain('Тютор не дав задачі.');
    expect(blockTypes()).toEqual(Array<string>(9).fill('text'));
    expect(logEntries(agent!.log(), 'turn_mismatch')).toEqual([]);
    expect(logEntries(agent!.log(), 'no_turn')).toEqual([]);
  });

  it('three failed attempts open «Далі»; the lesson goes on with an unsolved task', async () => {
    const number = (taskId: string) =>
      stage(
        { check: 'number', tolerance: 0, expectedAnswer: { check: 'number', value: EXPECTED } },
        { check: 'number' },
        taskId,
      );
    const app = await launch({ turns: [overviewTurn, number('task-1'), number('task-2')] });
    const next = nextButton(app);
    const latest = async () => (await rendererState(app)).lessons.at(-1);
    await startButton(app).click();
    await next.click();
    const first = await newFrameId(app);
    await stageFinished(1);

    const frame = answerFrame(app, first);
    await frame.getByRole('radio', { name: 'Впевнено' }).check();
    for (const attempt of [1, 2, 3]) {
      await expect.poll(latest).toMatchObject({ task: { taskId: 'task-1' }, controls: [] });
      expect(await next.count()).toBe(0);
      await frame.getByRole('textbox', { name: 'Відповідь' }).fill(String(attempt));
      await frame.getByRole('button', { name: 'Перевір' }).click();
      await expect
        .poll(async () => (await rendererState(app)).app.filter((e) => e.type === 'task_wrong'))
        .toHaveLength(attempt);
      expect(await verdict(app, first).getAttribute('data-verdict-status')).toBe('wrong');
    }
    await next.waitFor();
    expect(await latest()).toMatchObject({
      ...{ now: 'fix_answer', controls: ['next'], step: { current: 1, total: 4 } },
      task: { taskId: 'task-1', frameId: first },
    });
    await idle();
    expect(wirePrompts()).toHaveLength(2); // failing asks the model nothing
    await expectNoLeak();

    await next.click();
    const second = await newFrameId(app, [first]);
    await stageFinished(2);
    await expect.poll(latest).toMatchObject({
      ...{ now: 'solve_task', controls: [], step: { current: 2, total: 4 } },
      task: { taskId: 'task-2', frameId: second },
    });
    expect(blockTypes()).toEqual(['text', 'text', 'text']);
    // The tutor is told that the task stayed unsolved.
    expect(wirePrompts()[2]!.prompt[0]!.text).toContain('(`task-1`) студент не розвʼязав');
    expect((await rendererState(app)).app.filter((e) => e.type === 'task_correct')).toEqual([]);
    expect(logEntries(agent!.log(), 'no_turn')).toEqual([]);
  });

  // The same check on its own, at exactly 1280x800 (BOARD-17).
  describe.skipIf(process.platform === 'darwin')('the verdict at the default window size', () => {
    let frameId: string;
    afterAll(cleanup); // also when the setup fails
    // Setup outside the test, so that only the check below is allowed to fail.
    beforeAll(async () => {
      const app = await launch({ turns: [overviewTurn, freehandStage, checkTurn] });
      await startButton(app).click();
      await nextButton(app).click();
      frameId = await newFrameId(app);
      await stageFinished(1);
      await drawStroke(app, frameId);
      const frame = answerFrame(app, frameId);
      await frame.getByRole('radio', { name: 'Не дуже' }).check();
      await frame.getByRole('button', { name: 'Перевір' }).click();
      await verdict(app, frameId).waitFor();
    });

    it('is in view without any action of the student', async () => {
      await expect.poll(() => inWindow(tutor!, verdictPanel(frameId))).toBe(true);
    });
  });
});
