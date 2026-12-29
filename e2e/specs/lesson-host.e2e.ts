// Moved from scripts/e2e/ (SHELL-03/08/09) by QA-02.
// SHELL-08 e2e: `lesson:start` / `lesson:stop` in the built app with the fake ACP agent, our MCP
// server process and the real <Board/>. No model, no network.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ScenarioInput } from '@tutor/testkit';
import { DESKTOP_DIR, launchTutorApp, type TutorApp } from '@tutor/testkit/electron';
import { afterEach, describe, expect, it } from 'vitest';
import {
  courseConfig,
  descendants,
  invoke,
  overviewTurn,
  recordPushes,
  rendererState,
  startCase,
  startLesson,
  waitGone,
} from './helpers.js';

type Step = NonNullable<ScenarioInput['turns']>[number]['steps'][number];

const HINT = 'Secret hint 7f3';
const OPTIONS = [
  { id: 'up', label: 'Зросте' },
  { id: 'down', label: 'Впаде' },
];
const tool = (name: string, input: Record<string, unknown>): Step => ({
  do: 'tool',
  server: 'tutor',
  name,
  input,
});
const addFrame = tool('board_add_frame', { element: { frame: 'Крок 1: попит' } });
const setTask = tool('lesson_set_micro_task', {
  task: {
    id: 'task-1',
    conceptId: 'demand',
    prompt: 'Що станеться з ціною?',
    check: 'choice',
    options: OPTIONS,
    expectedAnswer: { check: 'choice', optionId: 'up' },
    hints: [{ level: 'hint', text: HINT }],
  },
});
const answerFrame = (options: typeof OPTIONS) =>
  tool('board_add_answer_frame', {
    frameId: { $from: 'board_add_frame.id' },
    element: { answer: 'task-1', check: 'choice', options },
  });
const otherOptions = [OPTIONS[0]!, { id: 'same', label: 'Не зміниться' }];

const OUT_TEMPLATES = join(DESKTOP_DIR, 'out/main/lesson/templates');

describe('lesson host (SHELL-08)', () => {
  let tutor: TutorApp | undefined;
  const extraFiles: string[] = [];
  afterEach(async () => {
    await tutor?.close();
    tutor = undefined;
    for (const file of extraFiles.splice(0)) rmSync(file, { force: true });
  });

  const launch = (steps: Step[], withOverview = false): Promise<TutorApp> =>
    launchTutorApp({
      config: courseConfig,
      scenario: { turns: withOverview ? [overviewTurn, { steps }] : [{ steps }] },
    });
  const answerFrames = () => tutor!.page.locator('[data-answer-frame-id]');
  const mcpCalls = () =>
    tutor!
      .agent!.log()
      .filter((e) => e.event === 'mcp_call')
      .map((e) => `${String(e.tool)}:${e.isError ? 'error' : 'ok'}`);
  const stageEnd = async (count = 1) => {
    await expect
      .poll(
        async () =>
          (await rendererState(tutor!)).turns.filter(
            (t) => t.kind === 'stage' && t.state === 'finished',
          ).length,
        { timeout: 20_000 },
      )
      .toBe(count);
    return (await rendererState(tutor!)).turns.at(-1)!;
  };
  const mainLog = () => readFileSync(join(tutor!.userData, 'logs', 'main.log'), 'utf8');

  it('the stage sets a task and an answer frame; lesson:stop leaves no processes', async () => {
    tutor = await launch(
      [
        addFrame,
        setTask,
        tool('board_annotate', { annotate: 't1', kind: 'highlight' }), // outside the M1 list
        answerFrame(otherOptions),
        answerFrame(OPTIONS),
      ],
      true,
    );
    await recordPushes(tutor);
    const lesson = await startCase(tutor);
    expect(lesson).toMatchObject({ courseId: courseConfig.courses[0]!.id, templateId: 'default' });
    await expect(startLesson(tutor)).rejects.toThrow('[lesson_active]');

    expect(await stageEnd(2)).toMatchObject({ kind: 'stage', taskReady: true });
    await expect.poll(mainLog).toContain('stage ended as awaiting_answer');
    expect(mcpCalls()).toEqual([
      'board_add_frame:ok', // overview
      'board_add_text:ok',
      'board_add_frame:ok',
      'lesson_set_micro_task:ok',
      'board_add_answer_frame:error',
      'board_add_answer_frame:ok',
    ]);
    const permissions = tutor
      .agent!.log()
      .filter((e) => e.event === 'permission')
      .map((e) => (e.outcome as { optionId?: string }).optionId);
    expect(permissions).toEqual([
      ...['allow', 'allow'], // overview
      ...['allow', 'allow', 'reject', 'allow', 'allow'],
    ]);

    await expect.poll(() => answerFrames().count()).toBe(1);
    expect(await answerFrames().first().getAttribute('data-check-type')).toBe('choice');
    const pushes = await rendererState(tutor);
    expect(pushes.board).toHaveLength(4);
    for (const text of [JSON.stringify(pushes), mainLog()]) {
      expect(text).not.toContain(HINT);
      expect(text).not.toContain('expectedAnswer');
    }

    const mainPid = tutor.app.process().pid!;
    const agentTree = descendants(mainPid).filter((p) => /fake-agent|mcp-server\.js/.test(p.args));
    expect(agentTree.length).toBeGreaterThanOrEqual(2);
    await expect(invoke(tutor, 'lesson:stop', { lessonId: lesson.lessonId })).resolves.toEqual({
      saved: false,
    });
    expect(await waitGone(agentTree.map((p) => p.pid))).toEqual([]);
    expect(tutor.app.windows()).toHaveLength(1);
  });

  it('options that differ from the task are refused before drawing: no answer frame', async () => {
    tutor = await launch([addFrame, setTask, answerFrame(otherOptions)], true);
    await recordPushes(tutor);
    await startCase(tutor);
    expect(await stageEnd(2)).toMatchObject({ kind: 'stage', taskReady: false });
    expect(mcpCalls().at(-1)).toBe('board_add_answer_frame:error');
    // After the overview only the tutor frame was ever sent to the board.
    expect((await rendererState(tutor)).board.slice(2).map((p) => p.command)).toEqual([
      { method: 'add', input: { element: { frame: 'Крок 1: попит' } } },
    ]);
    expect(await answerFrames().count()).toBe(0);
  });

  it('a reload ends the lesson and its processes, a blocked navigation does not', async () => {
    tutor = await launch([addFrame, { do: 'hang' }]);
    await recordPushes(tutor);
    const first = await startLesson(tutor);
    await expect.poll(mcpCalls).toEqual(['board_add_frame:ok']);
    const mainPid = tutor.app.process().pid!;
    const agentPids = () =>
      descendants(mainPid)
        .filter((p) => /fake-agent|mcp-server\.js/.test(p.args))
        .map((p) => p.pid);
    const before = agentPids();
    expect(before.length).toBeGreaterThanOrEqual(2);

    await tutor.page.evaluate(() => {
      location.href = 'https://example.invalid/';
    });
    await new Promise((r) => setTimeout(r, 500));
    await expect(startLesson(tutor)).rejects.toThrow('[lesson_active]');

    // What Ctrl+R does.
    const loaded = tutor.page.waitForEvent('load');
    await tutor.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.webContents.reload();
    });
    await loaded;
    const second = await startLesson(tutor);
    expect(second.lessonId).not.toBe(first.lessonId);
    expect(await waitGone(before)).toEqual([]);
    expect(agentPids().length).toBeGreaterThanOrEqual(1);
  });

  // Kills the renderer on purpose: only on CI runners, never on a person's machine.
  it.runIf(process.env['CI'])(
    'a dead renderer ends the lesson and its processes, the app stays alive',
    async () => {
      tutor = await launch([addFrame, { do: 'hang' }]);
      await startLesson(tutor);
      await expect.poll(mcpCalls).toEqual(['board_add_frame:ok']);
      const agentPids = descendants(tutor.app.process().pid!)
        .filter((p) => /fake-agent|mcp-server\.js/.test(p.args))
        .map((p) => p.pid);
      expect(agentPids.length).toBeGreaterThanOrEqual(2);
      const rendererPid = await tutor.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.webContents.getOSProcessId(),
      );
      process.kill(rendererPid, 'SIGKILL');
      expect(await waitGone(agentPids)).toEqual([]);
      expect(mainLog()).toContain('renderer gone');
      expect(
        await tutor.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
      ).toBe(1);
    },
  );

  it('reads templates from out/main; a broken one or an unknown course starts no CLI', async () => {
    const template = JSON.parse(readFileSync(join(OUT_TEMPLATES, 'default.json'), 'utf8')) as {
      id: string;
      description: string;
    };
    const marker = 'Шаблон лише з out/main';
    const files = {
      'e2e-broken': '{ "id": ',
      'e2e-marker': JSON.stringify({ ...template, id: 'e2e-marker', description: marker }),
    };
    for (const [id, text] of Object.entries(files)) {
      const file = join(OUT_TEMPLATES, `${id}.json`);
      extraFiles.push(file);
      writeFileSync(file, text);
    }
    tutor = await launch([]);
    await recordPushes(tutor);
    await expect(startLesson(tutor, { templateId: 'e2e-broken' })).rejects.toThrow(
      '[template_error]',
    );
    await expect(invoke(tutor, 'lesson:start', { courseId: 'other' })).rejects.toThrow(
      '[unknown_course]',
    );
    expect(tutor.agent!.log()).toEqual([]);
    expect(mainLog()).not.toContain(OUT_TEMPLATES);

    await startLesson(tutor, { templateId: 'e2e-marker' });
    await stageEnd();
    const prompts = tutor.agent!.log().filter((e) => e.event === 'prompt');
    expect(prompts).toHaveLength(1);
    expect(JSON.stringify(prompts[0])).toContain(marker);
    // The prompt files come from out/main as well.
    const system = readFileSync(join(OUT_TEMPLATES, '../prompts/tutor-system.md'), 'utf8');
    expect(JSON.stringify(prompts[0])).toContain(system.split(/\r?\n/)[0]);
  });
});
