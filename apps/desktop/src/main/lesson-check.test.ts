import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  BoardCommand,
  BoardCommandResult,
  LessonCheckRequest,
  PromptResult,
} from '@tutor/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardCommandHandler } from './board-ipc-server.js';
import { serviceHostAgentDeps } from './handlers.js';
import type { LessonHostDeps } from './lesson-host.js';
import {
  added,
  beginCase,
  answerFrame,
  blocks,
  COURSE,
  createLessons,
  frame,
  setTask,
  type FakeSession,
} from './lesson-test-support.js';
import type { ServiceHost } from './service-host.js';

let dir: string;
const hosts: ServiceHost[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tutor-check-'));
});
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((h) => h.shutdown()));
  rmSync(dir, { recursive: true, force: true });
});

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
const RUBRIC = 'Rubric 7f3: names the direction of the shift.';
const freehandTask = {
  task: {
    ...{ id: 'task-1', conceptId: 'demand', prompt: 'Намалюй зсув попиту.' },
    ...{ check: 'freehand', rubric: RUBRIC },
  },
};
const freehandFrame: BoardCommand = {
  method: 'add',
  input: { frameId: 't1', element: { answer: 'task-1', check: 'freehand' } },
};
const snapshotOf = (frameId: string): BoardCommandResult => ({
  ok: true,
  data: {
    method: 'snapshotFrame',
    output: { frameId, image: { mimeType: 'image/png', data: PNG }, answer: null },
  },
});

/** Draws elements `t1`, `t2`, ... and answers snapshots; both can be overridden per call. */
function fakeBoard() {
  let ids = 0;
  const draw = vi.fn<BoardCommandHandler>(() => Promise.resolve(added(`t${++ids}`)));
  const snapshot = vi.fn((frameId: string) => Promise.resolve(snapshotOf(frameId)));
  const handler: BoardCommandHandler = (command, options) =>
    command.method === 'snapshotFrame' ? snapshot(command.input.frameId) : draw(command, options);
  return { draw, snapshot, handler };
}

/** A lesson whose stage has set one task with the answer frame `t1`. */
async function readyLesson(
  kind: 'choice' | 'freehand',
  { endStage = true, ...overrides }: Partial<LessonHostDeps> & { endStage?: boolean } = {},
) {
  const board = fakeBoard();
  const made = createLessons(dir, { drawOnBoard: board.handler, ...overrides });
  hosts.push(made.host);
  await made.host.start();
  const lesson = await made.lessons.start({ courseId: COURSE.id });
  await beginCase(made, lesson);
  made.events.length = 0; // Assertions below concern only verdict events.
  const session = made.sessions[0]!;
  const { lessons } = made;
  if (kind === 'choice') {
    await setTask(lessons);
    await lessons.handleBoardCommand(answerFrame());
  } else {
    await lessons.handleTool('lesson_set_micro_task', freehandTask);
    await lessons.handleBoardCommand(freehandFrame);
  }
  if (endStage) {
    session.end();
    await vi.waitFor(() =>
      expect(made.logger.lines.join('\n')).toContain('stage ended as awaiting_answer'),
    );
  }
  const request = (extra: Partial<LessonCheckRequest> = {}): LessonCheckRequest => ({
    ...{ lessonId: lesson.lessonId, taskId: 'task-1', frameId: 't1', confidence: 'unsure' },
    answer: kind === 'choice' ? { check: 'choice', optionId: 'a' } : null,
    ...extra,
  });
  const check = (extra?: Partial<LessonCheckRequest>) => lessons.check(request(extra));
  const submit = (status: string, extra: Record<string, unknown> = {}) =>
    lessons.handleTool('submit_verdict', {
      ...{ taskId: 'task-1', frameId: 't1', status, summary: 'Подивись на напрямок.' },
      ...extra,
    });
  /** "Stop" in the chat: the `agent:cancel` handler. */
  const stop = async () =>
    serviceHostAgentDeps(made.host, lessons).agentCancel({ sessionId: session.sessionId });
  return { ...made, lesson, session, board, check, submit, stop };
}
const choose = (optionId: string) => ({ answer: { check: 'choice' as const, optionId } });
const prompted = (session: FakeSession, count: number) =>
  vi.waitFor(() => expect(session.prompts).toHaveLength(count));
const code = (value: string) => ({ name: 'LessonHostError', code: value });
const refused = (value: string) => ({ ok: false, error: { code: value } });

describe('lesson:check by code', () => {
  it('returns the verdict and emits an event, without the model', async () => {
    const { check, session, events, lesson, board } = await readyLesson('choice');
    await expect(check(choose('b'))).resolves.toMatchObject({
      verdict: { taskId: 'task-1', frameId: 't1', status: 'wrong', checkedBy: 'code' },
    });
    await expect(check({ confidence: 'confident' })).resolves.toMatchObject({
      verdict: { status: 'correct' },
    });
    const common = {
      ...{ courseId: COURSE.id, lessonId: lesson.lessonId, taskId: 'task-1', conceptId: 'demand' },
      ...{ checkedBy: 'code', hintLevel: 'none' },
    };
    expect(events).toMatchObject([
      { ...common, type: 'task_wrong', confidence: 'unsure', attempt: 1 },
      { ...common, type: 'task_correct', confidence: 'confident', attempt: 2 },
    ]);
    await expect(check()).rejects.toMatchObject(code('task_already_correct'));
    expect(events).toHaveLength(2);
    expect(session.prompts).toHaveLength(2); // overview and first case step
    expect(board.snapshot).not.toHaveBeenCalled();
  });

  it('refuses a foreign lesson, task or frame and an answer of another type', async () => {
    const { check, events } = await readyLesson('choice');
    await expect(check({ lessonId: 'other' })).rejects.toMatchObject(code('no_lesson'));
    await expect(check({ taskId: 'other' })).rejects.toMatchObject(code('task_mismatch'));
    await expect(check({ frameId: 't9' })).rejects.toMatchObject(code('frame_mismatch'));
    await expect(check({ answer: null })).rejects.toMatchObject(code('invalid_answer'));
    await expect(check({ answer: { check: 'direction', value: 'up' } })).rejects.toMatchObject(
      code('invalid_answer'),
    );
    expect(events).toEqual([]);
    await check();
    expect(events).toMatchObject([{ attempt: 1 }]);
  });

  it('works when the CLI is dead, also after a new start failed', async () => {
    const { check, session, lessons, spawn } = await readyLesson('choice', { endStage: false });
    session.crash();
    await expect(check(choose('b'))).resolves.toMatchObject({ verdict: { status: 'wrong' } });
    spawn.mockRejectedValueOnce(new Error('no cli'));
    await expect(lessons.start({ courseId: COURSE.id })).rejects.toMatchObject(
      code('session_failed'),
    );
    await expect(check()).resolves.toMatchObject({ verdict: { status: 'correct' } });
  });

  it('waits for the end of the stage; a second check is refused meanwhile', async () => {
    const { check, session, events } = await readyLesson('choice', { endStage: false });
    const first = check();
    await expect(check()).rejects.toMatchObject(code('check_in_progress'));
    expect(events).toEqual([]);
    session.end();
    await expect(first).resolves.toMatchObject({ verdict: { status: 'correct' } });
  });

  it('without a task there is nothing to check', async () => {
    const made = createLessons(dir);
    hosts.push(made.host);
    await made.host.start();
    const { lessonId } = await made.lessons.start({ courseId: COURSE.id });
    await expect(
      made.lessons.check({
        ...{ lessonId, taskId: 'task-1', frameId: 't1', confidence: 'unsure' as const },
        ...choose('a'),
      }),
    ).rejects.toMatchObject(code('no_task'));
  });

  it('a failing event does not take the verdict away', async () => {
    const { check, logger } = await readyLesson('choice', {
      emitEvent: () => {
        throw new Error('secret payload');
      },
    });
    await expect(check()).resolves.toMatchObject({ verdict: { status: 'correct' } });
    expect(logger.lines.join('\n')).toContain('event of a verdict failed');
    expect(logger.lines.join('\n')).not.toContain('secret payload');
  });
});

// The page shows «Check» only for the task of `lesson:state`.
describe('lesson:state has the task whenever its frame can be checked', () => {
  const task = { task: { taskId: 'task-1', frameId: 't1' } };

  it('from the moment the frame is there, while the turn still runs', async () => {
    const { check, session, states } = await readyLesson('choice', { endStage: false });
    expect(states.at(-1)).toMatchObject({ ...task, now: 'tutor_works', controls: [] });
    const pending = check(choose('b'));
    session.end();
    await expect(pending).resolves.toMatchObject({ verdict: { status: 'wrong' } });
    expect(states.at(-1)).toMatchObject({ ...task, now: 'fix_answer' });
  });

  it('after each failed attempt, the third too; not after the correct one', async () => {
    const { check, states } = await readyLesson('choice');
    expect(states.at(-1)).toMatchObject({ ...task, now: 'solve_task', controls: [] });
    for (const controls of [[], [], ['next'], ['next']]) {
      await check(choose('b'));
      expect(states.at(-1)).toMatchObject({ ...task, now: 'fix_answer', controls });
    }
    await expect(check()).resolves.toMatchObject({ verdict: { status: 'correct' } });
    expect(states.at(-1)).toMatchObject({ task: null, controls: ['next'] });
  });

  it('while the model checks and after «Partly», three times', async () => {
    const { check, submit, session, states } = await readyLesson('freehand');
    for (const [i, controls] of [[], [], ['next']].entries()) {
      const pending = check();
      await prompted(session, 3 + i);
      expect(states.at(-1)).toMatchObject({ ...task, now: 'checking' });
      await submit('partial');
      await pending;
      session.end();
      expect(states.at(-1)).toMatchObject({ ...task, now: 'fix_answer', controls });
    }
  });

  it.each<[string, PromptResult['stopReason'], string]>([
    ['without a verdict', 'end_turn', 'no_verdict'],
    ['after «Stop»', 'cancelled', 'check_cancelled'],
    ['at the limit', 'limit_reached', 'limit_reached'],
    ['after a timeout', 'timeout', 'check_timeout'],
    ['after an error', 'error', 'check_failed'],
  ])('after a check that ended %s', async (_name, stop, expected) => {
    const { check, session, states } = await readyLesson('freehand');
    const pending = expect(check()).rejects.toMatchObject(code(expected));
    await prompted(session, 3);
    session.end(stop);
    await pending;
    expect(states.at(-1)).toMatchObject({ ...task, now: 'solve_task' });
  });

  it('after refusals that never reach the model', async () => {
    const { check, board, states } = await readyLesson('freehand');
    board.snapshot.mockResolvedValueOnce({
      ...{ ok: false, error: { code: 'timeout', message: 'no answer' } },
    });
    await expect(check()).rejects.toMatchObject(code('snapshot_timeout'));
    expect(states.at(-1)).toMatchObject(task);
    await expect(check({ frameId: 't9' })).rejects.toMatchObject(code('frame_mismatch'));
    await expect(check(choose('a'))).rejects.toMatchObject(code('invalid_answer'));
    expect(states.at(-1)).toMatchObject(task);
  });

  it('also when the agent is gone: the app still checks by code', async () => {
    const { check, session, states } = await readyLesson('choice');
    session.crash();
    expect(states.at(-1)).toMatchObject(task);
    await expect(check(choose('b'))).resolves.toMatchObject({ verdict: { status: 'wrong' } });
    expect(states.at(-1)).toMatchObject(task);
  });
});

describe('lesson:check by the model', () => {
  it('sends one text and one PNG of the frame; the verdict comes before the turn ends', async () => {
    const { check, submit, session, board, events, host, logger, states } =
      await readyLesson('freehand');
    const pending = check({ confidence: 'guessing' });
    await prompted(session, 3);
    expect(states.at(-1)).toMatchObject({ now: 'checking', controls: [] });
    expect(board.snapshot.mock.calls).toEqual([['t1']]);
    const [text, image, ...rest] = session.blocks[2]!;
    expect(rest).toEqual([]);
    expect(image).toEqual({ type: 'image', mimeType: 'image/png', data: PNG });
    for (const part of ['Намалюй зсув попиту.', RUBRIC, 'вгадую', 'task-1', 't1']) {
      expect(text).toMatchObject({ type: 'text', text: expect.stringContaining(part) as string });
    }
    const region = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };
    await expect(submit('wrong', { comments: [{ text: 'Тут', region }] })).resolves.toEqual({
      ok: true,
      output: { accepted: true, taskId: 'task-1', status: 'wrong', recordedEvidence: false },
    });
    await expect(pending).resolves.toMatchObject({
      verdict: { frameId: 't1', status: 'wrong', checkedBy: 'model', comments: [{ region }] },
    });
    expect(states.at(-1)).toMatchObject({ now: 'fix_answer', task: { frameId: 't1' } });
    expect(host.currentTurn()?.kind).toBe('check');
    expect(events).toMatchObject([
      { type: 'task_wrong', checkedBy: 'model', confidence: 'guessing', attempt: 1 },
    ]);
    await expect(submit('correct')).resolves.toMatchObject(refused('verdict_already_submitted'));
    expect(events).toHaveLength(1);
    expect(logger.lines.join('\n')).not.toContain(RUBRIC);
  });

  it('partial gives no event but counts; the next check works while the old turn still talks', async () => {
    const { check, submit, session, events } = await readyLesson('freehand');
    const first = check();
    await prompted(session, 3);
    await submit('partial');
    await expect(first).resolves.toMatchObject({ verdict: { status: 'partial' } });
    expect(events).toEqual([]);

    const second = check();
    // The second check waits in the queue: a late call of the first turn must not grade it.
    await vi.waitFor(async () =>
      expect(await submit('correct')).toMatchObject(refused('no_active_check')),
    );
    expect(session.prompts).toHaveLength(3);
    session.end();
    await prompted(session, 4);
    await submit('correct');
    await expect(second).resolves.toMatchObject({ verdict: { status: 'correct' } });
    expect(events).toMatchObject([{ type: 'task_correct', attempt: 2 }]);
    await expect(check()).rejects.toMatchObject(code('task_already_correct'));
  });

  it.each<[PromptResult['stopReason'], string]>([
    ['end_turn', 'no_verdict'],
    ['max_tokens', 'no_verdict'],
    ['cancelled', 'check_cancelled'],
    ['limit_reached', 'limit_reached'],
    ['timeout', 'check_timeout'],
    ['error', 'check_failed'],
  ])(
    'a turn that ends with %s gives %s, no retry; the next check works',
    async (stop, expected) => {
      const { check, submit, session, events } = await readyLesson('freehand');
      const pending = expect(check()).rejects.toMatchObject(code(expected));
      await prompted(session, 3);
      session.end(stop);
      await pending;
      await expect(submit('correct')).resolves.toMatchObject(refused('no_active_check'));
      expect(events).toEqual([]);
      expect(session.prompts).toHaveLength(3);

      const next = check();
      await prompted(session, 4);
      await submit('correct');
      await expect(next).resolves.toMatchObject({ verdict: { status: 'correct' } });
      expect(events).toMatchObject([{ attempt: 1 }]);
    },
  );

  it('a verdict sent after the student cancelled does not count', async () => {
    const { check, submit, session, host, events } = await readyLesson('freehand');
    const pending = expect(check()).rejects.toMatchObject(code('check_cancelled'));
    await prompted(session, 3);
    session.cancel.mockResolvedValueOnce(undefined); // the agent needs time to stop
    await host.cancel('s1');
    await expect(submit('correct')).resolves.toMatchObject(refused('no_active_check'));
    session.end('cancelled');
    await pending;
    expect(events).toEqual([]);
  });

  it('a verdict of a cancelled check behind a slow drawing does not grade the next check', async () => {
    const { lessons, check, submit, stop, session, board, events } = await readyLesson('freehand');
    const first = expect(check()).rejects.toMatchObject(code('check_cancelled'));
    await prompted(session, 3);
    let finishDrawing!: (result: BoardCommandResult) => void;
    board.draw.mockReturnValueOnce(new Promise((resolve) => (finishDrawing = resolve)));
    const drawing = lessons.handleBoardCommand(frame);
    await vi.waitFor(() => expect(board.draw).toHaveBeenCalledTimes(2));
    session.cancel.mockResolvedValueOnce(undefined); // the agent needs time to stop
    await stop();
    await first;
    const late = submit('correct', { summary: 'Вердикт першого ходу.' });

    const second = check();
    session.end('cancelled');
    await prompted(session, 4);
    finishDrawing(added('t9'));
    await drawing;
    await expect(late).resolves.toMatchObject(refused('no_active_check'));
    expect(events).toEqual([]);
    await submit('wrong', { summary: 'Вердикт другого ходу.' });
    await expect(second).resolves.toMatchObject({
      verdict: { status: 'wrong', summary: 'Вердикт другого ходу.' },
    });
    expect(events).toMatchObject([{ type: 'task_wrong', attempt: 1 }]);
  });

  it('a verdict does not wait for a slow drawing of the same turn', async () => {
    const { lessons, check, submit, session, board, events } = await readyLesson('freehand');
    const pending = check();
    await prompted(session, 3);
    board.draw.mockReturnValueOnce(new Promise(() => undefined));
    void lessons.handleBoardCommand(frame);
    await expect(submit('correct')).resolves.toMatchObject({ ok: true });
    await expect(pending).resolves.toMatchObject({ verdict: { status: 'correct' } });
    expect(events).toHaveLength(1);
  });

  it('accepts a verdict neither from a chat turn nor for another task or frame', async () => {
    const { check, submit, session, host } = await readyLesson('freehand');
    const chat = host.prompt('s1', blocks('chat'));
    const pending = check();
    await expect(submit('correct')).resolves.toMatchObject(refused('no_active_check'));
    await vi.waitFor(async () =>
      expect(await submit('correct')).toMatchObject(refused('no_active_check')),
    );
    session.end();
    await chat;
    await prompted(session, 4);
    await expect(submit('correct', { taskId: 'other' })).resolves.toMatchObject(
      refused('verdict_mismatch'),
    );
    await expect(submit('correct', { frameId: 't9' })).resolves.toMatchObject(
      refused('verdict_mismatch'),
    );
    await expect(submit('perfect')).resolves.toMatchObject(refused('invalid_input'));
    await submit('correct');
    await expect(pending).resolves.toMatchObject({ verdict: { status: 'correct' } });
  });

  it('a second frame left by a board timeout is refused; only the registered one is graded', async () => {
    const { lessons, session, check, submit, board } = await (async () => {
      const board = fakeBoard();
      const made = createLessons(dir, { drawOnBoard: board.handler });
      hosts.push(made.host);
      await made.host.start();
      const lesson = await made.lessons.start({ courseId: COURSE.id });
      await beginCase(made, lesson);
      const { lessonId } = lesson;
      const check = (frameId: string) =>
        made.lessons.check({
          ...{ lessonId, taskId: 'task-1', frameId, confidence: 'unsure', answer: null },
        });
      const submit = (frameId: string) =>
        made.lessons.handleTool('submit_verdict', {
          ...{ taskId: 'task-1', frameId, status: 'correct', summary: 'Так.' },
        });
      return { ...made, board, session: made.sessions[0]!, check, submit };
    })();
    await lessons.handleTool('lesson_set_micro_task', freehandTask);
    // Main gives up, the renderer still draws `t1`.
    board.draw.mockImplementationOnce(() => {
      return Promise.resolve({ ok: false, error: { code: 'timeout', message: 'late' } });
    });
    await expect(lessons.handleBoardCommand(freehandFrame)).resolves.toMatchObject({ ok: false });
    board.draw.mockResolvedValueOnce(added('t2'));
    await lessons.handleBoardCommand(freehandFrame);
    session.end();

    await expect(check('t1')).rejects.toMatchObject(code('frame_mismatch'));
    expect(board.snapshot).not.toHaveBeenCalled();
    const pending = check('t2');
    await prompted(session, 3);
    expect(board.snapshot.mock.calls).toEqual([['t2']]);
    await expect(submit('t1')).resolves.toMatchObject(refused('verdict_mismatch'));
    await submit('t2');
    await expect(pending).resolves.toMatchObject({ verdict: { frameId: 't2' } });
  });

  it('without a snapshot of this frame no turn starts', async () => {
    const { check, session, board, turns } = await readyLesson('freehand');
    const error = (value: 'timeout' | 'not_found'): BoardCommandResult => ({
      ok: false,
      error: { code: value, message: 'x' },
    });
    board.snapshot.mockResolvedValueOnce(error('timeout'));
    await expect(check()).rejects.toMatchObject(code('snapshot_timeout'));
    board.snapshot.mockResolvedValueOnce(error('not_found'));
    await expect(check()).rejects.toMatchObject(code('snapshot_failed'));
    board.snapshot.mockResolvedValueOnce(snapshotOf('t9'));
    await expect(check()).rejects.toMatchObject(code('snapshot_failed'));
    board.snapshot.mockRejectedValueOnce(new Error('broken'));
    await expect(check()).rejects.toMatchObject(code('check_failed'));
    expect(session.prompts).toHaveLength(2);
    expect(turns.filter((t) => t.kind === 'check')).toEqual([]);
  });

  it('an agent without image support and an unexpected answer have their own codes', async () => {
    const { check, session } = await readyLesson('freehand');
    await expect(check(choose('a'))).rejects.toMatchObject(code('invalid_answer'));
    session.capabilities = { ...session.capabilities, imagePrompts: false };
    await expect(check()).rejects.toMatchObject(code('images_not_supported'));
    expect(session.prompts).toHaveLength(2);
    session.capabilities = { ...session.capabilities, imagePrompts: true };
    void check().catch(() => undefined);
    await prompted(session, 3);
  });

  it('a dead session is session_ended: before the check, during the snapshot, in the turn', async () => {
    const before = await readyLesson('freehand');
    before.session.crash();
    await expect(before.check()).rejects.toMatchObject(code('session_ended'));
    expect(before.board.snapshot).not.toHaveBeenCalled();

    const snapshot = await readyLesson('freehand');
    snapshot.board.snapshot.mockImplementationOnce((id) => {
      snapshot.session.crash();
      return Promise.resolve(snapshotOf(id));
    });
    await expect(snapshot.check()).rejects.toMatchObject(code('session_ended'));

    const turn = await readyLesson('freehand');
    const crashed = expect(turn.check()).rejects.toMatchObject(code('session_ended'));
    await prompted(turn.session, 3);
    turn.session.end('error'); // the pipe closes first, the exit is reported later
    setTimeout(() => turn.session.crash(), 10);
    await crashed;

    const killed = await readyLesson('freehand');
    const gone = expect(killed.check()).rejects.toMatchObject(code('session_ended'));
    await prompted(killed.session, 3);
    killed.session.end('killed');
    await gone;
    for (const { events } of [before, snapshot, turn, killed]) expect(events).toEqual([]);
  });

  it('"Stop" ends a check that waits for the stage, by code or by the model', async () => {
    for (const kind of ['choice', 'freehand'] as const) {
      const { check, stop, session, events, logger } = await readyLesson(kind, { endStage: false });
      const pending = expect(check()).rejects.toMatchObject(code('check_cancelled'));
      await new Promise((r) => setTimeout(r, 5));
      await stop();
      await pending;
      await vi.waitFor(() =>
        expect(logger.lines.join('\n')).toContain('stage ended as awaiting_answer'),
      );
      await new Promise((r) => setTimeout(r, 5));
      expect(session.prompts).toHaveLength(2);
      expect(events).toEqual([]);
    }
  });

  it('"Stop" during the snapshot starts no turn; the next check is the first attempt', async () => {
    const { check, stop, submit, session, board, events } = await readyLesson('freehand');
    let finish!: (result: BoardCommandResult) => void;
    board.snapshot.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const pending = expect(check()).rejects.toMatchObject(code('check_cancelled'));
    await vi.waitFor(() => expect(board.snapshot).toHaveBeenCalled());
    await stop();
    await pending;
    finish(snapshotOf('t1'));
    await new Promise((r) => setTimeout(r, 5));
    expect(session.prompts).toHaveLength(2);

    const next = check();
    await prompted(session, 3);
    await submit('wrong');
    await next;
    expect(events).toMatchObject([{ type: 'task_wrong', attempt: 1 }]);
  });

  it('"Stop" takes a queued check back with the running turn; a queued chat turn still runs', async () => {
    const { check, stop, session, board, host, events, turns } = await readyLesson('freehand');
    const running = host.prompt('s1', blocks('first chat'));
    const pending = expect(check()).rejects.toMatchObject(code('check_cancelled'));
    await vi.waitFor(() => expect(board.snapshot).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 5));
    const waiting = host.prompt('s1', blocks('second chat'));
    await stop();
    await pending;
    await expect(running).resolves.toMatchObject({ stopReason: 'cancelled' });
    await prompted(session, 4);
    expect(session.prompts[3]).toBe('second chat');
    session.end();
    await expect(waiting).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(turns.some((turn) => turn.kind === 'check')).toBe(false);
    expect(events).toEqual([]);
  });

  it('the end of the lesson settles a check in every phase and starts no turn', async () => {
    const stage = await readyLesson('choice', { endStage: false });
    const inStage = expect(stage.check()).rejects.toMatchObject(code('lesson_stopped'));
    await stage.lessons.stopLesson(stage.lesson.lessonId);
    await inStage;

    const shot = await readyLesson('freehand');
    let finish!: (result: BoardCommandResult) => void;
    shot.board.snapshot.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const inShot = expect(shot.check()).rejects.toMatchObject(code('lesson_stopped'));
    await vi.waitFor(() => expect(shot.board.snapshot).toHaveBeenCalled());
    const stopping = shot.lessons.stop();
    finish(snapshotOf('t1'));
    await Promise.all([inShot, stopping]);
    expect(shot.session.prompts).toHaveLength(2);

    const queued = await readyLesson('freehand');
    void queued.host.prompt('s1', blocks('chat'));
    const inQueue = expect(queued.check()).rejects.toMatchObject(code('lesson_stopped'));
    await vi.waitFor(() => expect(queued.board.snapshot).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 5));
    await queued.lessons.stop();
    await inQueue;
    expect(queued.session.prompts).toHaveLength(3);

    const turn = await readyLesson('freehand');
    const inTurn = expect(turn.check()).rejects.toMatchObject(code('lesson_stopped'));
    await prompted(turn.session, 3);
    await turn.lessons.stop();
    await inTurn;
    await expect(turn.check()).rejects.toMatchObject(code('no_lesson'));
    for (const { events } of [stage, shot, queued, turn]) expect(events).toEqual([]);
  });
});
