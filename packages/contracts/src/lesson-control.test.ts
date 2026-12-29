import { describe, expect, it } from 'vitest';
import { AppConfig, DEFAULT_APP_CONFIG } from './config.js';
import { BoardElement, BoardElements, UpdateElementInput } from './board.js';
import { AppEvent } from './events.js';
import { sampleLessonViewState, sampleLessonViewStateIdle } from './fixtures/lesson-view.js';
import { defaultLessonTemplate, validMicroTasks } from './fixtures/lesson.js';
import { hintRefusal } from './hint.js';
import { ipcChannels, parseIpcRequest, parseIpcResponse } from './ipc.js';
import type { IpcChannelDefinition, IpcInvokeChannelName } from './ipc.js';
import { ipcJsonSchemas, mcpJsonSchemas } from './json-schema.js';
import { LessonResumeRecord } from './lesson-control.js';
import { LessonSummary } from './lesson-history.js';
import { LessonViewState } from './lesson-view.js';
import { LessonTemplate, MicroTask, Verdict, toPublicMicroTask } from './lesson.js';
import { LessonGetStateOutput, LessonSetStageInput } from './mcp.js';

const task = sampleLessonViewState.task!;
const answered = { lessonId: 'lesson-1', taskId: task.taskId, frameId: task.frameId };

function propertyNames(root: unknown): Set<string> {
  const names = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    if (obj.properties) Object.keys(obj.properties).forEach((name) => names.add(name));
    Object.values(obj).forEach(walk);
  };
  walk(root);
  return names;
}

/** What main sends to the renderer: pushes and responses. */
const toRenderer = Object.entries(ipcJsonSchemas()).map(
  ([channel, schema]) =>
    [channel, propertyNames(schema.kind === 'push' ? schema.request : schema.response)] as const,
);
const carrying = (name: string) =>
  toRenderer.filter(([, names]) => names.has(name)).map(([channel]) => channel);

describe('solutions and "why not yet" texts on the way to the renderer', () => {
  it('no channel has a field for the reference answer or for the private texts', () => {
    expect(carrying('taskId')).toContain('lesson:state');
    for (const secret of ['expectedAnswer', 'tolerance', 'rubric', 'wrongAnswers']) {
      expect(carrying(secret), secret).toEqual([]);
    }
  });

  it('the solution leaves main only as the answer to leaving the task', () => {
    expect(carrying('solution')).toEqual(['lesson:leave-task']);
    expect(ipcChannels['lesson:leave-task'].kind).toBe('invoke');
  });

  it('a "why not yet" text comes only with a verdict', () => {
    expect(carrying('whyNot')).toEqual(['lesson:check', 'lesson:verdict']);
  });

  it('refusing to leave a task shows nothing of its solution', () => {
    const solution = { answer: { check: 'direction', value: 'left' }, steps: null };
    const refused = { left: false, reason: 'no_attempt_yet' };
    expect(parseIpcResponse('lesson:leave-task', refused).ok).toBe(true);
    expect(parseIpcResponse('lesson:leave-task', { ...refused, solution }).ok).toBe(false);
  });

  it('the public task and the answer of the MCP tool drop the private texts', () => {
    const secret = 'why-not-secret';
    for (const source of [
      { ...validMicroTasks.number, wrongAnswers: [{ text: secret }] },
      {
        id: 'task-dir',
        conceptId: 'concept-a',
        prompt: 'Which way?',
        check: 'direction',
        directions: ['left', 'right'],
        expectedAnswer: { check: 'direction', value: 'left' },
        wrongAnswers: [{ value: 'right', text: secret }],
      },
    ]) {
      const publicTask = toPublicMicroTask(MicroTask.parse(source));
      expect(JSON.stringify(publicTask)).not.toContain(secret);
      expect(JSON.stringify(publicTask)).not.toContain('expectedAnswer');
    }
    const output = propertyNames(mcpJsonSchemas().lesson_set_micro_task.outputSchema);
    expect([...output].sort()).toEqual(['check', 'taskId']);
  });
});

describe('wrongAnswers of a task', () => {
  const choice = (wrongAnswers: unknown) => ({
    id: 'task-choice',
    conceptId: 'concept-a',
    prompt: 'Pick one.',
    check: 'choice',
    options: ['a', 'b', 'c'].map((id) => ({ id, label: id.toUpperCase() })),
    expectedAnswer: { check: 'choice', optionId: 'b' },
    wrongAnswers,
  });
  const why = (optionId: string) => ({ optionId, text: 'Look at the sign.' });

  it('cover every wrong option', () => {
    expect(MicroTask.safeParse(choice([why('a'), why('c')])).success).toBe(true);
  });

  it.each([
    ['a missing option', [why('a')]],
    ['the right option', [why('a'), why('b'), why('c')]],
    ['an unknown option', [why('a'), why('d')]],
    ['a repeated option', [why('a'), why('a')]],
  ])('refuse %s and do not name the answer', (_name, wrong) => {
    const result = MicroTask.safeParse(choice(wrong));
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([['wrongAnswers']]);
    expect(result.error?.issues[0]?.message).toMatch(/^wrongAnswers [a-z ]+$/);
  });

  it('for a number: typical mistakes and one text for the rest', () => {
    const number = (wrongAnswers: unknown) =>
      MicroTask.safeParse({ ...validMicroTasks.number, wrongAnswers }).success;
    const [typical, rest] = [{ value: 45, text: 'P is missing.' }, { text: 'Substitute P.' }];
    expect(number([typical, rest])).toBe(true);
    expect(number([typical])).toBe(false);
    expect(number([typical, rest, rest])).toBe(false);
    expect(number([{ value: 25, text: 'x' }, rest])).toBe(false);
  });

  it('a right answer has no "why not yet"', () => {
    const verdict = { taskId: 'task-1', summary: 'Ok', checkedBy: 'code', whyNot: 'Because.' };
    expect(Verdict.safeParse({ ...verdict, status: 'wrong' }).success).toBe(true);
    expect(Verdict.safeParse({ ...verdict, status: 'correct' }).success).toBe(false);
  });
});

describe('control channels', () => {
  const lesson = {
    lessonId: 'lesson-1',
    sessionId: 'sess-1',
    courseId: 'course-1',
    templateId: 'default',
    mode: 'standard',
    stageId: 'case',
    stageIndex: 2,
    stageCount: 5,
  };
  const calls: [IpcInvokeChannelName, unknown, unknown, unknown][] = [
    [
      'lesson:leave-task',
      answered,
      {
        left: true,
        taskId: 'task-1',
        solution: { answer: { check: 'choice', optionId: 'b', label: 'B' }, steps: 'P falls.' },
      },
      { left: false, reason: 'task_mismatch' },
    ],
    [
      'lesson:next',
      { lessonId: 'lesson-1', stageId: 'case', step: null },
      { moved: true },
      { moved: false, reason: 'task_open' },
    ],
    [
      'lesson:skip-known',
      { lessonId: 'lesson-1', stageId: 'case', step: 3 },
      { skipped: true },
      { skipped: false, reason: 'step_mismatch' },
    ],
    [
      'lesson:finish',
      { lessonId: 'lesson-1' },
      { finishing: true },
      { finishing: false, reason: 'already_finishing' },
    ],
    [
      'lesson:resume',
      { lessonId: 'lesson-1' },
      { resumed: true, lesson },
      { resumed: false, reason: 'not_resumable' },
    ],
    [
      'lesson:continue',
      { lessonId: 'lesson-1' },
      { continued: true, sessionId: 'sess-2' },
      { continued: false, reason: 'not_paused' },
    ],
  ];

  it.each(calls)('%s: request, answer, refusal', (channel, request, done, refused) => {
    expect((ipcChannels[channel] as IpcChannelDefinition).kind).toBe('invoke');
    expect(parseIpcRequest(channel, request).ok).toBe(true);
    expect(parseIpcRequest(channel, { ...(request as object), extra: 1 }).ok).toBe(false);
    expect(parseIpcResponse(channel, done)).toEqual({ ok: true, data: done });
    expect(parseIpcResponse(channel, refused)).toEqual({ ok: true, data: refused });
    expect(parseIpcResponse(channel, { ...(refused as object), reason: 'other' }).ok).toBe(false);
  });

  it('a click that comes after the connection was lost is refused as paused', () => {
    const reason = 'lesson_paused';
    for (const [channel, response] of [
      ['lesson:leave-task', { left: false, reason }],
      ['lesson:next', { moved: false, reason }],
      ['lesson:skip-known', { skipped: false, reason }],
    ] as const) {
      expect(parseIpcResponse(channel, response).ok, channel).toBe(true);
    }
    const busy = { skipped: false, reason: 'tutor_busy' };
    expect(parseIpcResponse('lesson:skip-known', busy).ok).toBe(true);
  });

  it('a request names what the student saw', () => {
    expect(parseIpcRequest('lesson:leave-task', { lessonId: 'lesson-1' }).ok).toBe(false);
    expect(parseIpcRequest('lesson:skip-known', { lessonId: 'lesson-1' }).ok).toBe(false);
  });
});

describe('lesson:state', () => {
  const [recap, ...rest] = sampleLessonViewState.stages;
  const parses = (state: unknown) => LessonViewState.safeParse(state).success;

  it('shows a skipped stage with its reason', () => {
    const skipped = { ...recap!, status: 'skipped' };
    const withStage = (stage: unknown) => ({ ...sampleLessonViewState, stages: [stage, ...rest] });
    expect(parses(withStage({ ...skipped, skipReason: 'Нема чого повторювати' }))).toBe(true);
    expect(parses(withStage(skipped))).toBe(false);
    expect(parses(withStage({ ...recap, skipReason: 'x' }))).toBe(false);
  });

  it('has the "now" code, the minutes, the available actions and the pause', () => {
    const extra = { now: 'fix_answer', minutesLeft: 17, pause: 'connection_lost' };
    // A code, so that no text of the task can end up in this line.
    expect(parses({ ...sampleLessonViewState, now: 'Кейс: ціна на каву' })).toBe(false);
    const stages = (stage: object) => ({ stages: [{ ...recap!, ...stage }, ...rest] });
    const over = stages({ minutesLeft: 3 });
    expect(parses({ ...sampleLessonViewState, ...over })).toBe(false);
    const ahead = stages({ status: 'upcoming', minutesLeft: 3 });
    expect(parses({ ...sampleLessonViewState, ...ahead })).toBe(true);
    expect(parses({ ...sampleLessonViewState, ...extra, controls: ['leave_task', 'finish'] })).toBe(
      true,
    );
    expect(
      parses({ ...sampleLessonViewStateIdle, controls: ['next', 'skip_known', 'finish'] }),
    ).toBe(true);
    expect(parses({ ...sampleLessonViewStateIdle, controls: ['leave_task'] })).toBe(false);
    expect(parses({ ...sampleLessonViewState, controls: ['skip_known'] })).toBe(false);
    expect(parses({ ...sampleLessonViewState, controls: ['finish', 'finish'] })).toBe(false);
  });

  it('the next hint may wait for an attempt', () => {
    const waiting = { ...task, hints: { ...task.hints, waitsForAttempt: true as const } };
    const request = { ...answered, level: 'direction' as const };
    expect(hintRefusal(task, request)).toBeNull();
    expect(hintRefusal(waiting, request)).toBe('hint_out_of_order');
  });
});

describe('a skipped stage and a corrected step', () => {
  it('lesson_set_stage takes reasons for skipped stages', () => {
    const input = { lessonId: 'lesson-1', stageId: 'summary' };
    const skipped = [{ stageId: 'live_data', reason: 'На темі з права графіків немає' }];
    expect(LessonSetStageInput.safeParse({ ...input, skipped }).success).toBe(true);
    expect(
      LessonSetStageInput.safeParse({ ...input, skipped: [...skipped, ...skipped] }).success,
    ).toBe(false);
  });

  it('only a step of the tutor can be marked', () => {
    const step = { id: 't2', author: 'tutor', parentId: 't1', primitive: { text: 'MV = PY' } };
    expect(BoardElement.safeParse({ ...step, corrected: true }).success).toBe(true);
    expect(BoardElement.safeParse({ ...step, author: 'student', corrected: true }).success).toBe(
      false,
    );
    const note = { annotate: 't2', kind: 'arrow' };
    expect(BoardElement.safeParse({ ...step, primitive: note }).success).toBe(true);
    expect(BoardElement.safeParse({ ...step, primitive: note, corrected: true }).success).toBe(
      false,
    );
    const answer = { answer: 'task-1', check: 'freehand' };
    expect(BoardElement.safeParse({ ...step, primitive: answer, corrected: true }).success).toBe(
      false,
    );
    expect(UpdateElementInput.safeParse({ id: 't2', element: answer }).success).toBe(true);
    expect(
      UpdateElementInput.safeParse({ id: 't2', element: answer, corrected: true }).success,
    ).toBe(false);
  });

  it('a correction has no coordinates', () => {
    const names = propertyNames(mcpJsonSchemas().board_correct_step.inputSchema);
    for (const name of ['x', 'y', 'width', 'height', 'region']) expect(names).not.toContain(name);
  });
});

describe('LessonResumeRecord', () => {
  const record = {
    schemaVersion: 1,
    savedAt: '2026-12-28T10:00:00.000Z',
    lessonId: 'lesson-1',
    courseId: 'course-1',
    templateId: 'default',
    mode: 'standard',
    stageId: 'case',
    step: { current: 2, total: 5 },
    skippedStages: [],
    stageSummaries: [{ stageId: 'recap', summary: 'Done.' }],
    tasks: [
      { taskId: 'task-0', attempts: 2, left: true },
      { taskId: 'task-num-1', attempts: 1 },
    ],
    current: {
      task: validMicroTasks.number,
      frameId: 't4',
      hintLevel: 'hint',
      lastVerdict: null,
    },
  };

  it('the history can say where an interrupted lesson stopped', () => {
    const summary = {
      lessonId: 'lesson-1',
      courseId: 'course-1',
      title: 'Tax',
      startedAt: '2026-12-29T10:00:00.000Z',
      endedAt: null,
      state: 'unfinished',
      currentStage: { id: 'case', title: 'Кейс', step: { current: 3, total: 6 } },
      canResume: true,
    };
    expect(LessonSummary.parse(summary)).toEqual(summary);
    expect(
      LessonSummary.safeParse({ ...summary, state: 'finished', currentStage: undefined }).success,
    ).toBe(false);
  });

  it('keeps the task, its hints and attempts', () => {
    expect(LessonResumeRecord.parse(record)).toEqual(record);
    expect(LessonResumeRecord.safeParse({ ...record, tasks: [] }).success).toBe(false);
    const twice = [...record.tasks, { taskId: 'task-0', attempts: 1 }];
    expect(LessonResumeRecord.safeParse({ ...record, tasks: twice }).success).toBe(false);
  });

  it('is not part of any channel or tool', () => {
    for (const schema of [ipcJsonSchemas(), mcpJsonSchemas()]) {
      expect(propertyNames(schema)).not.toContain('stageSummaries');
    }
  });
});

// Written literally: these are the shapes on disk before CONTRACT-25. Do not add new fields here.
describe('data saved before CONTRACT-25', () => {
  it.each([
    [
      'elements of a saved board',
      BoardElements,
      [
        { id: 't1', author: 'tutor', parentId: null, primitive: { frame: 'Крок 1' } },
        { id: 't2', author: 'tutor', parentId: 't1', primitive: { text: 'MV = PY', latex: true } },
        {
          id: 't3',
          author: 'tutor',
          parentId: 't1',
          primitive: { answer: 'task-1', check: 'number', unit: '%' },
        },
      ],
    ],
    [
      'a task',
      MicroTask,
      {
        id: 'task-1',
        conceptId: 'concept-a',
        prompt: 'Compute.',
        check: 'number',
        expectedAnswer: { check: 'number', value: 25 },
        hints: [{ level: 'hint', text: 'Substitute P.' }],
      },
    ],
    [
      'a verdict',
      Verdict,
      { taskId: 'task-1', status: 'wrong', summary: 'Ще ні', checkedBy: 'code' },
    ],
    ['a lesson template', LessonTemplate, defaultLessonTemplate],
    [
      'a lesson in the history',
      LessonSummary,
      {
        lessonId: 'lesson-1',
        courseId: 'course-1',
        title: 'Inflation',
        startedAt: '2026-12-20T10:00:00.000Z',
        endedAt: null,
        state: 'unfinished',
        currentStage: { id: 'case' },
      },
    ],
    [
      'the lesson state of the tutor',
      LessonGetStateOutput,
      {
        lessonId: 'lesson-1',
        courseId: 'course-1',
        templateId: 'default',
        status: 'paused',
        currentStage: 'case',
        stages: [{ id: 'case', title: 'Кейс', completed: false }],
        activeMicroTaskId: null,
        currentHintLevel: 'none',
        lastConfidence: null,
      },
    ],
    [
      'an event',
      AppEvent,
      {
        type: 'task_wrong',
        courseId: 'course-1',
        timestamp: '2026-12-20T10:00:00.000Z',
        lessonId: 'lesson-1',
        taskId: 'task-1',
        conceptId: 'concept-a',
        checkedBy: 'code',
        confidence: 'unsure',
        attempt: 1,
        hintLevel: 'none',
      },
    ],
  ])('%s is read without a change', (_name, schema, data) => {
    expect(schema.parse(data)).toEqual(data);
  });

  it('a config of version 1 gives the same config', () => {
    expect(AppConfig.parse({ schemaVersion: 1, theme: 'dark' })).toEqual({
      ...DEFAULT_APP_CONFIG,
      theme: 'dark',
    });
  });
});
