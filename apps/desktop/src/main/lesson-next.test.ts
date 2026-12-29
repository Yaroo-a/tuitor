// `lesson:next` and `lesson:state` (SHELL-33): the lesson goes on only by a click of the student.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BoardCommand, BoardCommandResult, PrimitiveKind } from '@tutor/contracts';
import { M1_TOOL_NAMES } from '@tutor/mcp-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardCommandHandler } from './board-ipc-server.js';
import type { LessonHostDeps } from './lesson-host.js';
import {
  added,
  answerFrame,
  beginCase,
  blocks,
  COURSE,
  createLessons,
  endOverview,
  frame,
  OPTIONS,
  setTask,
} from './lesson-test-support.js';

let dir: string;
const hosts: { shutdown: () => Promise<void> }[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tutor-next-'));
});
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.shutdown();
  rmSync(dir, { recursive: true, force: true });
});

async function started(overrides: Partial<LessonHostDeps> = {}) {
  const made = createLessons(dir, overrides);
  hosts.push(made.host);
  await made.host.start();
  const lesson = await made.lessons.start({ courseId: COURSE.id });
  const { lessons, states } = made;
  const explain = () => endOverview(made);
  const session = made.sessions[0]!;
  const state = () => states.at(-1)!;
  /** What the window sends: the step it shows. */
  const next = () =>
    lessons.next({
      lessonId: lesson.lessonId,
      stageId: state().stages.find((stage) => stage.status === 'current')?.id ?? 'summary',
      step: state().step?.current ?? null,
    });
  const now = (expected: string | undefined) =>
    vi.waitFor(() => expect(state().now).toBe(expected));
  /** The tutor gives a task in the running turn and the turn ends. */
  const giveTask = async (taskId: string) => {
    await expect(setTask(lessons, taskId)).resolves.toMatchObject({ ok: true });
    const drawn = await lessons.handleBoardCommand(answerFrame(OPTIONS, taskId));
    if (!drawn.ok || drawn.data.method !== 'add') throw new Error('no answer frame');
    session.end();
    await now('solve_task');
    return drawn.data.output.id;
  };
  const answer = (taskId: string, frameId: string, optionId: 'a' | 'b') =>
    lessons.check({
      ...{ lessonId: lesson.lessonId, taskId, frameId, confidence: 'confident' },
      answer: { check: 'choice', optionId },
    });
  return { ...made, lesson, session, explain, state, next, now, giveTask, answer };
}

const inCase = async (overrides: Partial<LessonHostDeps> = {}) => {
  const made = await started(overrides);
  await beginCase(made, made.lesson);
  return made;
};

const text = (line: string, frameId = 't1'): BoardCommand => ({
  method: 'add',
  input: { frameId, element: { text: line } },
});

describe('lesson:next', () => {
  it('goes from the first stage that is not skipped to the end, one turn per click', async () => {
    const made = await started();
    const { lessons, lesson, session, explain, state, next, now, giveTask, answer } = made;
    const { events, turns } = made;
    // The prompt names only tools our MCP server has.
    expect(M1_TOOL_NAMES).not.toContain('board_add_series');
    expect(session.prompts[0]).toContain('board_add_curve');
    expect(session.prompts[0]).not.toContain('board_add_series');
    expect(state()).toMatchObject({
      ...{ lessonId: lesson.lessonId, courseId: COURSE.id, now: 'tutor_works', controls: [] },
    });
    expect(state().stages.slice(0, 2)).toMatchObject([
      { id: 'recap', status: 'skipped' },
      { id: 'overview', status: 'current' },
    ]);
    await explain();
    await now('read_step');

    for (let i = 1; i <= 5; i += 1) {
      const taskId = `task-${i}`;
      expect(next()).toEqual({ moved: true });
      expect(session.prompts).toHaveLength(i + 1);
      const frameId = await giveTask(taskId);
      expect(state()).toMatchObject({
        task: { taskId, frameId },
        step: i <= 4 ? { current: i, total: 4 } : { current: 1, total: 2 },
        controls: [],
      });
      await expect(answer(taskId, frameId, 'a')).resolves.toMatchObject({
        verdict: { status: 'correct' },
      });
      // The answer alone starts nothing.
      expect(state()).toMatchObject({ task: null, controls: ['next'] });
      expect(session.prompts).toHaveLength(i + 1);
    }
    expect(next()).toEqual({ moved: true });
    // A curve alone is an explanation too: here the tutor shows what the student has predicted.
    const curve: BoardCommand = {
      method: 'add',
      input: { frameId: 't1', element: { curve: 'demand', shift: { from: 0, to: 20 } } },
    };
    await expect(lessons.handleBoardCommand(curve)).resolves.toMatchObject({ ok: true });
    session.end();
    await now('read_step');
    expect(next()).toEqual({ moved: true });
    await lessons.handleBoardCommand(text('Підсумок'));
    session.end();
    await now('lesson_ending');

    expect(state()).toMatchObject({ task: null, step: null, controls: [] });
    expect(next()).toEqual({ moved: false, reason: 'step_mismatch' });
    expect(session.prompts).toHaveLength(8);
    expect(turns.filter((turn) => turn.state === 'started')).toHaveLength(8);
    expect(turns.flatMap((t) => (t.state === 'finished' ? [t.taskReady] : []))).toEqual(
      // A turn that only explains does not say that a task is missing.
      [undefined, true, true, true, true, true, undefined, undefined],
    );
    const stageIds = ['overview', 'case', 'live_graphs', 'summary'];
    expect(events.filter((event) => event.type === 'lesson_stage_changed')).toMatchObject(
      stageIds.map((stageId, i) => ({
        ...{ stageId, lessonId: lesson.lessonId, stageCount: 5, stageIndex: i + 1 },
        ...(i === 0 ? {} : { previousStageId: stageIds[i - 1] }),
      })),
    );
  });

  it('refuses a second click, a stale step, an open task and another lesson: no turn', async () => {
    const { lessons, lesson, session, state, next, giveTask, answer } = await inCase();
    const { lessonId } = lesson;
    const refused = (reason: string) => ({ moved: false, reason });
    expect(next()).toEqual(refused('tutor_busy'));
    expect(lessons.next({ lessonId, stageId: 'overview', step: null })).toEqual(
      refused('step_mismatch'),
    );
    expect(lessons.next({ lessonId, stageId: 'case', step: 2 })).toEqual(refused('step_mismatch'));
    expect(lessons.next({ lessonId: 'other', stageId: 'case', step: 1 })).toEqual(
      refused('no_lesson'),
    );
    const frameId = await giveTask('task-1');
    expect(next()).toEqual(refused('task_open'));
    await answer('task-1', frameId, 'b');
    expect(state()).toMatchObject({ now: 'fix_answer', controls: [] });
    expect(next()).toEqual(refused('task_open'));
    expect(session.prompts).toHaveLength(2);

    await lessons.stopLesson(lessonId);
    expect(next()).toEqual(refused('no_lesson'));
  });

  it('opens after three failed attempts; the task stays open until the click', async () => {
    const { lesson, lessons, session, state, next, giveTask, answer, events } = await inCase();
    const frameId = await giveTask('task-1');
    for (const attempt of [1, 2, 3]) {
      expect(next()).toEqual({ moved: false, reason: 'task_open' });
      await expect(answer('task-1', frameId, 'b')).resolves.toMatchObject({
        verdict: { status: 'wrong' },
      });
      expect(state()).toMatchObject({
        ...{ now: 'fix_answer', task: { taskId: 'task-1' }, step: { current: 1 } },
        controls: attempt < 3 ? [] : ['next'],
      });
    }
    // Failing starts nothing by itself.
    expect(session.prompts).toHaveLength(2);
    expect(next()).toEqual({ moved: true });
    expect(state()).toMatchObject({ now: 'tutor_works', task: null, step: { current: 2 } });
    expect(session.prompts).toHaveLength(3);
    await expect(answer('task-1', frameId, 'a')).rejects.toMatchObject({ code: 'no_task' });
    await giveTask('task-2');
    expect(events.filter((e) => e.type === 'task_wrong')).toHaveLength(3);
    expect(events.filter((e) => e.type === 'task_correct')).toEqual([]);
    await lessons.stopLesson(lesson.lessonId);
  });

  it('is refused when the agent is gone', async () => {
    const { session, explain, state, next, now } = await started();
    await explain();
    await now('read_step');
    session.crash();
    expect(state().controls).toEqual(['next']);
    expect(next()).toEqual({ moved: false, reason: 'lesson_paused' });
    expect(session.prompts).toHaveLength(1);
  });

  it('gives the overview again when only a frame is on the board', async () => {
    const { lessons, session, explain, state, next, now } = await started();
    await lessons.handleBoardCommand(frame);
    session.end();
    await now(undefined);
    expect(state().controls).toEqual(['next']);
    expect(next()).toEqual({ moved: true });
    expect(state().stages[1]).toMatchObject({ id: 'overview', status: 'current' });
    await explain();
    await now('read_step');
    expect(session.prompts).toHaveLength(2);
  });

  it('gives the step again when its task did not appear', async () => {
    const { session, state, next, now, giveTask, events } = await inCase();
    session.end();
    await now(undefined);
    expect(state()).toMatchObject({ step: { current: 1 }, task: null, controls: ['next'] });
    const before = events.length;
    expect(next()).toEqual({ moved: true });
    expect(state()).toMatchObject({ step: { current: 1 }, now: 'tutor_works' });
    await giveTask('task-1');
    expect(events).toHaveLength(before);
  });

  it('a check waits for the turn of its own step', async () => {
    const { lessons, session, next, giveTask, answer } = await inCase();
    await answer('task-1', await giveTask('task-1'), 'a');
    next();
    await setTask(lessons, 'task-2');
    const drawn = await lessons.handleBoardCommand(answerFrame(OPTIONS, 'task-2'));
    const { id } = (drawn as Extract<BoardCommandResult, { ok: true }>).data.output as {
      id: string;
    };
    let done = false;
    const checked = answer('task-2', id, 'a').finally(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(done).toBe(false);
    session.end();
    await expect(checked).resolves.toMatchObject({ verdict: { status: 'correct' } });
  });

  it('a chat question in the middle of a step leaves the step alone', async () => {
    const { host, session, state, giveTask, answer, states } = await inCase();
    const frameId = await giveTask('task-1');
    const before = states.length;
    const chat = host.prompt('s1', blocks('why?'));
    session.end();
    await chat;
    expect(states).toHaveLength(before);
    await answer('task-1', frameId, 'a');
    expect(state().controls).toEqual(['next']);
  });
});

describe('what is on the board after a turn', () => {
  // A new kind of element does not compile until it is here.
  const contents: Record<Exclude<PrimitiveKind, 'frame' | 'answer' | 'annotation'>, unknown> = {
    text: { text: 'Y = C + I + G', latex: true },
    curve: { curve: 'demand', shift: { from: 0, to: 20 } },
    series: { series: 'inflation', country: 'UA', years: [2015, 2025] },
    slide: { slide: 'lecture5.pdf', page: 12 },
    image: { image: 'market', license: 'free' },
    diagram: { diagram: 'mermaid', src: 'graph TD; A-->B' },
  };

  it.each(Object.entries(contents))('%s alone is an explanation', async (_kind, content) => {
    const { lessons, session, now } = await started();
    const command = { method: 'add', input: { frameId: 't1', element: content } } as BoardCommand;
    await expect(lessons.handleBoardCommand(command)).resolves.toMatchObject({ ok: true });
    session.end();
    await now('read_step');
  });

  it.each([
    ['nothing', null],
    ['a frame', frame],
    ['a refused curve', { frameId: 't1', element: contents.curve }],
  ])('%s is not, and the log says why', async (name, drawn) => {
    const refusal: BoardCommandResult = {
      ok: false,
      error: { code: 'timeout', message: 'no answer' },
    };
    const { lessons, session, logger } = await started(
      name === 'a refused curve' ? { drawOnBoard: () => Promise.resolve(refusal) } : {},
    );
    if (drawn) {
      const command = 'method' in drawn ? drawn : { method: 'add', input: drawn };
      await lessons.handleBoardCommand(command as BoardCommand);
    }
    session.end();
    await vi.waitFor(() =>
      expect(logger.lines.join('\n')).toContain('stage ended as stalled (nothing_on_board)'),
    );
  });
});

describe('«Next» while a check of the task it leaves waits for the picture', () => {
  it.each([
    ['before the new task is there', 'no_task'],
    ['when the new task is there', 'task_mismatch'],
  ])('the old check is refused %s', async (_name, code) => {
    let ids = 0;
    let show!: (result: BoardCommandResult) => void;
    const snapshot = (frameId: string): BoardCommandResult => ({
      ok: true,
      data: {
        method: 'snapshotFrame',
        output: {
          ...{ frameId, answer: null },
          image: { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB' },
        },
      },
    });
    let hold = false;
    const { lessons, lesson, session, events, state, next, now } = await inCase({
      drawOnBoard: (command) => {
        if (command.method !== 'snapshotFrame') return Promise.resolve(added(`t${++ids}`));
        const { frameId } = command.input;
        if (!hold) return Promise.resolve(snapshot(frameId));
        return new Promise((resolve) => (show = () => resolve(snapshot(frameId))));
      },
    });
    const giveDrawing = async (taskId: string) => {
      const task = { id: taskId, conceptId: 'demand', prompt: 'Draw it.', check: 'freehand' };
      await expect(
        lessons.handleTool('lesson_set_micro_task', { task: { ...task, rubric: 'Direction.' } }),
      ).resolves.toMatchObject({ ok: true });
      const drawn = await lessons.handleBoardCommand({
        method: 'add',
        input: { frameId: 't1', element: { answer: taskId, check: 'freehand' } },
      });
      if (!drawn.ok || drawn.data.method !== 'add') throw new Error('no answer frame');
      session.end();
      await now('solve_task');
      return drawn.data.output.id;
    };
    const frameId = await giveDrawing('task-1');
    const check = () =>
      lessons.check({
        ...{ lessonId: lesson.lessonId, taskId: 'task-1', frameId },
        ...{ confidence: 'unsure', answer: null },
      });
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const checked = check();
      await vi.waitFor(() => expect(session.prompts).toHaveLength(2 + attempt));
      await lessons.handleTool('submit_verdict', {
        ...{ taskId: 'task-1', frameId, status: 'wrong', summary: 'Not there yet.' },
      });
      session.end();
      await expect(checked).resolves.toMatchObject({ verdict: { status: 'wrong' } });
    }
    await vi.waitFor(() => expect(state().controls).toEqual(['next']));

    hold = true;
    const old = check();
    const outcome = old.then(
      () => 'verdict',
      (error: unknown) => (error as { code: string }).code,
    );
    await vi.waitFor(() => expect(show).toBeTypeOf('function'));
    expect(next()).toEqual({ moved: true });
    if (code === 'task_mismatch') await giveDrawing('task-2');
    const before = state();
    show(snapshot(frameId));
    await expect(outcome).resolves.toBe(code);
    // The new step does not notice: no turn, no attempt, no event about it.
    expect(session.prompts).toHaveLength(6);
    expect(events.filter((event) => event.type.startsWith('task_'))).toHaveLength(3);
    expect(state()).toMatchObject({ step: { current: 2 }, now: before.now, task: before.task });
  });
});

describe('text of a step', () => {
  it('a fourth line is refused before drawing; a failed drawing does not use the limit', async () => {
    const failure: BoardCommandResult = {
      ok: false,
      error: { code: 'timeout', message: 'no answer' },
    };
    const draw = vi.fn<BoardCommandHandler>(() => Promise.resolve(added('e1')));
    const { lessons, session, next, giveTask, answer } = await inCase({ drawOnBoard: draw });
    draw.mockResolvedValueOnce(failure);
    await expect(lessons.handleBoardCommand(text('lost'))).resolves.toEqual(failure);
    for (const line of ['one', 'two', 'three']) {
      await expect(lessons.handleBoardCommand(text(line))).resolves.toMatchObject({ ok: true });
    }
    const drawn = draw.mock.calls.length;
    await expect(lessons.handleBoardCommand(text('four'))).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'invalid_input',
        message: expect.stringContaining('(theory_too_long)') as string,
      },
    });
    expect(draw).toHaveBeenCalledTimes(drawn);
    await expect(lessons.handleBoardCommand(text('one', 't2'))).resolves.toMatchObject({
      ok: true,
    });

    // The next step has its own frames.
    await answer('task-1', await giveTask('task-1'), 'a');
    next();
    expect(session.prompts).toHaveLength(3);
    await expect(lessons.handleBoardCommand(text('one', 't3'))).resolves.toMatchObject({
      ok: true,
    });
  });

  it('a chat answer is not limited', async () => {
    const { host, lessons, session, giveTask } = await inCase();
    await giveTask('task-1');
    const chat = host.prompt('s1', blocks('why?'));
    for (const line of ['1', '2', '3', '4']) {
      await expect(lessons.handleBoardCommand(text(line))).resolves.toMatchObject({ ok: true });
    }
    session.end();
    await chat;
  });
});

it('a task call that waited until the next step is not taken for a task of that step', async () => {
  let finish!: (result: BoardCommandResult) => void;
  const draw = vi.fn<BoardCommandHandler>(() => Promise.resolve(added('t1')));
  const { host, lessons, session, now, next } = await inCase({ drawOnBoard: draw });
  draw.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const slow = lessons.handleBoardCommand(frame);
  const late = setTask(lessons, 'task-1');
  session.end();
  await now(undefined);
  expect(next()).toEqual({ moved: true });
  expect(host.currentTurn()?.kind).toBe('stage');
  finish(added('t1'));
  await slow;
  await expect(late).resolves.toMatchObject({ ok: false, error: { code: 'no_active_turn' } });
  await expect(setTask(lessons, 'task-1')).resolves.toMatchObject({ ok: true });
});
