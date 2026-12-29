import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LessonStartResponse, type BoardCommandResult, type Language } from '@tutor/contracts';
import { DEFAULT_TEMPLATES_DIR, loadLessonTemplate } from '@tutor/lesson';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardCommandHandler } from './board-ipc-server.js';
import { ConfigStore } from './config-store.js';
import type { LessonHostDeps } from './lesson-host.js';
import {
  added,
  beginCase,
  answerFrame,
  blocks,
  choiceTask,
  COURSE,
  createLessons,
  failure,
  FakeSession,
  frame,
  OPTIONS,
  setTask,
} from './lesson-test-support.js';
import type { ServiceHost } from './service-host.js';

let dir: string;
const hosts: ServiceHost[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tutor-lesson-'));
});
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((h) => h.shutdown()));
  rmSync(dir, { recursive: true, force: true });
});

function setup(overrides: Partial<LessonHostDeps> = {}) {
  const made = createLessons(dir, overrides);
  hosts.push(made.host);
  return made;
}

async function startedLesson(overrides: Partial<LessonHostDeps> = {}) {
  const made = setup(overrides);
  await made.host.start();
  const lesson = await made.lessons.start({ courseId: COURSE.id });
  return { ...made, lesson, session: made.sessions[0]! };
}

async function practicalLesson(overrides: Partial<LessonHostDeps> = {}) {
  const made = await startedLesson(overrides);
  await beginCase(made, made.lesson);
  return made;
}

describe('LessonHost: start and stop', () => {
  it('starts the session with the first available stage of the template', async () => {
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

  it('tells once about a lesson that started and that it ended, not about a refused start', async () => {
    const onStarted = vi.fn<NonNullable<LessonHostDeps['onStarted']>>();
    const onEnded = vi.fn<NonNullable<LessonHostDeps['onEnded']>>();
    const { lessons, lesson } = await startedLesson({ onStarted, onEnded });
    await failure(lessons.start({ courseId: COURSE.id }));
    expect(onStarted.mock.calls).toEqual([
      [
        {
          ...{ id: lesson.lessonId, courseId: COURSE.id, templateId: 'default' },
          ...{ title: COURSE.title, stageId: lesson.stageId, providerId: 'antigravity' },
          startedAt: expect.stringMatching(/^\d{4}-.*Z$/) as string,
        },
      ],
    ]);
    expect(onEnded).not.toHaveBeenCalled();
    await lessons.stopLesson(lesson.lessonId);
    await lessons.stop();
    expect(onEnded.mock.calls).toEqual([[lesson.lessonId]]);
  });

  it('tells that a lesson whose agent died ended when the next one replaces it', async () => {
    const onEnded = vi.fn<NonNullable<LessonHostDeps['onEnded']>>();
    const { lessons, lesson, session } = await practicalLesson({ onEnded });
    session.crash();
    expect(onEnded).not.toHaveBeenCalled();
    await lessons.start({ courseId: COURSE.id });
    expect(onEnded.mock.calls).toEqual([[lesson.lessonId]]);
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
    expect(lessons.hasLesson(COURSE.id)).toBe(false);
    const first = lessons.start({ courseId: COURSE.id });
    expect(lessons.hasLesson(COURSE.id)).toBe(true);
    await expect(lessons.start({ courseId: COURSE.id })).rejects.toMatchObject({
      code: 'lesson_active',
    });
    await first;
    await expect(lessons.start({ courseId: COURSE.id })).rejects.toMatchObject({
      code: 'lesson_active',
    });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(lessons.hasLesson(COURSE.id)).toBe(true);
    expect(lessons.hasLesson('other')).toBe(false);
    await lessons.stop();
    expect(lessons.hasLesson(COURSE.id)).toBe(false);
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

  it('a start that fails keeps the lesson of a dead CLI; stopping that lesson spares the start', async () => {
    const { lessons, session, lesson, spawn, host } = await startedLesson();
    session.crash();
    spawn.mockRejectedValueOnce(new Error('no cli'));
    await expect(lessons.start({ courseId: COURSE.id })).rejects.toMatchObject({
      code: 'session_failed',
    });
    await expect(
      lessons.start({ courseId: COURSE.id, templateId: 'missing' }),
    ).rejects.toMatchObject({ code: 'template_error' });

    const next = lessons.start({ courseId: COURSE.id });
    await expect(lessons.stopLesson(lesson.lessonId)).resolves.toEqual({ saved: false });
    await expect(next).resolves.toMatchObject({ sessionId: 's2' });
    expect(host.activeSessionId()).toBe('s2');
  });
});

describe('LessonHost: language of the tutor (SHELL-15)', () => {
  const DIRECTIVE = { uk: 'Відповідай українською мовою.', en: 'Always reply in English.' };
  const store = (
    languages: { appLanguage?: Language; tutorLanguage?: Language },
    locale: string,
  ) => {
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify({ schemaVersion: 1, courses: [COURSE], ...languages }));
    const configStore = new ConfigStore(file, { systemLocale: () => locale });
    expect(configStore.load().error).toBeNull();
    return configStore;
  };
  const fromStore = (configStore: ConfigStore) => ({
    getTutorLanguage: () => configStore.getLanguages().tutor,
  });

  /** The template, the system prompt with the stage, and the directive of one language only. */
  async function expectLanguage(prompt: string, stageId: string, language: Language) {
    const other = language === 'uk' ? 'en' : 'uk';
    const goal = async (lang: Language) =>
      (await loadLessonTemplate(DEFAULT_TEMPLATES_DIR, 'default', lang)).stages.find(
        (stage) => stage.id === stageId,
      )!.goal;
    expect(prompt).toContain(DIRECTIVE[language]);
    expect(prompt).not.toContain(DIRECTIVE[other]);
    expect(prompt).toContain(await goal(language));
    expect(prompt).not.toContain(await goal(other));
    // Only the tutor changes: the title of the course is the student's own text.
    expect(prompt).toContain(COURSE.title);
  }

  it.each([
    ['uk-UA', {}, 'uk'],
    ['en-US', {}, 'en'],
    ['de-DE', {}, 'en'],
    ['uk-UA', { appLanguage: 'en' }, 'en'],
    ['en-US', { appLanguage: 'uk' }, 'uk'],
    ['de-DE', { appLanguage: 'uk' }, 'uk'],
    ['uk-UA', { tutorLanguage: 'en' }, 'en'],
    ['en-US', { tutorLanguage: 'uk' }, 'uk'],
    ['de-DE', { tutorLanguage: 'uk' }, 'uk'],
    ['uk-UA', { appLanguage: 'uk', tutorLanguage: 'en' }, 'en'],
    ['en-US', { appLanguage: 'en', tutorLanguage: 'uk' }, 'uk'],
    ['de-DE', { appLanguage: 'en', tutorLanguage: 'uk' }, 'uk'],
  ] as const)('system %s, chosen %o: the tutor speaks %s', async (locale, chosen, language) => {
    const { session, lesson } = await startedLesson(fromStore(store(chosen, locale)));
    await expectLanguage(session.prompts[0]!, lesson.stageId, language);
  });

  it('a change during the lesson reaches its check and verdict only in the next lesson', async () => {
    const configStore = store({}, 'en-US');
    const made = await practicalLesson(fromStore(configStore));
    const { lessons, lesson, session, sessions } = made;
    configStore.update({ appLanguage: 'uk' });

    await lessons.handleBoardCommand(frame);
    await setTask(lessons);
    await lessons.handleBoardCommand(answerFrame());
    session.end();
    const check = (optionId: string, lessonId: string, frameId: string) =>
      lessons.check({
        ...{ lessonId, taskId: 'task-1', frameId, confidence: 'unsure' },
        answer: { check: 'choice', optionId },
      });
    const first = (await check('b', lesson.lessonId, 't2')).verdict.summary;
    expect(first).not.toMatch(/[а-яіїєґ]/i);

    await lessons.stopLesson(lesson.lessonId);
    const next = await lessons.start({ courseId: COURSE.id });
    await expectLanguage(sessions[1]!.prompts[0]!, next.stageId, 'uk');
    await beginCase(made, next);
    await lessons.handleBoardCommand(frame);
    await setTask(lessons);
    await lessons.handleBoardCommand(answerFrame());
    sessions[1]!.end();
    expect((await check('b', next.lessonId, 't4')).verdict.summary).toMatch(/[а-яіїєґ]/i);
  });

  it('the prompt of a freehand check is in the language of the lesson too', async () => {
    const configStore = store({}, 'en-US');
    const { lessons, lesson, session } = await practicalLesson({
      ...fromStore(configStore),
      drawOnBoard: (command) =>
        Promise.resolve(
          command.method === 'snapshotFrame'
            ? {
                ok: true,
                data: {
                  method: 'snapshotFrame',
                  output: {
                    frameId: 'elem-1',
                    image: { mimeType: 'image/png', data: 'iVBORw0KGgo=' },
                    answer: null,
                  },
                },
              }
            : added('elem-1'),
        ),
    });
    configStore.update({ tutorLanguage: 'uk' });
    const task = { id: 'task-1', conceptId: 'demand', prompt: 'Sketch it.', check: 'freehand' };
    await lessons.handleTool('lesson_set_micro_task', { task });
    await lessons.handleBoardCommand({
      method: 'add',
      input: { frameId: 't1', element: { answer: 'task-1', check: 'freehand' } },
    });
    session.end();
    const checked = failure(
      lessons.check({
        ...{ lessonId: lesson.lessonId, taskId: 'task-1', frameId: 'elem-1' },
        ...{ confidence: 'unsure', answer: null },
      }),
    );
    await vi.waitFor(() => expect(session.prompts).toHaveLength(3));
    expect(session.prompts[2]).toContain(DIRECTIVE.en);
    expect(session.prompts[2]).not.toContain(DIRECTIVE.uk);
    session.end();
    await checked;
  });
});

describe('LessonHost: tool calls', () => {
  it('task, frame, answer frame: the stage ends with taskReady', async () => {
    const { lessons, session, turns, drawn, logger } = await practicalLesson();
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
    const { lessons, drawn } = await practicalLesson();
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
    const lesson = await made.lessons.start({ courseId: COURSE.id });
    expect(made.host.currentTurn()?.kind).toBe('chat');
    await expect(setTask(made.lessons)).resolves.toMatchObject({
      ok: false,
      error: { code: 'no_active_turn' },
    });
    made.sessions[0]!.end();
    await vi.waitFor(() => expect(made.host.currentTurn()?.kind).toBe('stage'));
    await beginCase(made, lesson);
    await expect(setTask(made.lessons)).resolves.toMatchObject({ ok: true });
  });

  it('a frame drawn after its turn ended is a success for the model and not reported', async () => {
    let finishDraw!: (result: BoardCommandResult) => void;
    const drawOnBoard = vi.fn<BoardCommandHandler>(
      () => new Promise((resolve) => (finishDraw = resolve)),
    );
    const { host, lessons, session, turns, logger } = await practicalLesson({ drawOnBoard });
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
    const { lessons } = await practicalLesson({ drawOnBoard });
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

  it('sends nothing to the board with almost no time left', async () => {
    let finishDraw!: (result: BoardCommandResult) => void;
    const drawOnBoard = vi.fn<BoardCommandHandler>(
      () => new Promise((resolve) => (finishDraw = resolve)),
    );
    const { lessons } = await practicalLesson({ drawOnBoard });
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      const first = lessons.handleBoardCommand(frame);
      const second = lessons.handleBoardCommand(frame);
      await vi.waitFor(() => expect(drawOnBoard).toHaveBeenCalled());
      clock.mockReturnValue(start + 14_000); // 1 s of 15 s left
      finishDraw(added('t1'));
      await expect(first).resolves.toEqual(added('t1'));
      await expect(second).resolves.toMatchObject({ ok: false, error: { code: 'timeout' } });
      expect(drawOnBoard).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('refuses calls without a lesson and queued calls of a stopped one', async () => {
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
      error: { code: 'no_active_lesson' },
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
