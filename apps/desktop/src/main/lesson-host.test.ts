import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AppConfig,
  LessonStartResponse,
  type AgentSession,
  type AgentTurnPayload,
  type BoardCommand,
  type BoardCommandResult,
  type PromptContentBlock,
  type PromptResult,
  type SessionEventListener,
} from '@tutor/contracts';
import { DEFAULT_PROMPTS_DIR, DEFAULT_TEMPLATES_DIR, loadLessonTemplate } from '@tutor/lesson';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardCommandHandler } from './board-ipc-server.js';
import { LessonHost, type LessonHostDeps } from './lesson-host.js';
import { createMemoryLogger } from './logger.js';
import { ServiceHost } from './service-host.js';

const COURSE = { id: 'course-a', title: 'Курс А' };
const config = AppConfig.parse({ courses: [COURSE] });

let dir: string;
const hosts: ServiceHost[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tutor-lesson-'));
});
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((h) => h.shutdown()));
  rmSync(dir, { recursive: true, force: true });
});

/** One turn at a time; the test ends each turn. `cancel` and `kill` end it too. */
class FakeSession implements AgentSession {
  readonly providerId = 'antigravity' as const;
  readonly capabilities = {} as AgentSession['capabilities'];
  readonly prompts: string[] = [];
  readonly listeners = new Set<SessionEventListener>();
  #end: ((result: PromptResult) => void) | null = null;
  constructor(readonly sessionId: string) {}
  prompt = (blocks: readonly PromptContentBlock[]): Promise<PromptResult> => {
    this.prompts.push(blocks.map((b) => (b.type === 'text' ? b.text : '[image]')).join('\n'));
    return new Promise((resolve) => (this.#end = resolve));
  };
  end(stopReason: PromptResult['stopReason'] = 'end_turn'): void {
    this.#end?.({ stopReason });
    this.#end = null;
  }
  cancel = vi.fn(() => {
    this.end('cancelled');
    return Promise.resolve();
  });
  kill = vi.fn(() => {
    this.end('killed');
    return Promise.resolve();
  });
  onEvent(listener: SessionEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  crash(): void {
    for (const l of [...this.listeners]) l({ type: 'process_exit', code: 1, signal: null });
    this.end('error');
  }
}

type Draw = { command: BoardCommand; timeoutMs: number | undefined };

function setup(overrides: Partial<LessonHostDeps> = {}) {
  const logger = createMemoryLogger();
  const sessions: FakeSession[] = [];
  const turns: AgentTurnPayload[] = [];
  const drawn: Draw[] = [];
  const spawn = vi.fn(() => {
    const session = new FakeSession(`s${sessions.length + 1}`);
    sessions.push(session);
    return Promise.resolve(session);
  });
  const host = new ServiceHost({
    userDataDir: dir,
    getConfig: () => config,
    logger,
    openStorage: () => ({ close: () => undefined }),
    boardChannel: {
      listen: () => Promise.resolve('address'),
      openSession: () => 'token',
      revokeSession: () => undefined,
      close: () => Promise.resolve(),
    },
    mcpLaunch: { command: 'node', args: [] },
    createProvider: () => ({
      id: 'antigravity',
      capabilities: {} as never,
      getAuthStatus: () => Promise.resolve({ status: 'ok' }),
      spawn,
    }),
    createPermissionHandler: () => () => Promise.resolve('deny'),
    pushAgentEvent: () => undefined,
    pushAgentTurn: (p) => turns.push(p),
    cancelWaitMs: 20,
  });
  hosts.push(host);
  let ids = 0;
  const lessons = new LessonHost({
    host,
    getConfig: () => config,
    templatesDir: DEFAULT_TEMPLATES_DIR,
    promptsDir: DEFAULT_PROMPTS_DIR,
    drawOnBoard: (command, options) => {
      drawn.push({ command, timeoutMs: options?.timeoutMs });
      return Promise.resolve(added(`t${++ids}`));
    },
    logger,
    ...overrides,
  });
  return { host, lessons, logger, sessions, spawn, turns, drawn };
}

async function startedLesson(overrides: Partial<LessonHostDeps> = {}) {
  const made = setup(overrides);
  await made.host.start();
  const lesson = await made.lessons.start({ courseId: COURSE.id });
  return { ...made, lesson, session: made.sessions[0]! };
}

const added = (id: string): BoardCommandResult => ({
  ok: true,
  data: { method: 'add', output: { id } },
});
const frame: BoardCommand = { method: 'add', input: { element: { frame: 'Крок 1' } } };
const OPTIONS = [
  { id: 'a', label: 'Зросте' },
  { id: 'b', label: 'Впаде' },
];
const answerFrame = (options = OPTIONS, taskId = 'task-1'): BoardCommand => ({
  method: 'add',
  input: { frameId: 't1', element: { answer: taskId, check: 'choice', options } },
});
const choiceTask = (id = 'task-1') => ({
  task: {
    id,
    conceptId: 'demand',
    prompt: 'Що станеться з ціною?',
    check: 'choice',
    options: OPTIONS,
    expectedAnswer: { check: 'choice', optionId: 'a' },
    hints: [{ level: 'hint', text: 'Secret hint 7f3' }],
  },
});
const setTask = (lessons: LessonHost, id?: string) =>
  lessons.handleTool('lesson_set_micro_task', choiceTask(id));
const failure = (promise: Promise<unknown>): Promise<Error> =>
  promise.then(
    () => new Error('resolved'),
    (error: unknown) => error as Error,
  );
const blocks = (text: string): PromptContentBlock[] => [{ type: 'text', text }];

describe('LessonHost: start and stop', () => {
  it('starts the session and the practical stage of the template', async () => {
    const { lesson, session, turns } = await startedLesson();
    expect(LessonStartResponse.parse(lesson)).toEqual(lesson);
    const template = await loadLessonTemplate(DEFAULT_TEMPLATES_DIR, 'default');
    expect(lesson).toMatchObject({ sessionId: 's1', courseId: COURSE.id, templateId: 'default' });
    expect(template.stages[lesson.stageIndex]!.id).toBe(lesson.stageId);
    expect(lesson.stageCount).toBe(template.stages.length);
    expect(session.prompts).toHaveLength(1);
    expect(session.prompts[0]).toContain(COURSE.title);
    expect(session.prompts[0]).toContain(template.stages[lesson.stageIndex]!.goal);
    expect(turns).toMatchObject([{ kind: 'stage', state: 'started', sessionId: 's1' }]);
  });

  it('refuses an unknown course, a bad template, wrong mode or broken prompts without a CLI', async () => {
    writeFileSync(join(dir, 'broken.json'), '{ "secret": ');
    const { host, lessons, spawn, logger } = setup({ templatesDir: dir });
    await host.start();
    await expect(lessons.start({ courseId: 'other' })).rejects.toMatchObject({
      code: 'unknown_course',
    });
    for (const templateId of ['broken', 'missing']) {
      const error = await failure(lessons.start({ courseId: COURSE.id, templateId }));
      expect(error).toMatchObject({ code: 'template_error' });
      expect(error.message).not.toContain(dir);
    }
    expect(logger.lines.join('\n')).not.toContain(dir);

    for (const file of ['tutor-system.md', 'stage.md', 'check.md']) {
      writeFileSync(join(dir, file), file === 'stage.md' ? '{{noSuchValue}}' : 'ok');
    }
    const prompts = setup({ promptsDir: dir });
    await prompts.host.start();
    await expect(prompts.lessons.start({ courseId: COURSE.id })).rejects.toMatchObject({
      code: 'template_error',
    });
    const mode = setup();
    await mode.host.start();
    await expect(
      mode.lessons.start({ courseId: COURSE.id, mode: 'exam_prep' }),
    ).rejects.toMatchObject({ code: 'template_error' });
    for (const made of [{ spawn }, prompts, mode]) expect(made.spawn).not.toHaveBeenCalled();
  });

  it('refuses a second start while a lesson starts or runs', async () => {
    const { host, lessons, spawn } = setup();
    await host.start();
    const first = lessons.start({ courseId: COURSE.id });
    await expect(lessons.start({ courseId: COURSE.id })).rejects.toMatchObject({
      code: 'lesson_active',
    });
    await first;
    await expect(lessons.start({ courseId: COURSE.id })).rejects.toMatchObject({
      code: 'lesson_active',
    });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('lesson:stop kills the CLI, tolerates a repeat, refuses a foreign id; then start works', async () => {
    const { lessons, lesson, session, host, sessions } = await startedLesson();
    await expect(lessons.stopLesson('other')).rejects.toMatchObject({ code: 'no_lesson' });
    const stops = [lessons.stopLesson(lesson.lessonId), lessons.stopLesson(lesson.lessonId)];
    // Without waiting for the stop: the new lesson gets its own session.
    const next = lessons.start({ courseId: COURSE.id });
    await expect(Promise.all(stops)).resolves.toEqual([{ saved: false }, { saved: false }]);
    expect(session.kill).toHaveBeenCalledTimes(1);
    await expect(next).resolves.toMatchObject({ sessionId: 's2' });
    expect(host.activeSessionId()).toBe('s2');
    expect(sessions[1]!.prompts).toHaveLength(1);
    await expect(lessons.stopLesson(lesson.lessonId)).rejects.toMatchObject({ code: 'no_lesson' });
  });

  it('a window closed during the start leaves neither a lesson nor a CLI', async () => {
    const { host, lessons, sessions, spawn } = setup();
    await host.start();
    const early = expect(lessons.start({ courseId: COURSE.id })).rejects.toMatchObject({
      code: 'start_cancelled',
    });
    await lessons.stop(); // templates are still loading
    await early;
    expect(spawn).not.toHaveBeenCalled();

    let release!: () => void;
    spawn.mockImplementationOnce(async () => {
      await new Promise<void>((r) => (release = r));
      const session = new FakeSession('late');
      sessions.push(session);
      return session;
    });
    const late = expect(lessons.start({ courseId: COURSE.id })).rejects.toMatchObject({
      code: 'start_cancelled',
    });
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    const stop = lessons.stop();
    release();
    await Promise.all([late, stop]);
    expect(sessions[0]!.kill).toHaveBeenCalledTimes(1);
    expect(sessions[0]!.prompts).toEqual([]);
    expect(host.activeSessionId()).toBeNull();
  });

  it('a failed spawn is a safe error and does not block the next start', async () => {
    const { host, lessons, spawn } = setup();
    await host.start();
    spawn.mockRejectedValueOnce(new Error('no cli at /home/someone'));
    const error = await failure(lessons.start({ courseId: COURSE.id }));
    expect(error).toMatchObject({ code: 'session_failed' });
    expect(error.message).not.toContain('/home');
    await expect(lessons.start({ courseId: COURSE.id })).resolves.toMatchObject({
      sessionId: 's1',
    });
  });

  it('after a CLI crash the next start replaces the dead lesson', async () => {
    const { lessons, session, lesson } = await startedLesson();
    session.crash();
    const next = await lessons.start({ courseId: COURSE.id });
    expect(next.sessionId).toBe('s2');
    expect(next.lessonId).not.toBe(lesson.lessonId);
  });
});

describe('LessonHost: tool calls', () => {
  it('task, frame, answer frame: the stage ends with taskReady', async () => {
    const { lessons, session, turns, drawn, logger } = await startedLesson();
    await expect(setTask(lessons)).resolves.toEqual({
      ok: true,
      output: { taskId: 'task-1', check: 'choice' },
    });
    await lessons.handleBoardCommand(frame);
    await expect(lessons.handleBoardCommand(answerFrame())).resolves.toEqual(added('t2'));
    session.end();
    await vi.waitFor(() =>
      expect(logger.lines.join('\n')).toContain('stage ended as awaiting_answer'),
    );
    expect(turns.at(-1)).toMatchObject({ kind: 'stage', state: 'finished', taskReady: true });
    expect(drawn).toHaveLength(2);
    expect(logger.lines.join('\n')).not.toContain('Secret hint');
  });

  it('refuses an answer frame before drawing: no task, other options, second frame', async () => {
    const { lessons, drawn } = await startedLesson();
    const refused = (code: string) => ({
      ok: false,
      error: { code: 'invalid_input', message: expect.stringContaining(`(${code})`) as string },
    });
    await expect(lessons.handleBoardCommand(answerFrame())).resolves.toEqual(
      refused('task_not_registered'),
    );
    await setTask(lessons);
    const other = [OPTIONS[0]!, { id: 'c', label: 'Не зміниться' }];
    await expect(lessons.handleBoardCommand(answerFrame(other))).resolves.toEqual(
      refused('task_frame_mismatch'),
    );
    expect(drawn).toEqual([]);
    // Both calls at once: the second waits for the report of the first.
    const both = await Promise.all([
      lessons.handleBoardCommand(answerFrame()),
      lessons.handleBoardCommand(answerFrame()),
    ]);
    expect(both).toEqual([added('t1'), refused('stage_task_already_set')]);
    expect(drawn).toHaveLength(1);
    await expect(setTask(lessons, 'task-2')).resolves.toMatchObject({
      ok: false,
      error: { code: 'stage_task_already_set' },
    });
  });

  it('accepts tasks only while the stage turn runs, not while it waits behind a chat turn', async () => {
    const { host, lessons, session, drawn, turns } = await startedLesson();
    session.end();
    await vi.waitFor(() => expect(host.currentTurn()).toBeNull());
    const chat = host.prompt('s1', blocks('chat'));
    const waiting = host.stageSession('s1').prompt(blocks('stage'));
    expect(host.currentTurn()?.kind).toBe('chat');
    await expect(setTask(lessons)).resolves.toMatchObject({
      ok: false,
      error: { code: 'no_active_turn' },
    });
    await expect(lessons.handleBoardCommand(answerFrame())).resolves.toMatchObject({ ok: false });
    expect(drawn).toEqual([]);
    // Drawing for an explanation is fine in a chat answer.
    await expect(lessons.handleBoardCommand(frame)).resolves.toEqual(added('t1'));
    session.end();
    await chat;
    session.end();
    await waiting;
    expect(turns.filter((t) => t.state === 'finished')).toHaveLength(3);
  });

  it('a preflight in a stage that still waits is refused although the runner is ready', async () => {
    const made = setup();
    const realStage = made.host.stageSession.bind(made.host);
    vi.spyOn(made.host, 'stageSession').mockImplementation((id, options) => {
      // A chat turn slips in between the session start and the stage.
      void made.host.prompt(id, blocks('chat'));
      return realStage(id, options);
    });
    await made.host.start();
    await made.lessons.start({ courseId: COURSE.id });
    expect(made.host.currentTurn()?.kind).toBe('chat');
    await expect(setTask(made.lessons)).resolves.toMatchObject({
      ok: false,
      error: { code: 'no_active_turn' },
    });
    made.sessions[0]!.end();
    await vi.waitFor(() => expect(made.host.currentTurn()?.kind).toBe('stage'));
    await expect(setTask(made.lessons)).resolves.toMatchObject({ ok: true });
  });

  it('a frame drawn after its turn ended is a success for the model and not reported', async () => {
    let finishDraw!: (result: BoardCommandResult) => void;
    const drawOnBoard = vi.fn<BoardCommandHandler>(
      () => new Promise((resolve) => (finishDraw = resolve)),
    );
    const { host, lessons, session, turns, logger } = await startedLesson({ drawOnBoard });
    await setTask(lessons);
    const late = lessons.handleBoardCommand(answerFrame());
    await vi.waitFor(() => expect(drawOnBoard).toHaveBeenCalled());
    session.end('cancelled');
    await vi.waitFor(() => expect(host.currentTurn()).toBeNull());
    finishDraw(added('t2'));
    await expect(late).resolves.toEqual(added('t2'));
    expect(turns.at(-1)).toMatchObject({ state: 'finished', taskReady: false });
    expect(logger.lines.join('\n')).toContain('stage ended as failed');
    expect(logger.lines.join('\n')).toContain('drawn after its turn');
  });

  it('a board failure is passed on and the task stays open for another frame', async () => {
    const failure: BoardCommandResult = {
      ok: false,
      error: { code: 'not_found', message: 'no such frame' },
    };
    const drawOnBoard = vi
      .fn<BoardCommandHandler>()
      .mockResolvedValueOnce(failure)
      .mockRejectedValueOnce(new Error('broken'))
      .mockResolvedValue(added('t2'));
    const { lessons } = await startedLesson({ drawOnBoard });
    await setTask(lessons);
    await expect(lessons.handleBoardCommand(answerFrame())).resolves.toEqual(failure);
    await expect(lessons.handleBoardCommand(answerFrame())).rejects.toThrow('broken');
    await expect(lessons.handleBoardCommand(answerFrame())).resolves.toEqual(added('t2'));
  });

  it('waiting counts into the limit of a call: a late one is never drawn', async () => {
    let finishDraw!: (result: BoardCommandResult) => void;
    const drawOnBoard = vi.fn<BoardCommandHandler>(
      () => new Promise((resolve) => (finishDraw = resolve)),
    );
    const { lessons } = await startedLesson({ drawOnBoard, toolTimeoutMs: 40 });
    const first = lessons.handleBoardCommand(frame);
    const second = lessons.handleBoardCommand(frame);
    await vi.waitFor(() => expect(drawOnBoard).toHaveBeenCalled());
    expect(drawOnBoard.mock.calls[0]![1]!.timeoutMs).toBeLessThanOrEqual(40);
    await new Promise((r) => setTimeout(r, 60));
    finishDraw(added('t1'));
    await expect(first).resolves.toEqual(added('t1'));
    await expect(second).resolves.toMatchObject({ ok: false, error: { code: 'timeout' } });
    expect(drawOnBoard).toHaveBeenCalledTimes(1);
  });

  it('refuses calls without a lesson, queued calls of a stopped one, and submit_verdict', async () => {
    const { lessons } = setup();
    await expect(lessons.handleBoardCommand(frame)).resolves.toMatchObject({ ok: false });
    await expect(setTask(lessons)).resolves.toMatchObject({
      ok: false,
      error: { code: 'no_active_lesson' },
    });

    const running = await startedLesson();
    const queued = running.lessons.handleBoardCommand(frame);
    const stop = running.lessons.stop();
    await expect(queued).resolves.toMatchObject({ ok: false });
    expect(running.drawn).toEqual([]);
    await stop;
    await expect(running.lessons.handleTool('submit_verdict', {})).resolves.toMatchObject({
      ok: false,
      error: { code: 'not_implemented' },
    });
  });

  it('an invalid task is refused by code, without its content', async () => {
    const { lessons, logger } = await startedLesson();
    const input = choiceTask();
    input.task.expectedAnswer.optionId = 'secret-opt-7f3';
    const result = await lessons.handleTool('lesson_set_micro_task', input);
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(JSON.stringify(result) + logger.lines.join('\n')).not.toContain('secret-opt-7f3');
  });
});
