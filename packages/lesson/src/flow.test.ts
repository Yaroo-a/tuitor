// The whole lesson, turn by turn (LESSON-02).
import { LANGUAGES, LessonTemplate, LessonViewState } from '@tutor/contracts';
import type { LessonTemplateStage, MicroTask, ToolResultReport } from '@tutor/contracts';
import { fakeSession } from '@tutor/testkit';
import type { ScenarioInput, StepInput } from '@tutor/testkit';
import { describe, expect, it } from 'vitest';
import { buildLessonFlow, DEFAULT_TUTOR_TOOLS, isOptionalStage, nextTurnIndex } from './flow.js';
import { buildSystemPrompt, loadTutorPrompts, MAX_THEORY_LINE_CHARS } from './prompts.js';
import { FAILED_ATTEMPTS_BEFORE_NEXT, LessonRunner } from './runner.js';
import type { LessonRunnerState } from './runner.js';
import { DEFAULT_TEMPLATES_DIR, loadLessonTemplate } from './template-loader.js';

const SERVER = 'tutor';
const template = await loadLessonTemplate(DEFAULT_TEMPLATES_DIR, 'default');

const task = (id: string): MicroTask => ({
  id,
  conceptId: 'concept-a',
  check: 'number',
  prompt: 'SECRET-PROMPT',
  tolerance: 0,
  expectedAnswer: { check: 'number', value: 731948 },
  hints: [
    { level: 'hint', text: 'SECRET-HINT' },
    { level: 'solved_step', text: 'SECRET-STEP' },
  ],
});
const RIGHT = { check: 'number', value: 731948 } as const;
const WRONG = { check: 'number', value: 1 } as const;

const tool = (name: string, input: Record<string, unknown>): StepInput => ({
  do: 'tool',
  server: SERVER,
  name,
  input,
});
const frame = tool('board_add_frame', { element: { frame: 'Крок' } });
const words = tool('board_add_text', { frameId: 'f', element: { text: 'Теорія' } });
const CURVE = tool('board_add_curve', { frameId: 'f', element: { curve: 'demand' } });
const theory: StepInput[] = [frame, words];
const pair = (id: string): StepInput[] => [
  frame,
  tool('lesson_set_micro_task', { task: task(id) }),
  tool('board_add_answer_frame', { frameId: 'f', element: { answer: id, check: 'number' } }),
];

async function lesson(turns: ScenarioInput['turns'], custom: LessonTemplate = template) {
  const outcomes: string[] = [];
  const ref: { runner?: LessonRunner } = {};
  const session = fakeSession(
    { turns },
    {
      onTool: ({ name, input }) => {
        const output =
          name === 'lesson_set_micro_task'
            ? {
                taskId: (input['task'] as MicroTask).id,
                check: (input['task'] as MicroTask).check,
              }
            : { id: name === 'board_add_frame' ? 'f' : 'a' };
        const report = { toolName: name, input, output } as ToolResultReport;
        const outcome = ref.runner!.reportToolResult(report);
        outcomes.push(outcome.accepted ? 'ok' : outcome.code);
      },
    },
  );
  const runner = new LessonRunner({
    session,
    template: custom,
    prompts: await loadTutorPrompts(),
    context: { topic: 'Тема' },
    mcpServerName: SERVER,
  });
  ref.runner = runner;
  /** "Next" on what the screen shows now. */
  const next = (): Promise<LessonRunnerState> => {
    const { stageId, step } = runner.getState();
    const outcome = runner.next({ stageId: stageId!, step: step?.current ?? null });
    if (!outcome.moved) throw new Error(outcome.reason);
    return outcome.turn;
  };
  const refusal = (): string | null => {
    const { stageId, step } = runner.getState();
    const outcome = runner.next({ stageId: stageId!, step: step?.current ?? null });
    return outcome.moved ? null : outcome.reason;
  };
  return { runner, session, outcomes, next, refusal };
}

const valid = (runner: LessonRunner): LessonViewState =>
  LessonViewState.parse({ lessonId: 'l', courseId: 'c', ...runner.getView() });

/** The template with one stage changed; checked against the contract like a file. */
const withStage = (
  id: string,
  change: (stage: LessonTemplateStage) => LessonTemplateStage,
): LessonTemplate =>
  LessonTemplate.parse({
    ...template,
    stages: template.stages.map((stage) => (stage.id === id ? change(stage) : stage)),
  });

const shape = (custom: LessonTemplate, tools?: readonly string[]) => {
  const flow = buildLessonFlow(custom, 'uk', tools);
  const seen: string[] = [];
  for (let i = nextTurnIndex(flow, -1); i !== null; i = nextTurnIndex(flow, i)) {
    const { stageId, step, actions, task: asked } = flow.turns[i]!;
    const ids = actions.map((action) => action.id).join('+');
    seen.push(
      `${stageId}${step ? ` ${step.current}/${step.total}` : ''}: ${ids}${asked ? ' ?' : ''}`,
    );
  }
  return seen;
};

describe('buildLessonFlow', () => {
  const CASE = 'case-theory+case-example+case-nuances ?';

  it('turns the default template into 8 turns; the recap waits for LESSON-05', () => {
    expect(shape(template)).toEqual([
      'overview: overview-explain',
      `case 1/4: ${CASE}`,
      `case 2/4: ${CASE}`,
      `case 3/4: ${CASE}`,
      `case 4/4: ${CASE}`,
      'live_graphs 1/2: graphs-curve ?',
      'live_graphs 2/2: graphs-animate',
      'summary: summary-points+summary-preview',
    ]);
    for (const language of LANGUAGES) {
      const { skipped } = buildLessonFlow(template, language);
      expect(skipped).toEqual([{ stageId: 'recap', reason: expect.any(String) as string }]);
    }
  });

  it('adds real data by itself once the tool exists', () => {
    const turns = shape(template, [...DEFAULT_TUTOR_TOOLS, 'board_add_series']);
    expect(turns).toContain('live_graphs 1/2: graphs-curve+graphs-data ?');
  });

  it('takes the number of steps from the template', () => {
    const two = withStage('case', (stage) => ({
      ...stage,
      actions: stage.actions.map((a) => (a.repeat ? { ...a, repeat: { min: 2, max: 3 } } : a)),
    }));
    expect(shape(two).filter((turn) => turn.startsWith('case'))).toHaveLength(2);
  });

  it('skips a stage with nothing the tutor can do and says why', () => {
    const custom = withStage('live_graphs', (stage) => ({
      ...stage,
      actions: stage.actions.filter((action) => action.kind === 'show_live_data'),
    }));
    expect(shape(custom).some((turn) => turn.startsWith('live_graphs'))).toBe(false);
    expect(buildLessonFlow(custom, 'en').skipped.map((s) => s.stageId)).toEqual([
      'recap',
      'live_graphs',
    ]);
  });
});

describe('a whole lesson', () => {
  it('goes through every stage, one turn per click', async () => {
    const h = await lesson([
      { steps: theory },
      ...['t1', 't2', 't3', 't4', 't5'].map((id) => ({ steps: pair(id) })),
      { steps: theory },
      { steps: theory },
    ]);
    expect(valid(h.runner).stages.map((s) => s.status)).toEqual([
      'skipped',
      ...Array<string>(4).fill('upcoming'),
    ]);

    expect((await h.runner.start()).phase).toBe('read_step');
    expect(valid(h.runner)).toMatchObject({ now: 'read_step', task: null, controls: ['next'] });

    for (let step = 1; step <= 4; step += 1) {
      expect((await h.next()).phase).toBe('awaiting_answer');
      const view = valid(h.runner);
      expect(view).toMatchObject({ step: { current: step, total: 4 }, now: 'solve_task' });
      expect(view).toMatchObject({ controls: [], task: { taskId: `t${step}`, frameId: 'a' } });
      expect(view.task?.hints).toEqual({ levels: ['hint', 'solved_step'], opened: 0 });
      expect(JSON.stringify(view)).not.toMatch(/SECRET|731948/);
      h.runner.submitAnswer(RIGHT);
      expect(valid(h.runner)).toMatchObject({ task: null, controls: ['next'] });
      // A correct answer alone calls no model.
      expect(h.session.prompts).toHaveLength(step + 1);
    }

    expect((await h.next()).stageId).toBe('live_graphs');
    h.runner.submitAnswer(RIGHT);
    expect(await h.next()).toMatchObject({ stageId: 'live_graphs', phase: 'read_step' });
    expect(await h.next()).toMatchObject({ stageId: 'summary', phase: 'finished' });
    const end = valid(h.runner);
    expect(end.stages.map((s) => s.status)).toEqual(['skipped', 'done', 'done', 'done', 'done']);
    expect(end).toMatchObject({ step: null, controls: [], now: 'lesson_ending' });
    expect(h.refusal()).toBe('step_mismatch');
    expect(h.session.prompts).toHaveLength(8);
    expect(h.outcomes.every((code) => code === 'ok')).toBe(true);
  });

  it('a wrong answer does not pass the task; the tutor learns the number of attempts', async () => {
    const h = await lesson([{ steps: theory }, { steps: pair('t1') }, { steps: pair('t2') }]);
    await h.runner.start();
    await h.next();
    expect(h.refusal()).toBe('task_open');
    h.runner.submitAnswer(WRONG);
    expect(h.refusal()).toBe('task_open');
    expect(valid(h.runner)).toMatchObject({
      now: 'fix_answer',
      controls: [],
      task: { taskId: 't1' },
    });
    expect(h.session.prompts).toHaveLength(2);
    h.runner.submitAnswer(RIGHT);
    await h.next();
    const text = h.session.promptTexts[2]!;
    expect(text).toContain('Крок 2 з 4');
    expect(text).toContain('(`t1`) розвʼязано правильно, спроб: 2');
    expect(text).not.toMatch(/SECRET|731948/);
  });

  describe('a task the student cannot solve', () => {
    async function onTask(second: StepInput[] = pair('t2')) {
      const h = await lesson([{ steps: theory }, { steps: pair('t1') }, { steps: second }]);
      await h.runner.start();
      await h.next();
      return h;
    }
    const fail = (h: Awaited<ReturnType<typeof onTask>>, times: number): void => {
      for (let i = 0; i < times; i += 1) h.runner.submitAnswer(WRONG);
    };

    it('opens "Next" after the third failed attempt, not after the second', async () => {
      const h = await onTask();
      fail(h, FAILED_ATTEMPTS_BEFORE_NEXT - 1);
      expect(valid(h.runner).controls).toEqual([]);
      expect(h.refusal()).toBe('task_open');
      fail(h, 1);
      expect(valid(h.runner)).toMatchObject({
        controls: ['next'],
        now: 'fix_answer',
        task: { taskId: 't1' },
      });
      // No turn without a click.
      expect(h.session.prompts).toHaveLength(2);
    });

    it('still takes a right answer after that', async () => {
      const h = await onTask();
      fail(h, 3);
      h.runner.submitAnswer(RIGHT);
      expect(valid(h.runner)).toMatchObject({ controls: ['next'], task: null });
      await h.next();
      expect(h.session.promptTexts[2]).toContain('(`t1`) розвʼязано правильно, спроб: 4');
    });

    it('"Next" leaves it unsolved, tells the tutor and counts anew on the next task', async () => {
      const h = await onTask();
      fail(h, 3);
      expect(await h.next()).toMatchObject({ step: { current: 2 }, attempt: 0, lastCheck: null });
      const text = h.session.promptTexts[2]!;
      expect(text).toContain('(`t1`) студент не розвʼязав');
      expect(text).toContain('спроб 3, останній вердикт — `wrong`');
      expect(text).not.toContain('розвʼязано правильно');
      expect(text).not.toMatch(/SECRET|731948/);
      fail(h, 2);
      expect(h.refusal()).toBe('task_open');
    });

    it('counts "partial", but not a check that failed or was cancelled', async () => {
      const free: MicroTask = {
        ...{ id: 't1', conceptId: 'concept-a', check: 'freehand', prompt: 'Поясни.' },
      };
      const h = await lesson([
        { steps: theory },
        {
          steps: [
            frame,
            tool('lesson_set_micro_task', { task: free }),
            tool('board_add_answer_frame', {
              frameId: 'f',
              element: { answer: 't1', check: 'freehand' },
            }),
          ],
        },
        { steps: pair('t2') },
      ]);
      await h.runner.start();
      await h.next();
      const partial = (): void => {
        h.runner.submitAnswer();
        h.runner.acceptVerdict({ taskId: 't1', status: 'partial', summary: 'Майже.' });
      };
      partial();
      partial();
      h.runner.submitAnswer();
      h.runner.failActiveCheck();
      h.runner.submitAnswer();
      h.runner.cancelActiveCheck();
      expect(h.refusal()).toBe('task_open');
      partial();
      expect(valid(h.runner).controls).toEqual(['next']);
      h.runner.submitAnswer();
      expect(h.refusal()).toBe('task_open');
      h.runner.cancelActiveCheck();
      expect(valid(h.runner)).toMatchObject({ controls: ['next'], now: 'fix_answer' });
      await h.next();
      expect(h.session.promptTexts[2]).toContain('останній вердикт — `partial`');
    });
  });

  it('refuses a click on an older step and a second click while the tutor works', async () => {
    const h = await lesson([{ steps: theory }, { steps: pair('t1') }]);
    await h.runner.start();
    const seen = { stageId: 'overview', step: null };
    const first = h.runner.next(seen);
    expect(first.moved).toBe(true);
    expect(h.runner.next(seen)).toEqual({ moved: false, reason: 'step_mismatch' });
    expect(h.refusal()).toBe('tutor_busy');
    if (first.moved) await first.turn;
    expect(h.runner.next({ stageId: 'case', step: 2 })).toMatchObject({ reason: 'step_mismatch' });
    expect(h.session.prompts).toHaveLength(2);
  });

  it.each([
    ['without a task', { do: 'end' }],
    ['cancelled', { do: 'end', stopReason: 'cancelled' }],
    ['with an error', { do: 'fail', code: -32603, message: 'boom' }],
  ] as const satisfies readonly (readonly [string, StepInput])[])(
    'repeats a task turn that ended %s instead of passing the step over',
    async (_name, end) => {
      const h = await lesson([{ steps: theory }, { steps: [frame, end] }, { steps: pair('t1') }]);
      await h.runner.start();
      expect(['stalled', 'failed']).toContain((await h.next()).phase);
      expect(valid(h.runner).controls).toEqual(['next']);
      expect(await h.next()).toMatchObject({ phase: 'awaiting_answer', step: { current: 1 } });
      expect(h.session.promptTexts[1]).not.toContain('уже починався');
      expect(h.session.promptTexts[2]).toContain('уже починався');
    },
  );

  describe.each([
    ['the big picture', 0, 'overview', 'read_step'],
    ['the animated graph', 6, 'live_graphs', 'read_step'],
    ['the summary', 7, 'summary', 'finished'],
  ] as const)('%s with nothing on the board', (_name, index, stageId, done) => {
    const full = [
      { steps: theory },
      ...['t1', 't2', 't3', 't4', 't5'].map((id) => ({ steps: pair(id) })),
      { steps: theory },
      { steps: theory },
    ];
    const say: StepInput = { do: 'say', text: 'Поясню словами.' };

    it.each([
      ['no output', []],
      ['words in the chat only', [say]],
      ['an empty frame', [frame]],
      ['an empty turn cut by the limit', [{ do: 'end', stopReason: 'max_tokens' }]],
    ] as const satisfies readonly (readonly [string, readonly StepInput[]])[])(
      'is repeated after %s',
      async (_case, steps) => {
        const h = await lesson([
          ...full.slice(0, index),
          { steps: [...steps] },
          { steps: [frame, CURVE] },
        ]);
        await h.runner.start();
        for (let i = 1; i <= index; i += 1) {
          if (h.runner.getState().activeTask) h.runner.submitAnswer(RIGHT);
          await h.next();
        }
        const position = { stageId, step: h.runner.getState().step };
        expect(h.runner.getState()).toMatchObject({
          ...position,
          phase: 'stalled',
          stallReason: 'nothing_on_board',
        });
        expect(valid(h.runner).controls).toEqual(['next']);
        expect(await h.next()).toMatchObject({ ...position, phase: done, stallReason: null });
        expect(h.session.promptTexts.at(-1)).toContain('уже починався');
      },
    );
  });

  it('does not repeat an explanation cut by the token limit', async () => {
    const h = await lesson([{ steps: [...theory, { do: 'end', stopReason: 'max_tokens' }] }]);
    expect((await h.runner.start()).phase).toBe('read_step');
  });

  it('a late click on the first graph turn does not pass the second', async () => {
    const h = await lesson([{ steps: pair('t5') }, { steps: theory }]);
    await h.runner.runStage('live_graphs');
    h.runner.submitAnswer(RIGHT);
    const seen = { stageId: 'live_graphs', step: valid(h.runner).step?.current ?? null };
    const click = h.runner.next(seen);
    if (click.moved) await click.turn;
    expect(valid(h.runner)).toMatchObject({ step: { current: 2, total: 2 }, now: 'read_step' });
    expect(h.runner.next(seen)).toEqual({ moved: false, reason: 'step_mismatch' });
    expect(h.session.promptTexts[1]).toContain('Частина 2 з 2');
  });

  it('repeats an explanation the student stopped', async () => {
    const h = await lesson([
      { steps: [{ do: 'end', stopReason: 'cancelled' }] },
      { steps: theory },
      { steps: pair('t1') },
    ]);
    expect((await h.runner.start()).phase).toBe('failed');
    expect(await h.next()).toMatchObject({ stageId: 'overview', phase: 'read_step' });
    expect(await h.next()).toMatchObject({ stageId: 'case', phase: 'awaiting_answer' });
  });

  it('repeats a turn the agent did not take, with the system prompt', async () => {
    const h = await lesson([{ steps: theory }]);
    const prompt = h.session.prompt.bind(h.session);
    h.session.prompt = () => Promise.reject(new Error('not sent'));
    await expect(h.runner.start()).rejects.toThrow('not sent');
    h.session.prompt = prompt;
    expect((await h.next()).phase).toBe('read_step');
    expect(h.session.promptTexts[0]).toContain('Драбина підказок');
    expect(h.session.promptTexts[0]).not.toContain('уже починався');
  });

  it('a question in the chat in the middle of a stage leaves the lesson as it was', async () => {
    const h = await lesson([
      { steps: theory },
      { steps: pair('t1') },
      { steps: [{ do: 'say', text: 'Бо так.' }, ...pair('t9')] },
      { steps: pair('t2') },
    ]);
    await h.runner.start();
    await h.next();
    h.runner.submitAnswer(WRONG);
    const before = h.runner.getState();
    // Chat goes to the session past the runner; a task set there is refused.
    await h.session.prompt([{ type: 'text', text: 'Чому?' }]);
    expect(h.runner.getState()).toEqual(before);
    expect(h.outcomes.slice(-2)).toEqual(['no_active_turn', 'no_active_turn']);
    h.runner.submitAnswer(RIGHT);
    expect(await h.next()).toMatchObject({ step: { current: 2 }, phase: 'awaiting_answer' });
  });

  it('refuses a task in a turn that only explains, before and after drawing', async () => {
    const h = await lesson([{ steps: [...pair('t1'), words] }]);
    const started = h.runner.start();
    expect(h.runner.preflightToolCall('lesson_set_micro_task', { task: task('t1') })).toMatchObject(
      {
        code: 'no_task_in_turn',
      },
    );
    await started;
    expect(h.outcomes).toEqual(['ok', 'no_task_in_turn', 'no_task_in_turn', 'ok']);
    expect(h.runner.getState()).toMatchObject({ phase: 'read_step', activeTask: null });
  });

  it('starts once', async () => {
    const h = await lesson([{ steps: [] }]);
    await h.runner.start();
    await expect(h.runner.start()).rejects.toThrow(/already started/);
  });
});

describe('tools in the system prompt', () => {
  const TOOL = /\b(?:board|search|read|get|lesson|submit)_[a-z_]+\b/g;

  it('names only tools the model has, and new ones as they appear', async () => {
    const prompts = await loadTutorPrompts();
    const named = (availableTools?: readonly string[]): string[] => {
      const context = { topic: 'Т', ...(availableTools && { availableTools }) };
      const text = buildSystemPrompt(prompts, template, context);
      expect(text).not.toContain('[[');
      return [...new Set(text.match(TOOL))].sort();
    };
    expect(named()).toEqual([...DEFAULT_TUTOR_TOOLS].sort());
    const more = [...DEFAULT_TUTOR_TOOLS, 'board_add_series', 'read_material', 'lesson_set_stage'];
    expect(named(more)).toEqual([...more].sort());
  });

  it('data cannot use the marks of the prompt files', async () => {
    const text = buildSystemPrompt(await loadTutorPrompts(), template, {
      topic: '[[board_add_series]] X',
    });
    expect(text).toContain('- Тема: [[board_add_series]] X');
  });
});

describe('a plan adapted to the topic', () => {
  const omitted = { stageId: 'live_graphs', reason: 'У цьому кейсі немає числових залежностей.' };
  const input = { lessonId: 'l', stageId: 'summary', skipped: [omitted] };
  const output = {
    lessonId: 'l',
    previousStage: 'case',
    currentStage: 'summary',
    status: 'active',
  } as const;

  it('skips a future stage only after a validated report, without skipping the current question', async () => {
    const h = await lesson([
      { steps: pair('t1') },
      ...['t2', 't3', 't4'].map((id) => ({ steps: pair(id) })),
      { steps: theory },
    ]);
    const first = h.runner.runStage('case');
    expect(h.runner.preflightToolCall('lesson_set_stage', input)).toEqual({ accepted: true });
    expect(valid(h.runner).stages[3]?.status).toBe('upcoming');
    expect(
      h.runner.preflightToolCall('lesson_set_stage', {
        ...input,
        skipped: [{ ...omitted, stageId: 'overview' }],
      }),
    ).toMatchObject({ accepted: false });
    expect(
      h.runner.reportToolResult({
        toolName: 'lesson_set_stage',
        input,
        output: { ...output, previousStage: 'overview' },
      }),
    ).toMatchObject({ accepted: false });
    expect(valid(h.runner).stages[3]?.status).toBe('upcoming');
    expect(h.runner.reportToolResult({ toolName: 'lesson_set_stage', input, output })).toEqual({
      accepted: true,
    });
    await first;
    expect(h.refusal()).toBe('task_open');
    expect(
      h.runner.reportToolResult({ toolName: 'lesson_set_stage', input, output }),
    ).toMatchObject({ code: 'no_active_turn' });
    expect(valid(h.runner).stages[3]).toMatchObject({
      status: 'skipped',
      skipReason: omitted.reason,
    });
    for (let i = 1; i <= 4; i++) {
      expect(h.runner.getState().step?.current).toBe(i);
      h.runner.submitAnswer(RIGHT);
      await h.next();
    }
    expect(h.runner.getState()).toMatchObject({ stageId: 'summary', phase: 'finished' });
    expect(h.session.prompts).toHaveLength(5);
  });

  it('keeps the theory and the summary', async () => {
    const h = await lesson([{ steps: [] }]);
    const turn = h.runner.start();
    const refuse = (stageId: string, ids: string[]) =>
      h.runner.preflightToolCall('lesson_set_stage', {
        lessonId: 'l',
        stageId,
        skipped: ids.map((id) => ({ stageId: id, reason: 'Ні.' })),
      });
    expect(refuse('live_graphs', ['case'])).toMatchObject({ code: 'stage_required' });
    expect(refuse('summary', ['case', 'live_graphs'])).toMatchObject({ code: 'stage_required' });
    await turn;
    expect(template.stages.filter(isOptionalStage).map((stage) => stage.id)).toEqual([
      'recap',
      'overview',
      'live_graphs',
    ]);
  });
});

it('counts short lines per frame across tool calls without charging failed writes or previews', async () => {
  const h = await lesson([{ steps: [] }]);
  const turn = h.runner.start();
  const text = (value: string, frameId = 'f') => ({ frameId, element: { text: value } });
  const preview = (value: string, frameId = 'f') =>
    h.runner.preflightToolCall('board_add_text', text(value, frameId));
  expect(preview('1\r\n2\n3').accepted).toBe(true);
  expect(preview('1\r\n2\n3\u20284')).toMatchObject({ code: 'theory_too_long' });
  expect(preview('1\n2\n3').accepted).toBe(true);
  expect(
    h.runner.reportToolResult({
      toolName: 'board_add_text',
      input: text('1\r\n2'),
      output: { id: 'text1' },
    }),
  ).toEqual({ accepted: true });
  expect(preview('3').accepted).toBe(true);
  expect(preview('3\n4')).toMatchObject({ code: 'theory_too_long' });
  expect(preview('1\n2\n3', 'other').accepted).toBe(true);
  await turn;
  expect(h.session.promptTexts[0]).toContain('не більше 3 коротких рядків');
  expect(h.session.promptTexts[0]).toContain('Теорію пояснюй на дошці');
});

it('counts a long line as several; blank lines and formulas are free', async () => {
  const h = await lesson([{ steps: [] }]);
  const turn = h.runner.start();
  const accepted = (text: string, latex = false): boolean =>
    h.runner.preflightToolCall('board_add_text', {
      frameId: 'f',
      element: { text, ...(latex && { latex }) },
    }).accepted;
  expect(accepted('а'.repeat(3 * MAX_THEORY_LINE_CHARS))).toBe(true);
  expect(accepted('а'.repeat(3 * MAX_THEORY_LINE_CHARS + 1))).toBe(false);
  expect(accepted('1\n\n2\n\n3')).toBe(true);
  expect(accepted('a \\\\\n b \\\\\n c \\\\\n d', true)).toBe(true);
  await turn;
});
