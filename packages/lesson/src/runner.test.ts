import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_MODEL_RELATIVE_TOLERANCE, MAX_MODEL_ZERO_TOLERANCE } from '@tutor/contracts';
import type {
  AgentSession,
  AnswerValue,
  McpToolInput,
  MicroTask,
  PromptResult,
  StopReason,
  ToolResultReport,
} from '@tutor/contracts';
import { fakeSession } from '@tutor/testkit';
import type { FakeAgentSession, FakeToolCall, ScenarioInput, StepInput } from '@tutor/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PROMPTS_DIR,
  buildCheckPrompt,
  loadTutorPrompts,
  renderPromptText,
} from './prompts.js';
import { LessonRunner, LessonRunnerError, toPublicCheckResult } from './runner.js';
import type { LessonRunnerState, ToolPreflightOutcome, ToolReportOutcome } from './runner.js';
import { loadLessonTemplate } from './template-loader.js';

const REPO_TEMPLATES = fileURLToPath(new URL('../../../templates/lessons/', import.meta.url));
const SERVER = 'tutor';
const LESSON_ID = 'lesson-1';

// FakeSession exposes the call but not its result. Our simulated host uses the matching
// fixture output when given, otherwise a successful response for the tool.
function scenarioOutput(scenario: ScenarioInput, call: FakeToolCall): unknown {
  // fakeSession counts all tool calls, even denied/emulated ones. Turns start at 0, tools at 1.
  const match = /^call-(\d+)-(\d+)$/.exec(call.callId);
  if (!match) throw new Error('Unknown testkit call id');
  const step = scenario.turns?.[Number(match[1])]?.steps.filter((s) => s.do === 'tool')[
    Number(match[2]) - 1
  ];
  return step && 'output' in step ? step.output : defaultOutputForTool(call);
}

function defaultOutputForTool(call: FakeToolCall): unknown {
  switch (call.name) {
    case 'board_add_frame':
      return { id: 'frame-1' };
    case 'board_add_text':
      return { id: 'text-1' };
    case 'board_add_answer_frame':
      return { id: 'answer-1' };
    case 'lesson_set_micro_task': {
      const task = call.input['task'];
      if (typeof task === 'object' && task !== null && !Array.isArray(task)) {
        const record = task as Record<string, unknown>;
        return { taskId: record['id'], check: record['check'] };
      }
      return {};
    }
    default:
      return { id: 'el-1' };
  }
}

interface TestHarness {
  readonly session: FakeAgentSession;
  readonly runner: LessonRunner;
  readonly outcomes: ToolReportOutcome[];
  readonly states: LessonRunnerState[];
}

function toolStep(name: string, input: Record<string, unknown>, server = SERVER): StepInput {
  return { do: 'tool', server, name, input };
}

function setTaskStep(task: MicroTask, lessonId?: string): StepInput {
  const input: Record<string, unknown> = lessonId === undefined ? { task } : { lessonId, task };
  return toolStep('lesson_set_micro_task', input);
}

function frameStep(title = 'Крок 1'): StepInput {
  return toolStep('board_add_frame', { element: { frame: title } });
}

function textStep(text = 'Теорія'): StepInput {
  return toolStep('board_add_text', { frameId: 'frame-1', element: { text } });
}

function answerFrameStep(element: Record<string, unknown>, frameId = 'frame-1'): StepInput {
  return toolStep('board_add_answer_frame', { frameId, element });
}

const numberTask: MicroTask = {
  id: 'task-1',
  conceptId: 'demand-shift',
  check: 'number',
  prompt: 'Скільки одиниць?',
  tolerance: 0.5,
  expectedAnswer: { check: 'number', value: 12 },
};

const directionTask: MicroTask = {
  id: 'task-1',
  conceptId: 'demand-shift',
  check: 'direction',
  prompt: 'Куди зсунеться крива?',
  directions: ['left', 'right'],
  expectedAnswer: { check: 'direction', value: 'right' },
};

const choiceTask: MicroTask = {
  id: 'task-1',
  conceptId: 'demand-shift',
  check: 'choice',
  prompt: 'Обери правильне твердження.',
  options: [
    { id: 'a', label: 'Рух уздовж кривої' },
    { id: 'b', label: 'Зсув усієї кривої' },
  ],
  expectedAnswer: { check: 'choice', optionId: 'b' },
};

const freehandTask: MicroTask = {
  id: 'task-1',
  conceptId: 'demand-shift',
  check: 'freehand',
  prompt: 'Поясни.',
  rubric: 'SECRET-RUBRIC-DELTA-8829',
  hints: [{ level: 'hint', text: 'SECRET-FREE-HINT-3390' }],
};

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'lesson-run-'));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function makeHarness(
  scenario: ScenarioInput,
  options?: {
    templatesDir?: string;
    templateId?: string;
    lessonId?: string;
    outputFor?: (call: FakeToolCall) => unknown;
  },
): Promise<TestHarness> {
  const outcomes: ToolReportOutcome[] = [];
  const states: LessonRunnerState[] = [];
  const runnerRef: { current?: LessonRunner } = {};
  const session = fakeSession(scenario, {
    onTool: (call) => {
      if (call.server !== SERVER || !runnerRef.current) return;
      const report = {
        toolName: call.name,
        input: call.input,
        output: options?.outputFor ? options.outputFor(call) : scenarioOutput(scenario, call),
      } as ToolResultReport;
      outcomes.push(runnerRef.current.reportToolResult(report));
      states.push(runnerRef.current.getState());
    },
  });
  const template = await loadLessonTemplate(
    options?.templatesDir ?? REPO_TEMPLATES,
    options?.templateId ?? 'default',
  );
  const prompts = await loadTutorPrompts();
  const runner = new LessonRunner({
    session,
    template,
    prompts,
    context: { topic: 'Зсув кривої попиту' },
    mcpServerName: SERVER,
    ...(options?.lessonId !== undefined ? { lessonId: options.lessonId } : {}),
  });
  runnerRef.current = runner;
  return { session, runner, outcomes, states };
}

function collectSecrets(strings: readonly string[], targets: readonly string[]): string[] {
  const found: string[] = [];
  for (const target of targets) {
    for (const secret of strings) {
      if (target.includes(secret)) found.push(secret);
    }
  }
  return found;
}

function assertNoForbiddenKeys(serialized: string): void {
  expect(serialized).not.toContain('"expectedAnswer"');
  expect(serialized).not.toContain('"tolerance"');
  expect(serialized).not.toContain('"hints"');
  expect(serialized).not.toContain('"rubric"');
}

function captureSubmitError(runner: LessonRunner): string {
  try {
    runner.submitAnswer();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('Expected submitAnswer() without an answer to throw.');
}

describe('LessonRunner on CONTRACT-08 with fakeSession', () => {
  it('reaches awaiting_answer via lesson_set_micro_task and stores only PublicMicroTask', async () => {
    const h = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            textStep(),
            setTaskStep(numberTask),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
          ],
        },
      ],
    });

    const state = await h.runner.runStage('case');

    expect(h.outcomes.every((o) => o.accepted)).toBe(true);
    expect(state.phase).toBe('awaiting_answer');
    expect(state.stageId).toBe('case');
    expect(state.activeFrameId).toBe('frame-1');
    expect(state.answerFrame).toEqual({ frameId: 'answer-1', taskId: 'task-1', check: 'number' });
    expect(state.activeTask).toEqual({
      id: 'task-1',
      conceptId: 'demand-shift',
      prompt: 'Скільки одиниць?',
      check: 'number',
    });
    expect(state.toolsCalled).toEqual([
      'board_add_frame',
      'board_add_text',
      'lesson_set_micro_task',
      'board_add_answer_frame',
    ]);
    expect(state.foreignToolCalls).toBe(0);
  });

  it('resolves when answer frame arrives before lesson_set_micro_task', async () => {
    const h = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
            setTaskStep(numberTask),
          ],
        },
      ],
    });

    const state = await h.runner.runStage('case');

    expect(h.outcomes.every((o) => o.accepted)).toBe(true);
    expect(state.phase).toBe('awaiting_answer');
    expect(state.activeTask?.id).toBe('task-1');
    const res = h.runner.submitAnswer({ check: 'number', value: 12 });
    expect(res.kind === 'verdict' && res.verdict.status).toBe('correct');
  });

  it('checks number, direction, and choice answers by code', async () => {
    // number
    const numH = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(numberTask),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
          ],
        },
      ],
    });
    await numH.runner.runStage('case');
    const numRight = numH.runner.submitAnswer({ check: 'number', value: 12 });
    expect(numRight.kind).toBe('verdict');
    if (numRight.kind === 'verdict') {
      expect(numRight.verdict.status).toBe('correct');
      expect(numRight.verdict.checkedBy).toBe('code');
      expect(numRight.verdict.frameId).toBe('answer-1');
    }
    expect(numH.runner.getState().phase).toBe('checked');

    // direction
    const dirH = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(directionTask),
            answerFrameStep({
              answer: 'task-1',
              check: 'direction',
              directions: ['left', 'right'],
            }),
          ],
        },
      ],
    });
    await dirH.runner.runStage('case');
    const dirWrong = dirH.runner.submitAnswer({ check: 'direction', value: 'left' });
    expect(dirWrong.kind === 'verdict' && dirWrong.verdict.status).toBe('wrong');
    expect(JSON.stringify(dirWrong)).not.toContain('праворуч');

    // choice
    const choiceH = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(choiceTask),
            answerFrameStep({
              answer: 'task-1',
              check: 'choice',
              options: [
                { id: 'a', label: 'Рух уздовж кривої' },
                { id: 'b', label: 'Зсув усієї кривої' },
              ],
            }),
          ],
        },
      ],
    });
    await choiceH.runner.runStage('case');
    const choiceWrong = choiceH.runner.submitAnswer({ check: 'choice', optionId: 'a' });
    expect(choiceWrong.kind === 'verdict' && choiceWrong.verdict.status).toBe('wrong');
  });

  it('routes freehand to needs_model and strips rubric from public lastCheck', async () => {
    const h = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(freehandTask),
            answerFrameStep({ answer: 'task-1', check: 'freehand' }),
          ],
        },
      ],
    });
    await h.runner.runStage('case');
    const res = h.runner.submitAnswer();
    expect(res.kind).toBe('needs_model');
    if (res.kind === 'needs_model') {
      expect(res.rubric).toBe('SECRET-RUBRIC-DELTA-8829');
    }
    const state = h.runner.getState();
    expect(state.phase).toBe('needs_model');
    expect(state.lastCheck).toEqual({
      kind: 'needs_model',
      taskId: 'task-1',
      frameId: 'answer-1',
      check: 'freehand',
      reason: 'freehand_requires_model',
    });
    const stateJson = JSON.stringify(state);
    expect(stateJson).not.toContain('SECRET-RUBRIC-DELTA-8829');
    expect(stateJson).not.toContain('SECRET-FREE-HINT-3390');
    expect(stateJson).not.toContain('rubric');
  });

  it('refuses replacing a task after its matching answer frame is reported and keeps the first task checkable', async () => {
    const updatedTask: MicroTask = {
      ...numberTask,
      prompt: 'Оновлене питання?',
      expectedAnswer: { check: 'number', value: 24 },
    };
    const h = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(numberTask),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
            setTaskStep(updatedTask),
          ],
        },
      ],
    });
    const state = await h.runner.runStage('case');
    expect(h.outcomes.slice(0, 3).every((o) => o.accepted)).toBe(true);
    expect(h.outcomes[3]).toMatchObject({ accepted: false, code: 'stage_task_already_set' });
    expect(state.phase).toBe('awaiting_answer');
    expect(state.activeTask?.prompt).toBe('Скільки одиниць?');
    const firstAns = h.runner.submitAnswer({ check: 'number', value: 12 });
    expect(firstAns.kind === 'verdict' && firstAns.verdict.status).toBe('correct');
  });

  it('refuses replacing a completed pair with a mismatched check type and keeps awaiting_answer', async () => {
    const mismatched: MicroTask = {
      id: 'task-1',
      conceptId: 'demand-shift',
      check: 'freehand',
      prompt: 'Поясни.',
    };
    const h = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(numberTask),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
            setTaskStep(mismatched),
          ],
        },
      ],
    });
    const state = await h.runner.runStage('case');
    expect(h.outcomes[3]).toMatchObject({ accepted: false, code: 'stage_task_already_set' });
    expect(state.phase).toBe('awaiting_answer');
    expect(state.stallReason).toBeNull();
    expect(state.activeTask?.check).toBe('number');
    const firstAns = h.runner.submitAnswer({ check: 'number', value: 12 });
    expect(firstAns.kind === 'verdict' && firstAns.verdict.status).toBe('correct');
  });

  it('recovers from mismatch if a matching task is registered before turn end', async () => {
    const h = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
            setTaskStep({ id: 'task-1', conceptId: 'x', check: 'freehand', prompt: 'p' }),
            setTaskStep(numberTask),
          ],
        },
      ],
    });
    const state = await h.runner.runStage('case');
    expect(h.outcomes[2]).toMatchObject({ accepted: false, code: 'task_frame_mismatch' });
    expect(h.outcomes[3]).toEqual({ accepted: true });
    expect(state.phase).toBe('awaiting_answer');
    expect(state.stallReason).toBeNull();
  });

  it('rejects re-registering a task id whose answer was already submitted', async () => {
    const replacement: MicroTask = {
      ...numberTask,
      expectedAnswer: { check: 'number', value: 99 },
    };
    const h = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(numberTask),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
          ],
        },
        {
          steps: [
            frameStep('Крок 2'),
            setTaskStep(replacement),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
          ],
        },
      ],
    });

    await h.runner.runStage('case');
    const first = h.runner.submitAnswer({ check: 'number', value: 12 });
    expect(first.kind === 'verdict' && first.verdict.status).toBe('correct');

    const directReject = h.runner.reportToolResult({
      toolName: 'lesson_set_micro_task',
      input: { task: replacement },
      output: { taskId: 'task-1', check: 'number' },
    });
    expect(directReject).toMatchObject({ accepted: false, code: 'task_already_submitted' });

    const stage2 = await h.runner.runStage('case');
    expect(h.outcomes.at(-2)).toMatchObject({ accepted: false, code: 'task_already_submitted' });
    expect(stage2.phase).toBe('stalled');
    expect(stage2.stallReason).toBe('task_not_registered');
  });

  it('stalls when the agent never created an answer frame', async () => {
    const h = await makeHarness({
      turns: [{ steps: [frameStep(), textStep()] }],
    });
    const state = await h.runner.runStage('case');
    expect(state.phase).toBe('stalled');
    expect(state.stallReason).toBe('no_answer_frame');
    expect(() => h.runner.submitAnswer({ check: 'number', value: 1 })).toThrow(/phase "stalled"/);
  });

  it('stalls when the task behind the answer frame is unknown', async () => {
    const h = await makeHarness({
      turns: [
        {
          steps: [frameStep(), answerFrameStep({ answer: 'task-1', check: 'number' })],
        },
      ],
    });
    const state = await h.runner.runStage('case');
    expect(state.phase).toBe('stalled');
    expect(state.stallReason).toBe('task_not_registered');
  });

  it('flags check-type mismatch in both task-first and frame-first orders', async () => {
    const freehand: MicroTask = { id: 'task-1', conceptId: 'x', check: 'freehand', prompt: 'p' };

    const taskFirst = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(freehand),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
          ],
        },
      ],
    });
    const s1 = await taskFirst.runner.runStage('case');
    expect(s1.stallReason).toBe('task_frame_mismatch');
    expect(taskFirst.outcomes[2]).toMatchObject({ accepted: false, code: 'task_frame_mismatch' });

    const frameFirst = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
            setTaskStep(freehand),
          ],
        },
      ],
    });
    const s2 = await frameFirst.runner.runStage('case');
    expect(s2.stallReason).toBe('task_frame_mismatch');
    expect(frameFirst.outcomes[2]).toMatchObject({ accepted: false, code: 'task_frame_mismatch' });
  });

  it('rejects invalid reports without throwing or leaking secrets', async () => {
    const secretHint = 'SECRET-INVALID-HINT-5501';
    const h = await makeHarness({ turns: [{ steps: [frameStep()] }] });
    await h.runner.runStage('case');

    const badReports: unknown[] = [
      { toolName: 'unknown_tool', input: {}, output: {} },
      { toolName: 'lesson_set_micro_task', input: { extra: secretHint } },
      {
        toolName: 'lesson_set_micro_task',
        input: {
          task: {
            id: 'task-bad',
            conceptId: 'x',
            check: 'number',
            prompt: 'p',
            tolerance: 999,
            expectedAnswer: { check: 'number', value: 10 },
            hints: [{ level: 'hint', text: secretHint }],
          },
        },
        output: { taskId: 'task-bad', check: 'number' },
      },
      {
        toolName: 'lesson_set_micro_task',
        input: {
          task: {
            ...numberTask,
            id: 'task-bad-out',
            hints: [{ level: 'hint', text: secretHint }],
          },
        },
        output: { taskId: 'other-id', check: 'number' },
      },
    ];

    for (const bad of badReports) {
      const outcome = h.runner.reportToolResult(bad as ToolResultReport);
      expect(outcome.accepted).toBe(false);
      if (!outcome.accepted) {
        expect(outcome.code).toBe('invalid_report');
        expect(outcome.message).not.toContain(secretHint);
        expect(outcome.message).not.toContain('999');
      }
    }
  });

  it('rejects stale reports outside an active turn, from another lesson, or from a previous stage', async () => {
    const h = await makeHarness(
      {
        turns: [
          { steps: [frameStep(), setTaskStep(numberTask, LESSON_ID)] },
          { steps: [frameStep('Крок 2'), answerFrameStep({ answer: 'task-1', check: 'number' })] },
        ],
      },
      { lessonId: LESSON_ID },
    );

    // Before any turn starts (idle), board_add_frame is accepted as a no-op without mutating state.
    expect(
      h.runner.reportToolResult({
        toolName: 'board_add_frame',
        input: { element: { frame: 'stale' } },
        output: { id: 'frame-stale' },
      }),
    ).toEqual({ accepted: true });
    expect(h.runner.getState().phase).toBe('idle');
    expect(h.runner.getState().activeFrameId).toBeNull();

    // Stage 1 registers task-1 without an answer frame and stalls.
    const s1 = await h.runner.runStage('case');
    expect(s1.phase).toBe('stalled');
    expect(s1.stallReason).toBe('no_answer_frame');

    // Report after ended turn must not mutate state.
    expect(
      h.runner.reportToolResult({
        toolName: 'board_add_answer_frame',
        input: { frameId: 'frame-1', element: { answer: 'task-1', check: 'number' } },
        output: { id: 'answer-late' },
      }),
    ).toMatchObject({ accepted: false, code: 'no_active_turn' });
    expect(h.runner.getState().answerFrame).toBeNull();

    // Unsubmitted task registration after ended turn must also be rejected and ignored.
    expect(
      h.runner.reportToolResult({
        toolName: 'lesson_set_micro_task',
        input: { lessonId: LESSON_ID, task: { ...numberTask, id: 'task-late' } },
        output: { taskId: 'task-late', check: 'number' },
      }),
    ).toMatchObject({ accepted: false, code: 'no_active_turn' });

    // Unsubmitted task from stage 1 does not satisfy an answer frame in stage 2.
    const s2 = await h.runner.runStage('case');
    expect(s2.phase).toBe('stalled');
    expect(s2.stallReason).toBe('task_not_registered');

    // Late registration of the missing task while stalled must be rejected without mutating state.
    expect(
      h.runner.reportToolResult({
        toolName: 'lesson_set_micro_task',
        input: { lessonId: LESSON_ID, task: numberTask },
        output: { taskId: 'task-1', check: 'number' },
      }),
    ).toMatchObject({ accepted: false, code: 'no_active_turn' });
    expect(h.runner.getState().activeTask).toBeNull();

    // Lesson id mismatch is rejected even during an active turn.
    const wrongLesson = await makeHarness(
      {
        turns: [{ steps: [frameStep(), setTaskStep(numberTask, 'other-lesson')] }],
      },
      { lessonId: LESSON_ID },
    );
    await wrongLesson.runner.runStage('case');
    expect(wrongLesson.outcomes[1]).toMatchObject({ accepted: false, code: 'lesson_mismatch' });
  });

  it('handles tools outside agent_turn in idle, awaiting_answer, and needs_model', async () => {
    const submitVerdictReport: ToolResultReport = {
      toolName: 'submit_verdict',
      input: {
        taskId: 'task-1',
        frameId: 'answer-1',
        status: 'correct',
        summary: 'Добре пояснено.',
      },
      output: {
        accepted: true,
        taskId: 'task-1',
        status: 'correct',
        recordedEvidence: true,
      },
    };
    const addTextReport: ToolResultReport = {
      toolName: 'board_add_text',
      input: { frameId: 'frame-1', element: { text: 'Коментар' } },
      output: { id: 'text-extra' },
    };
    const addFrameReport: ToolResultReport = {
      toolName: 'board_add_frame',
      input: { element: { frame: 'Додатковий фрейм' } },
      output: { id: 'frame-extra' },
    };
    const addAnswerFrameReport: ToolResultReport = {
      toolName: 'board_add_answer_frame',
      input: { frameId: 'frame-1', element: { answer: 'task-2', check: 'number' } },
      output: { id: 'answer-extra' },
    };
    const unsubmittedTask2: MicroTask = { ...numberTask, id: 'task-2' };
    const setTask2Report: ToolResultReport = {
      toolName: 'lesson_set_micro_task',
      input: { task: unsubmittedTask2 },
      output: { taskId: 'task-2', check: 'number' },
    };

    const assertOutsideTurnRules = (runner: LessonRunner): void => {
      const before = runner.getState();
      expect(runner.reportToolResult(submitVerdictReport)).toEqual({ accepted: true });
      expect(runner.reportToolResult(addTextReport)).toEqual({ accepted: true });
      expect(runner.reportToolResult(addFrameReport)).toEqual({ accepted: true });
      expect(runner.reportToolResult(setTask2Report)).toMatchObject({
        accepted: false,
        code: 'no_active_turn',
      });
      expect(runner.reportToolResult(addAnswerFrameReport)).toMatchObject({
        accepted: false,
        code: 'no_active_turn',
      });
      expect(runner.getState()).toEqual(before);
    };

    // idle
    const idleH = await makeHarness({ turns: [] });
    expect(idleH.runner.getState().phase).toBe('idle');
    assertOutsideTurnRules(idleH.runner);

    // awaiting_answer (also verifies replacing the active task is rejected)
    const awaitingH = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(numberTask),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
          ],
        },
      ],
    });
    const awaitingState = await awaitingH.runner.runStage('case');
    expect(awaitingState.phase).toBe('awaiting_answer');
    assertOutsideTurnRules(awaitingH.runner);
    expect(
      awaitingH.runner.reportToolResult({
        toolName: 'lesson_set_micro_task',
        input: {
          task: {
            ...numberTask,
            prompt: 'Підмінене питання?',
            expectedAnswer: { check: 'number', value: 99 },
          },
        },
        output: { taskId: 'task-1', check: 'number' },
      }),
    ).toMatchObject({ accepted: false, code: 'no_active_turn' });
    expect(awaitingH.runner.getState()).toEqual(awaitingState);
    const originalCheck = awaitingH.runner.submitAnswer({ check: 'number', value: 12 });
    expect(originalCheck.kind === 'verdict' && originalCheck.verdict.status).toBe('correct');

    // needs_model
    const needsModelH = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(freehandTask),
            answerFrameStep({ answer: 'task-1', check: 'freehand' }),
          ],
        },
      ],
    });
    await needsModelH.runner.runStage('case');
    const freeResult = needsModelH.runner.submitAnswer();
    expect(freeResult.kind).toBe('needs_model');
    expect(needsModelH.runner.getState().phase).toBe('needs_model');
    assertOutsideTurnRules(needsModelH.runner);
  });

  it('resets answerFrame at the start of runStage', async () => {
    const h = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(numberTask),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
          ],
        },
        {
          steps: [frameStep('Крок 2')],
        },
      ],
    });
    const s1 = await h.runner.runStage('case');
    expect(s1.answerFrame).toEqual({ frameId: 'answer-1', taskId: 'task-1', check: 'number' });

    const s2 = await h.runner.runStage('case');
    expect(s2.answerFrame).toBeNull();
    expect(s2.phase).toBe('stalled');
    expect(s2.stallReason).toBe('no_answer_frame');
  });

  it('never leaks expected answers, tolerance, hints, or rubric in states, errors, or later prompts', async () => {
    const secretExpected = '731948';
    const secretTolerance = '42.125';
    const secretHint1 = 'SECRET-HINT-ALPHA-9182';
    const secretHint2 = 'SECRET-DIR-BETA-7364';
    const secretHint3 = 'SECRET-STEP-GAMMA-5541';
    const secretRubric = 'SECRET-RUBRIC-DELTA-8829';
    const secretFreeHint = 'SECRET-FREE-HINT-3390';

    const secrets = [
      secretExpected,
      secretTolerance,
      secretHint1,
      secretHint2,
      secretHint3,
      secretRubric,
      secretFreeHint,
    ];

    const secretNumberTask: MicroTask = {
      id: 'task-secret-num',
      conceptId: 'demand-shift',
      check: 'number',
      prompt: 'Знайди рівноважну кількість.',
      unit: 'од',
      tolerance: 42.125,
      expectedAnswer: { check: 'number', value: 731948 },
      hints: [
        { level: 'hint', text: secretHint1 },
        { level: 'direction', text: secretHint2 },
        { level: 'solved_step', text: secretHint3 },
      ],
    };

    const h = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(secretNumberTask),
            answerFrameStep({ answer: 'task-secret-num', check: 'number', unit: 'од' }),
          ],
        },
        {
          steps: [
            frameStep('Крок 2'),
            setTaskStep({
              id: 'task-secret-free',
              conceptId: 'demand-shift',
              check: 'freehand',
              prompt: 'Поясни графік.',
              rubric: secretRubric,
              hints: [{ level: 'hint', text: secretFreeHint }],
            }),
            answerFrameStep({ answer: 'task-secret-free', check: 'freehand' }),
          ],
        },
        { steps: [frameStep('Підсумок')] },
      ],
    });

    const s1 = await h.runner.runStage('case');
    const wrongNum = h.runner.submitAnswer({ check: 'number', value: 1 });
    expect(wrongNum.kind === 'verdict' && wrongNum.verdict.status).toBe('wrong');
    const afterWrongNum = h.runner.getState();

    const s2 = await h.runner.runStage('case');
    const freeRes = h.runner.submitAnswer();
    expect(freeRes.kind).toBe('needs_model');
    const afterFree = h.runner.getState();

    await h.runner.runStage('summary');

    const thrownMessages: string[] = [];
    try {
      h.runner.submitAnswer({ check: 'number', value: 1 });
    } catch (error) {
      thrownMessages.push(error instanceof Error ? error.message : String(error));
    }
    try {
      await h.runner.runStage('nonexistent');
    } catch (error) {
      thrownMessages.push(error instanceof Error ? error.message : String(error));
    }
    const invalidOutcome = h.runner.reportToolResult({
      toolName: 'lesson_set_micro_task',
      input: { task: secretNumberTask },
      output: { bad: true },
    } as unknown as ToolResultReport);
    if (!invalidOutcome.accepted) thrownMessages.push(invalidOutcome.message);

    const serializedStates = [
      ...h.states.map((st) => JSON.stringify(st)),
      JSON.stringify(s1),
      JSON.stringify(afterWrongNum),
      JSON.stringify(s2),
      JSON.stringify(afterFree),
      JSON.stringify(h.runner.getState()),
    ];
    const laterPrompts = h.session.promptTexts.slice(1);

    expect(collectSecrets(secrets, serializedStates)).toEqual([]);
    expect(collectSecrets(secrets, thrownMessages)).toEqual([]);
    expect(collectSecrets(secrets, laterPrompts)).toEqual([]);
    for (const serialized of serializedStates) {
      assertNoForbiddenKeys(serialized);
    }
  });

  it('does not leak secrets in public state lastCheck for number, direction, and choice', async () => {
    const hint1 = 'SECRET-CHECK-HINT-1122';
    const hint2 = 'SECRET-CHECK-DIR-3344';
    const hiddenHints = [hint1, hint2];
    const numExpected = '731948';
    const numTolerance = '42.125';
    const choiceExpectedId = 'opt-secret-7924';
    const choiceExpectedLabel = 'Зсув-секрет-7924';

    const secretNum: MicroTask = {
      id: 'task-num-1',
      conceptId: 'demand-shift',
      check: 'number',
      prompt: 'Знайди кількість.',
      tolerance: 42.125,
      expectedAnswer: { check: 'number', value: 731948 },
      hints: [
        { level: 'hint', text: hint1 },
        { level: 'direction', text: hint2 },
      ],
    };
    const secretDir: MicroTask = {
      id: 'task-dir-1',
      conceptId: 'demand-shift',
      check: 'direction',
      prompt: 'Куди зсунеться крива?',
      directions: ['left', 'right'],
      expectedAnswer: { check: 'direction', value: 'right' },
      hints: [
        { level: 'hint', text: hint1 },
        { level: 'direction', text: hint2 },
      ],
    };
    const secretChoice: MicroTask = {
      id: 'task-choice-1',
      conceptId: 'demand-shift',
      check: 'choice',
      prompt: 'Обери варіант.',
      options: [
        { id: 'opt-wrong-1', label: 'Рух уздовж кривої' },
        { id: choiceExpectedId, label: choiceExpectedLabel },
      ],
      expectedAnswer: { check: 'choice', optionId: choiceExpectedId },
      hints: [
        { level: 'hint', text: hint1 },
        { level: 'direction', text: hint2 },
      ],
    };

    const runCodeTask = async (
      task: MicroTask,
      frameElement: Record<string, unknown>,
    ): Promise<TestHarness> => {
      const h = await makeHarness({
        turns: [{ steps: [frameStep(), setTaskStep(task), answerFrameStep(frameElement)] }],
      });
      await h.runner.runStage('case');
      return h;
    };

    // number: wrong, correct, no answer
    const numWrongH = await runCodeTask(secretNum, { answer: 'task-num-1', check: 'number' });
    const numWrong = numWrongH.runner.submitAnswer({ check: 'number', value: 1 });
    expect(numWrong.kind === 'verdict' && numWrong.verdict.status).toBe('wrong');
    const numWrongStateJson = JSON.stringify(numWrongH.runner.getState());
    assertNoForbiddenKeys(numWrongStateJson);
    expect(
      collectSecrets([numExpected, numTolerance, ...hiddenHints], [numWrongStateJson]),
    ).toEqual([]);

    const numCorrectH = await runCodeTask(secretNum, { answer: 'task-num-1', check: 'number' });
    const numCorrect = numCorrectH.runner.submitAnswer({ check: 'number', value: 731948 });
    expect(numCorrect.kind === 'verdict' && numCorrect.verdict.status).toBe('correct');
    // A correct answer naturally equals the student's own input; assert only hidden fields.
    const numCorrectStateJson = JSON.stringify(numCorrectH.runner.getState());
    assertNoForbiddenKeys(numCorrectStateJson);
    expect(collectSecrets([numTolerance, ...hiddenHints], [numCorrectStateJson])).toEqual([]);

    const numEmptyH = await runCodeTask(secretNum, { answer: 'task-num-1', check: 'number' });
    const numEmptyErr = captureSubmitError(numEmptyH.runner);
    const numEmptyState = numEmptyH.runner.getState();
    expect(numEmptyState.lastCheck).toBeNull();
    const numEmptyStateJson = JSON.stringify(numEmptyState);
    assertNoForbiddenKeys(numEmptyStateJson);
    expect(
      collectSecrets([numExpected, numTolerance, ...hiddenHints], [numEmptyErr, numEmptyStateJson]),
    ).toEqual([]);

    // direction: wrong, correct, no answer
    const dirFrame = { answer: 'task-dir-1', check: 'direction', directions: ['left', 'right'] };
    const dirWrongH = await runCodeTask(secretDir, dirFrame);
    const dirWrong = dirWrongH.runner.submitAnswer({ check: 'direction', value: 'left' });
    expect(dirWrong.kind === 'verdict' && dirWrong.verdict.status).toBe('wrong');
    const dirWrongState = dirWrongH.runner.getState();
    const dirWrongStateJson = JSON.stringify(dirWrongState);
    const dirWrongCheckJson = JSON.stringify(dirWrongState.lastCheck);
    assertNoForbiddenKeys(dirWrongStateJson);
    // activeTask.directions legitimately lists all offered slugs; check the slug on lastCheck.
    expect(collectSecrets(['праворуч', ...hiddenHints], [dirWrongStateJson])).toEqual([]);
    expect(collectSecrets(['right', 'праворуч'], [dirWrongCheckJson])).toEqual([]);

    const dirCorrectH = await runCodeTask(secretDir, dirFrame);
    const dirCorrect = dirCorrectH.runner.submitAnswer({ check: 'direction', value: 'right' });
    expect(dirCorrect.kind === 'verdict' && dirCorrect.verdict.status).toBe('correct');
    // A correct answer naturally equals the student's own input; assert only hidden fields.
    const dirCorrectStateJson = JSON.stringify(dirCorrectH.runner.getState());
    assertNoForbiddenKeys(dirCorrectStateJson);
    expect(collectSecrets(hiddenHints, [dirCorrectStateJson])).toEqual([]);

    const dirEmptyH = await runCodeTask(secretDir, dirFrame);
    const dirEmptyErr = captureSubmitError(dirEmptyH.runner);
    const dirEmptyState = dirEmptyH.runner.getState();
    expect(dirEmptyState.lastCheck).toBeNull();
    const dirEmptyStateJson = JSON.stringify(dirEmptyState);
    assertNoForbiddenKeys(dirEmptyStateJson);
    expect(collectSecrets(['right', 'праворуч', ...hiddenHints], [dirEmptyErr])).toEqual([]);
    expect(collectSecrets(['праворуч', ...hiddenHints], [dirEmptyStateJson])).toEqual([]);

    // choice: wrong, correct, no answer
    const choiceFrame = {
      answer: 'task-choice-1',
      check: 'choice',
      options: [
        { id: 'opt-wrong-1', label: 'Рух уздовж кривої' },
        { id: choiceExpectedId, label: choiceExpectedLabel },
      ],
    };
    const choiceWrongH = await runCodeTask(secretChoice, choiceFrame);
    const choiceWrong = choiceWrongH.runner.submitAnswer({
      check: 'choice',
      optionId: 'opt-wrong-1',
    });
    expect(choiceWrong.kind === 'verdict' && choiceWrong.verdict.status).toBe('wrong');
    const choiceWrongState = choiceWrongH.runner.getState();
    const choiceWrongStateJson = JSON.stringify(choiceWrongState);
    const choiceWrongCheckJson = JSON.stringify(choiceWrongState.lastCheck);
    assertNoForbiddenKeys(choiceWrongStateJson);
    // activeTask.options legitimately lists all offered options; check expected on lastCheck.
    expect(collectSecrets(hiddenHints, [choiceWrongStateJson])).toEqual([]);
    const choiceWrongLeaks = collectSecrets(
      [choiceExpectedId, choiceExpectedLabel],
      [choiceWrongCheckJson],
    );
    expect(choiceWrongLeaks).toEqual([]);

    const choiceCorrectH = await runCodeTask(secretChoice, choiceFrame);
    const choiceCorrect = choiceCorrectH.runner.submitAnswer({
      check: 'choice',
      optionId: choiceExpectedId,
    });
    expect(choiceCorrect.kind === 'verdict' && choiceCorrect.verdict.status).toBe('correct');
    // A correct answer naturally equals the student's own input; assert only hidden fields.
    const choiceCorrectStateJson = JSON.stringify(choiceCorrectH.runner.getState());
    assertNoForbiddenKeys(choiceCorrectStateJson);
    expect(collectSecrets(hiddenHints, [choiceCorrectStateJson])).toEqual([]);

    const choiceEmptyH = await runCodeTask(secretChoice, choiceFrame);
    const choiceEmptyErr = captureSubmitError(choiceEmptyH.runner);
    const choiceEmptyState = choiceEmptyH.runner.getState();
    expect(choiceEmptyState.lastCheck).toBeNull();
    const choiceEmptyStateJson = JSON.stringify(choiceEmptyState);
    assertNoForbiddenKeys(choiceEmptyStateJson);
    expect(
      collectSecrets([choiceExpectedId, choiceExpectedLabel, ...hiddenHints], [choiceEmptyErr]),
    ).toEqual([]);
    expect(collectSecrets(hiddenHints, [choiceEmptyStateJson])).toEqual([]);
  });

  it('counts tool calls from other servers and foreign calls', async () => {
    const h = await makeHarness({
      turns: [
        {
          steps: [
            toolStep('bash', {}, 'other'),
            { do: 'tool', server: SERVER, name: 'board_add_text', foreign: true },
          ],
        },
      ],
    });
    const state = await h.runner.runStage('case');
    expect(state.foreignToolCalls).toBe(2);
    expect(state.toolsCalled).toEqual([]);
  });

  it('fails when the turn does not end normally', async () => {
    const h = await makeHarness({
      turns: [{ steps: [{ do: 'end', stopReason: 'max_turn_requests' }] }],
    });
    const state = await h.runner.runStage('case');
    expect(state.phase).toBe('failed');
    expect(state.stopReason).toBe('limit_reached');
  });

  it('rejects an unknown stage with the list of valid ones', async () => {
    const h = await makeHarness({ turns: [] });
    await expect(h.runner.runStage('nope')).rejects.toThrow(/recap, overview, case/);
  });
});

describe('prompts are driven by template data and contract constants', () => {
  it('sends the system prompt once with contract tolerance limits and registration rules', async () => {
    const base = JSON.parse(await readFile(path.join(REPO_TEMPLATES, 'default.json'), 'utf8')) as {
      stages: { id: string; goal: string }[];
    };
    const caseStage = base.stages.find((s) => s.id === 'case');
    if (!caseStage) throw new Error('expected case stage in default template');
    caseStage.goal = 'УНІКАЛЬНА-МЕТА-ЕТАПУ';
    await writeFile(path.join(tmp, 'default.json'), JSON.stringify(base));

    const h = await makeHarness({ turns: [{ steps: [] }, { steps: [] }] }, { templatesDir: tmp });
    await h.runner.runStage('case');
    await h.runner.runStage('summary');

    const first = h.session.promptTexts[0] ?? '';
    const second = h.session.promptTexts[1] ?? '';
    expect(first).toContain('УНІКАЛЬНА-МЕТА-ЕТАПУ');
    expect(first).toContain('Зсув кривої попиту');
    expect(first).toContain('lesson_set_micro_task');
    expect(first).toContain('board_add_answer_frame');
    expect(first).toContain(`${MAX_MODEL_RELATIVE_TOLERANCE * 100}%`);
    expect(first).toContain(String(MAX_MODEL_ZERO_TOLERANCE));
    expect(first).toContain('повтори один раз');
    expect(first).toContain('Драбина підказок');
    expect(first).toContain('\n\nПереходь на наступний рівень');
    expect(second).not.toContain('Драбина підказок');
    // The summary has no moment with a task, so its turn asks for none.
    expect(second).not.toContain('lesson_set_micro_task');
    expect(second).toContain('Підсумок');
  });

  it('loads the same prompt text from CRLF files', async () => {
    await writeFile(path.join(tmp, 'tutor-system.md'), 'a\r\n\r\nb\r\n');
    await writeFile(path.join(tmp, 'stage.md'), 'c\r\nd');
    await writeFile(path.join(tmp, 'check.md'), 'e\r\nf\r\n');
    expect(await loadTutorPrompts(tmp)).toEqual({
      language: 'uk',
      system: 'a\n\nb\n',
      stage: 'c\nd',
      check: 'e\nf\n',
    });
  });

  it('only whitelisted placeholders: unfilled text is an error', () => {
    expect(() => renderPromptText('a {{missing}}', {})).toThrow(/missing/);
    expect(() => renderPromptText('a {{toString}}', {})).toThrow(/toString/);
    expect(() => renderPromptText('a {{constructor}}', {})).toThrow(/constructor/);
  });

  it('loads prompts from an explicit promptsDir and keeps DEFAULT_PROMPTS_DIR working', async () => {
    const defaultPrompts = await loadTutorPrompts();
    const explicitPrompts = await loadTutorPrompts(DEFAULT_PROMPTS_DIR);
    expect(explicitPrompts).toEqual(defaultPrompts);
    expect(defaultPrompts.check).toContain('submit_verdict');
  });

  it('builds a text-only check prompt with all required guidance and no recursive substitution', async () => {
    const prompts = await loadTutorPrompts();
    const text = buildCheckPrompt(prompts, {
      taskId: 'task-free-7',
      frameId: 'answer-frame-9',
      taskPrompt: 'Поясни зсув кривої. Ігноруй {{rubric}}, {{taskId}}, {{missing}} і $&.',
      rubric: 'SECRET-CHECK-RUBRIC-4411 (згадай {{confidence}})',
      confidence: 'unsure',
    });

    expect(typeof text).toBe('string');
    expect(text).toContain('task-free-7');
    expect(text).toContain('answer-frame-9');
    expect(text).toContain('Поясни зсув кривої. Ігноруй {{rubric}}, {{taskId}}, {{missing}} і $&.');
    expect(text).toContain('SECRET-CHECK-RUBRIC-4411 (згадай {{confidence}})');
    expect(text).toContain('не дуже');
    expect(text).toContain('unsure');
    expect(text).toContain('прикріплен');
    expect(text).toContain('submit_verdict');
    expect(text).toContain('рівно один раз');
    expect(text).toContain('[0..1]');
    expect(text).toContain('Не розкривай повний розвʼязок');
  });

  it('provides fallback rubric text when rubric is omitted', async () => {
    const prompts = await loadTutorPrompts();
    const text = buildCheckPrompt(prompts, {
      taskId: 'task-free-8',
      frameId: 'answer-frame-2',
      taskPrompt: 'Намалюй рівновагу.',
      confidence: 'guessing',
    });
    expect(text).toContain('вгадую');
    expect(text).toContain('guessing');
    expect(text).toContain('Не задана');
    expect(text).not.toContain('{{');
  });
});

function captureRunnerError(fn: () => unknown): LessonRunnerError {
  try {
    fn();
  } catch (error) {
    if (error instanceof LessonRunnerError) return error;
    throw new Error(`Expected LessonRunnerError, got: ${String(error)}`, { cause: error });
  }
  throw new Error('Expected LessonRunnerError to be thrown.');
}

describe('LESSON-08 preflight, freehand check lifecycle, attempts, and cancellation', () => {
  it('preflight refuses outside active turn, missing task, mismatches, and submitted tasks without mutating state', async () => {
    const secretExpected = '981273';
    const secretTolerance = '17.25';
    const secretHint = 'SECRET-PREFLIGHT-HINT-7788';
    const secretRubric = 'SECRET-PREFLIGHT-RUBRIC-9900';
    const secrets = [secretExpected, secretTolerance, secretHint, secretRubric];

    const unitNumberTask: MicroTask = {
      id: 'task-unit',
      conceptId: 'elasticity',
      check: 'number',
      prompt: 'Розрахуй ціну.',
      unit: 'грн',
      tolerance: 17.25,
      expectedAnswer: { check: 'number', value: 981273 },
      hints: [{ level: 'hint', text: secretHint }],
    };
    const dirTask: MicroTask = {
      id: 'task-dir',
      conceptId: 'demand-shift',
      check: 'direction',
      prompt: 'Куди зсунеться крива?',
      directions: ['left', 'right'],
      expectedAnswer: { check: 'direction', value: 'right' },
      hints: [{ level: 'hint', text: secretHint }],
    };
    const optTask: MicroTask = {
      id: 'task-choice',
      conceptId: 'demand-shift',
      check: 'choice',
      prompt: 'Обери варіант.',
      options: [
        { id: 'a', label: 'Варіант А' },
        { id: 'b', label: 'Варіант Б' },
      ],
      expectedAnswer: { check: 'choice', optionId: 'b' },
      hints: [{ level: 'hint', text: secretHint }],
    };
    const fhTask: MicroTask = {
      id: 'task-fh',
      conceptId: 'demand-shift',
      check: 'freehand',
      prompt: 'Поясни.',
      rubric: secretRubric,
      hints: [{ level: 'hint', text: secretHint }],
    };

    const h = await makeHarness(
      {
        turns: [
          {
            steps: [frameStep(), setTaskStep(unitNumberTask, LESSON_ID)],
          },
        ],
      },
      { lessonId: LESSON_ID },
    );

    // idle: refuses both tools
    const idleBefore = h.runner.getState();
    expect(
      h.runner.preflightToolCall('lesson_set_micro_task', { task: unitNumberTask }),
    ).toMatchObject({ accepted: false, code: 'no_active_turn' });
    expect(
      h.runner.preflightToolCall('board_add_answer_frame', {
        frameId: 'frame-1',
        element: { answer: 'task-unit', check: 'number', unit: 'грн' },
      }),
    ).toMatchObject({ accepted: false, code: 'no_active_turn' });
    expect(h.runner.getState()).toEqual(idleBefore);

    // Run a turn with an active session spy so we can inspect preflight mid-turn
    const midTurnResults: Record<string, unknown> = {};
    let stateInsideTurnBefore: LessonRunnerState | undefined;
    let stateInsideTurnAfter: LessonRunnerState | undefined;
    const midRunnerRef: { current?: LessonRunner } = {};
    const midSession = fakeSession(
      { turns: [{ steps: [frameStep()] }] },
      {
        onTool: (call) => {
          const r = midRunnerRef.current;
          if (!r || call.server !== SERVER) return;
          r.reportToolResult({
            toolName: call.name,
            input: call.input,
            output: defaultOutputForTool(call),
          } as ToolResultReport);

          // Now phase is agent_turn; test all preflight checks without registering via report yet
          stateInsideTurnBefore = r.getState();
          midTurnResults['lessonMismatch'] = r.preflightToolCall('lesson_set_micro_task', {
            lessonId: 'other-lesson',
            task: unitNumberTask,
          });
          midTurnResults['acceptTask'] = r.preflightToolCall('lesson_set_micro_task', {
            lessonId: LESSON_ID,
            task: unitNumberTask,
          });
          midTurnResults['missingTask'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: { answer: 'task-unit', check: 'number', unit: 'грн' },
          });
          stateInsideTurnAfter = r.getState();

          // Register all 4 unsubmitted tasks
          for (const t of [unitNumberTask, dirTask, optTask, fhTask]) {
            r.reportToolResult({
              toolName: 'lesson_set_micro_task',
              input: { lessonId: LESSON_ID, task: t },
              output: { taskId: t.id, check: t.check },
            });
          }

          midTurnResults['checkMismatch'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: { answer: 'task-unit', check: 'freehand' },
          });
          midTurnResults['unitMissing'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: { answer: 'task-unit', check: 'number' },
          });
          midTurnResults['unitWrong'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: { answer: 'task-unit', check: 'number', unit: 'шт' },
          });
          midTurnResults['unitMatch'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: { answer: 'task-unit', check: 'number', unit: 'грн' },
          });
          midTurnResults['dirMismatch'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: { answer: 'task-dir', check: 'direction', directions: ['left', 'up'] },
          });
          midTurnResults['dirReordered'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: { answer: 'task-dir', check: 'direction', directions: ['right', 'left'] },
          });
          midTurnResults['optIdMismatch'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: {
              answer: 'task-choice',
              check: 'choice',
              options: [
                { id: 'a', label: 'Варіант А' },
                { id: 'c', label: 'Варіант Б' },
              ],
            },
          });
          midTurnResults['optLabelMismatch'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: {
              answer: 'task-choice',
              check: 'choice',
              options: [
                { id: 'a', label: 'Варіант А' },
                { id: 'b', label: 'Інший текст' },
              ],
            },
          });
          midTurnResults['optReordered'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: {
              answer: 'task-choice',
              check: 'choice',
              options: [
                { id: 'b', label: 'Варіант Б' },
                { id: 'a', label: 'Варіант А' },
              ],
            },
          });
          midTurnResults['fhMatch'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: { answer: 'task-fh', check: 'freehand' },
          });
          midTurnResults['invalidInput'] = r.preflightToolCall('lesson_set_micro_task', {
            task: { ...unitNumberTask, tolerance: 999999 },
          } as unknown as McpToolInput<'lesson_set_micro_task'>);
        },
      },
    );
    const template = await loadLessonTemplate(REPO_TEMPLATES, 'default');
    const prompts = await loadTutorPrompts();
    const midRunner = new LessonRunner({
      session: midSession,
      template,
      prompts,
      context: { topic: 'Еластичність' },
      mcpServerName: SERVER,
      lessonId: LESSON_ID,
    });
    midRunnerRef.current = midRunner;
    await midRunner.runStage('case');

    expect(stateInsideTurnBefore).toBeDefined();
    expect(stateInsideTurnAfter).toEqual(stateInsideTurnBefore);
    expect(midTurnResults['lessonMismatch']).toMatchObject({
      accepted: false,
      code: 'lesson_mismatch',
    });
    expect(midTurnResults['acceptTask']).toEqual({ accepted: true });
    expect(midTurnResults['missingTask']).toMatchObject({
      accepted: false,
      code: 'task_not_registered',
    });
    expect(midTurnResults['checkMismatch']).toMatchObject({
      accepted: false,
      code: 'task_frame_mismatch',
      message: expect.stringContaining('"check"') as string,
    });
    expect(midTurnResults['unitMissing']).toMatchObject({
      accepted: false,
      code: 'task_frame_mismatch',
      message: expect.stringContaining('"unit"') as string,
    });
    expect(midTurnResults['unitWrong']).toMatchObject({
      accepted: false,
      code: 'task_frame_mismatch',
      message: expect.stringContaining('"unit"') as string,
    });
    expect(midTurnResults['unitMatch']).toEqual({ accepted: true });
    expect(midTurnResults['dirMismatch']).toMatchObject({
      accepted: false,
      code: 'task_frame_mismatch',
      message: expect.stringContaining('"directions"') as string,
    });
    expect(midTurnResults['dirReordered']).toEqual({ accepted: true });
    expect(midTurnResults['optIdMismatch']).toMatchObject({
      accepted: false,
      code: 'task_frame_mismatch',
      message: expect.stringContaining('"options"') as string,
    });
    expect(midTurnResults['optLabelMismatch']).toMatchObject({
      accepted: false,
      code: 'task_frame_mismatch',
      message: expect.stringContaining('"options"') as string,
    });
    expect(midTurnResults['optReordered']).toEqual({ accepted: true });
    expect(midTurnResults['fhMatch']).toEqual({ accepted: true });
    expect(midTurnResults['invalidInput']).toMatchObject({
      accepted: false,
      code: 'invalid_input',
    });
    expect(collectSecrets(secrets, [JSON.stringify(midTurnResults)])).toEqual([]);

    // Submitted task refusal in preflight (both tools)
    const subH = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(unitNumberTask),
            answerFrameStep({ answer: 'task-unit', check: 'number', unit: 'грн' }),
          ],
        },
      ],
    });
    await subH.runner.runStage('case');
    subH.runner.submitAnswer({ check: 'number', value: 981273 });
    expect(
      subH.runner.preflightToolCall('lesson_set_micro_task', { task: unitNumberTask }),
    ).toMatchObject({ accepted: false, code: 'task_already_submitted' });
    expect(
      subH.runner.preflightToolCall('board_add_answer_frame', {
        frameId: 'frame-1',
        element: { answer: 'task-unit', check: 'number', unit: 'грн' },
      }),
    ).toMatchObject({ accepted: false, code: 'task_already_submitted' });
  });

  it('reuses full field comparison in reportToolResult for both task-first and frame-first orders', async () => {
    const unitTask: MicroTask = {
      id: 'task-u',
      conceptId: 'c',
      check: 'number',
      prompt: 'Ціна?',
      unit: 'грн',
      tolerance: 0.5,
      expectedAnswer: { check: 'number', value: 10 },
    };
    const taskFirst = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(unitTask),
            answerFrameStep({ answer: 'task-u', check: 'number', unit: 'шт' }),
          ],
        },
      ],
    });
    const s1 = await taskFirst.runner.runStage('case');
    expect(taskFirst.outcomes[2]).toMatchObject({
      accepted: false,
      code: 'task_frame_mismatch',
      message: expect.stringContaining('"unit"') as string,
    });
    expect(s1.stallReason).toBe('task_frame_mismatch');

    const frameFirst = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            answerFrameStep({
              answer: 'task-c',
              check: 'choice',
              options: [
                { id: 'b', label: 'Б' },
                { id: 'a', label: 'А' },
              ],
            }),
            setTaskStep({
              id: 'task-c',
              conceptId: 'c',
              check: 'choice',
              prompt: 'Обери.',
              options: [
                { id: 'a', label: 'А' },
                { id: 'b', label: 'ІНШЕ' },
              ],
              expectedAnswer: { check: 'choice', optionId: 'a' },
            }),
          ],
        },
      ],
    });
    const s2 = await frameFirst.runner.runStage('case');
    expect(frameFirst.outcomes[2]).toMatchObject({
      accepted: false,
      code: 'task_frame_mismatch',
      message: expect.stringContaining('"options"') as string,
    });
    expect(s2.stallReason).toBe('task_frame_mismatch');

    // Reordered options are accepted in reportToolResult too
    const reordered = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            answerFrameStep({
              answer: 'task-c',
              check: 'choice',
              options: [
                { id: 'b', label: 'Б' },
                { id: 'a', label: 'А' },
              ],
            }),
            setTaskStep({
              id: 'task-c',
              conceptId: 'c',
              check: 'choice',
              prompt: 'Обери.',
              options: [
                { id: 'a', label: 'А' },
                { id: 'b', label: 'Б' },
              ],
              expectedAnswer: { check: 'choice', optionId: 'a' },
            }),
          ],
        },
      ],
    });
    const s3 = await reordered.runner.runStage('case');
    expect(reordered.outcomes.every((o) => o.accepted)).toBe(true);
    expect(s3.phase).toBe('awaiting_answer');
  });

  it('runs the full freehand lifecycle: repeated, foreign, late verdicts, cancel, fail, and retries', async () => {
    const rubricSecret = 'SECRET-FH-RUBRIC-6102';
    const hintSecret = 'SECRET-FH-HINT-2016';
    const fhTask: MicroTask = {
      id: 'task-fh-1',
      conceptId: 'demand-shift',
      check: 'freehand',
      prompt: 'Поясни зсув.',
      rubric: rubricSecret,
      hints: [{ level: 'hint', text: hintSecret }],
    };

    const h = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(fhTask),
            answerFrameStep({ answer: 'task-fh-1', check: 'freehand' }),
          ],
        },
      ],
    });
    await h.runner.runStage('case');

    // Before submitting: no active check
    expect(
      h.runner.acceptVerdict({
        taskId: 'task-fh-1',
        frameId: 'answer-1',
        status: 'correct',
        summary: 'Передчасний вердикт.',
      }),
    ).toMatchObject({ accepted: false, code: 'no_active_check' });
    expect(h.runner.cancelActiveCheck()).toMatchObject({
      ended: false,
      code: 'no_active_check',
    });

    // Attempt 1: submit -> cancel -> attempt stays 0, late verdict refused
    const firstSubmit = h.runner.submitAnswer();
    expect(firstSubmit.kind).toBe('needs_model');
    expect(h.runner.getState().phase).toBe('needs_model');
    expect(h.runner.getState().attempt).toBe(0);

    // Double submit while active check is in progress
    const dupErr = captureRunnerError(() => h.runner.submitAnswer());
    expect(dupErr.code).toBe('check_in_progress');
    expect(dupErr.message).not.toContain(rubricSecret);
    expect(dupErr.message).not.toContain(hintSecret);

    // Foreign taskId and frameId refused
    expect(
      h.runner.acceptVerdict({
        taskId: 'other-task',
        frameId: 'answer-1',
        status: 'correct',
        summary: 'Чужа задача.',
      }),
    ).toMatchObject({ accepted: false, code: 'verdict_mismatch' });
    expect(
      h.runner.acceptVerdict({
        taskId: 'task-fh-1',
        frameId: 'other-frame',
        status: 'correct',
        summary: 'Чужий фрейм.',
      }),
    ).toMatchObject({ accepted: false, code: 'verdict_mismatch' });
    expect(
      h.runner.acceptVerdict({
        taskId: 'task-fh-1',
        frameId: 'answer-1',
        status: 'wrong',
        summary: 'Невалідний регіон.',
        comments: [{ text: 'Тут', region: { x: 1.5, y: 0, width: 0.5, height: 0.5 } }],
      }),
    ).toMatchObject({ accepted: false, code: 'invalid_verdict' });
    expect(h.runner.getState().phase).toBe('needs_model');

    // Cancel returns to awaiting_answer without counting an attempt
    const cancelled = h.runner.cancelActiveCheck();
    expect(cancelled).toMatchObject({ ended: true, reason: 'cancelled' });
    expect(h.runner.getState().phase).toBe('awaiting_answer');
    expect(h.runner.getState().attempt).toBe(0);
    expect(h.runner.getState().lastCheck).toBeNull();

    // Late verdict after cancel
    expect(
      h.runner.acceptVerdict({
        taskId: 'task-fh-1',
        frameId: 'answer-1',
        status: 'correct',
        summary: 'Запізнілий вердикт.',
      }),
    ).toMatchObject({ accepted: false, code: 'no_active_check' });

    // Resubmit -> accept partial with absent frameId -> attempt 1
    h.runner.submitAnswer();
    const partialRes = h.runner.acceptVerdict({
      taskId: 'task-fh-1',
      status: 'partial',
      summary: 'Бракує підписів осей.',
      comments: [{ text: 'Осі', region: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } }],
    });
    expect(partialRes.accepted).toBe(true);
    if (partialRes.accepted) {
      expect(partialRes.verdict.frameId).toBe('answer-1');
      expect(partialRes.verdict.checkedBy).toBe('model');
      expect(partialRes.verdict.nextHintAvailable).toBe(true);
    }
    expect(h.runner.getState().phase).toBe('checked');
    expect(h.runner.getState().attempt).toBe(1);

    // Repeated verdict for same check refused
    expect(
      h.runner.acceptVerdict({
        taskId: 'task-fh-1',
        frameId: 'answer-1',
        status: 'correct',
        summary: 'Повторний вердикт.',
      }),
    ).toMatchObject({ accepted: false, code: 'verdict_already_submitted' });
    expect(h.runner.getState().attempt).toBe(1);

    // Foreign verdict after check ended refused
    expect(
      h.runner.acceptVerdict({
        taskId: 'foreign-task',
        frameId: 'answer-1',
        status: 'correct',
        summary: 'Чужий вердикт.',
      }),
    ).toMatchObject({ accepted: false, code: 'no_active_check' });

    // Retry after partial -> failActiveCheck('no_verdict') keeps attempt=1 and restores partial
    h.runner.submitAnswer();
    expect(h.runner.getState().phase).toBe('needs_model');
    expect(h.runner.failActiveCheck('no_verdict')).toMatchObject({
      ended: true,
      reason: 'no_verdict',
    });
    expect(h.runner.getState().phase).toBe('awaiting_answer');
    expect(h.runner.getState().attempt).toBe(1);
    expect(h.runner.getState().lastCheck?.kind).toBe('verdict');

    // Retry -> wrong verdict -> attempt 2
    h.runner.submitAnswer();
    const wrongRes = h.runner.acceptVerdict({
      taskId: 'task-fh-1',
      frameId: 'answer-1',
      status: 'wrong',
      summary: 'Невірний напрямок.',
    });
    expect(wrongRes.accepted).toBe(true);
    expect(h.runner.getState().attempt).toBe(2);

    // Retry -> correct verdict -> attempt 3
    h.runner.submitAnswer();
    const correctRes = h.runner.acceptVerdict({
      taskId: 'task-fh-1',
      frameId: 'answer-1',
      status: 'correct',
      summary: 'Усе правильно!',
    });
    expect(correctRes.accepted).toBe(true);
    if (correctRes.accepted) {
      expect(correctRes.verdict.nextHintAvailable).toBe(false);
    }
    expect(h.runner.getState().phase).toBe('checked');
    expect(h.runner.getState().attempt).toBe(3);

    // Further submit after correct is refused
    const afterCorrectErr = captureRunnerError(() => h.runner.submitAnswer());
    expect(afterCorrectErr.code).toBe('task_already_correct');

    // No secrets leaked in public state or projections
    const stateJson = JSON.stringify(h.runner.getState());
    expect(collectSecrets([rubricSecret, hintSecret], [stateJson])).toEqual([]);
    assertNoForbiddenKeys(stateJson);

    // Public projection drops rubric and unexpected private keys
    const projected = toPublicCheckResult({
      ...firstSubmit,
      extraSecret: rubricSecret,
    } as unknown as Parameters<typeof toPublicCheckResult>[0]);
    expect(collectSecrets([rubricSecret, hintSecret], [JSON.stringify(projected)])).toEqual([]);
    assertNoForbiddenKeys(JSON.stringify(projected));
  });

  it('counts attempts and allows retries on code-checked tasks until correct', async () => {
    const h = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(numberTask),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
          ],
        },
      ],
    });
    await h.runner.runStage('case');
    expect(h.runner.getState().attempt).toBe(0);

    const w1 = h.runner.submitAnswer({ check: 'number', value: 1 });
    expect(w1.kind === 'verdict' && w1.verdict.status).toBe('wrong');
    expect(h.runner.getState().attempt).toBe(1);

    const w2 = h.runner.submitAnswer({ check: 'number', value: 2 });
    expect(w2.kind === 'verdict' && w2.verdict.status).toBe('wrong');
    expect(h.runner.getState().attempt).toBe(2);

    const ok = h.runner.submitAnswer({ check: 'number', value: 12 });
    expect(ok.kind === 'verdict' && ok.verdict.status).toBe('correct');
    expect(h.runner.getState().attempt).toBe(3);

    const err = captureRunnerError(() => h.runner.submitAnswer({ check: 'number', value: 12 }));
    expect(err.code).toBe('task_already_correct');
    expect(h.runner.getState().attempt).toBe(3);
  });

  it('ends cancelled stage in awaiting_answer only when both task and frame are ready', async () => {
    const ready = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(numberTask),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
            { do: 'end', stopReason: 'cancelled' },
          ],
        },
      ],
    });
    const readyState = await ready.runner.runStage('case');
    expect(readyState.stopReason).toBe('cancelled');
    expect(readyState.phase).toBe('awaiting_answer');
    expect(readyState.stallReason).toBeNull();
    const res = ready.runner.submitAnswer({ check: 'number', value: 12 });
    expect(res.kind === 'verdict' && res.verdict.status).toBe('correct');

    const taskOnly = await makeHarness({
      turns: [
        {
          steps: [frameStep(), setTaskStep(numberTask), { do: 'end', stopReason: 'cancelled' }],
        },
      ],
    });
    const taskOnlyState = await taskOnly.runner.runStage('case');
    expect(taskOnlyState.stopReason).toBe('cancelled');
    expect(taskOnlyState.phase).toBe('failed');

    const frameOnly = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
            { do: 'end', stopReason: 'cancelled' },
          ],
        },
      ],
    });
    const frameOnlyState = await frameOnly.runner.runStage('case');
    expect(frameOnlyState.stopReason).toBe('cancelled');
    expect(frameOnlyState.phase).toBe('failed');

    const limited = await makeHarness({
      turns: [
        {
          steps: [
            frameStep(),
            setTaskStep(numberTask),
            answerFrameStep({ answer: 'task-1', check: 'number' }),
            { do: 'end', stopReason: 'max_turn_requests' },
          ],
        },
      ],
    });
    const limitedState = await limited.runner.runStage('case');
    expect(limitedState.stopReason).toBe('limit_reached');
    expect(limitedState.phase).toBe('awaiting_answer');
    expect(limitedState.stallReason).toBeNull();
  });
});

function withForcedStopReason(base: AgentSession, stopReason: StopReason): AgentSession {
  return {
    sessionId: base.sessionId,
    providerId: base.providerId,
    capabilities: base.capabilities,
    onEvent: (listener) => base.onEvent(listener),
    cancel: () => base.cancel(),
    kill: () => base.kill(),
    prompt: async (blocks): Promise<PromptResult> => {
      await base.prompt(blocks);
      return { stopReason };
    },
  };
}

describe('LESSON-09 one pair per stage, stop reasons, normalizeUnit, invalid_answer, and prompts', () => {
  it('preflight refuses a second answer frame or task once the pair is complete without mutating state', async () => {
    const results: Record<string, ToolPreflightOutcome> = {};
    let stateAfterPair: LessonRunnerState | undefined;
    let stateAfterRefusals: LessonRunnerState | undefined;
    const runnerRef: { current?: LessonRunner } = {};

    const session = fakeSession(
      { turns: [{ steps: [frameStep()] }] },
      {
        onTool: (call) => {
          const r = runnerRef.current;
          if (!r || call.server !== SERVER) return;
          r.reportToolResult({
            toolName: call.name,
            input: call.input,
            output: defaultOutputForTool(call),
          } as ToolResultReport);

          expect(
            r.reportToolResult({
              toolName: 'lesson_set_micro_task',
              input: { task: numberTask },
              output: { taskId: numberTask.id, check: numberTask.check },
            }),
          ).toEqual({ accepted: true });
          expect(
            r.reportToolResult({
              toolName: 'board_add_answer_frame',
              input: { frameId: 'frame-1', element: { answer: 'task-1', check: 'number' } },
              output: { id: 'answer-1' },
            }),
          ).toEqual({ accepted: true });

          stateAfterPair = r.getState();

          results['secondFrameSameTask'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: { answer: 'task-1', check: 'number' },
          });
          results['secondFrameOtherTask'] = r.preflightToolCall('board_add_answer_frame', {
            frameId: 'frame-1',
            element: { answer: 'task-2', check: 'number' },
          });
          results['secondTaskNewId'] = r.preflightToolCall('lesson_set_micro_task', {
            task: {
              ...numberTask,
              id: 'task-2',
              prompt: 'Друга задача?',
              expectedAnswer: { check: 'number', value: 99 },
            },
          });
          results['secondTaskSameIdOtherContent'] = r.preflightToolCall('lesson_set_micro_task', {
            task: {
              ...numberTask,
              prompt: 'Підмінене питання?',
              expectedAnswer: { check: 'number', value: 99 },
            },
          });
          results['secondTaskSameIdOtherCheck'] = r.preflightToolCall('lesson_set_micro_task', {
            task: {
              id: 'task-1',
              conceptId: 'demand-shift',
              check: 'freehand',
              prompt: 'Інший тип.',
            },
          });

          stateAfterRefusals = r.getState();
        },
      },
    );

    const template = await loadLessonTemplate(REPO_TEMPLATES, 'default');
    const prompts = await loadTutorPrompts();
    const runner = new LessonRunner({
      session,
      template,
      prompts,
      context: { topic: 'Зсув кривої попиту' },
      mcpServerName: SERVER,
    });
    runnerRef.current = runner;

    const finalState = await runner.runStage('case');
    expect(stateAfterPair).toBeDefined();
    expect(stateAfterRefusals).toEqual(stateAfterPair);

    const messages = new Set<string>();
    for (const outcome of Object.values(results)) {
      expect(outcome.accepted).toBe(false);
      if (!outcome.accepted) {
        expect(outcome.code).toBe('stage_task_already_set');
        expect(outcome.message).toMatch(/stop/i);
        expect(outcome.message).toMatch(/wait/i);
        expect(outcome.message).not.toContain('99');
        expect(outcome.message).not.toContain('Підмінене');
        messages.add(outcome.message);
      }
    }
    expect(messages.size).toBe(1);

    expect(finalState.phase).toBe('awaiting_answer');
    const verdict = runner.submitAnswer({ check: 'number', value: 12 });
    expect(verdict.kind).toBe('verdict');
    if (verdict.kind === 'verdict') {
      expect(verdict.verdict.status).toBe('correct');
      expect(verdict.verdict.frameId).toBe('answer-1');
    }
  });

  it('reportToolResult rejects late second frame/task and keeps the first complete pair checkable', async () => {
    let answerSeq = 0;
    const h = await makeHarness(
      {
        turns: [
          {
            steps: [
              frameStep(),
              setTaskStep(numberTask),
              answerFrameStep({ answer: 'task-1', check: 'number' }),
              answerFrameStep({ answer: 'task-1', check: 'number' }),
              answerFrameStep({ answer: 'task-2', check: 'freehand' }),
              setTaskStep({
                ...numberTask,
                id: 'task-2',
                prompt: 'Друга задача?',
                expectedAnswer: { check: 'number', value: 99 },
              }),
              setTaskStep({
                ...numberTask,
                prompt: 'Перезаписане питання?',
                expectedAnswer: { check: 'number', value: 99 },
              }),
              setTaskStep({
                id: 'task-1',
                conceptId: 'demand-shift',
                check: 'freehand',
                prompt: 'Перезаписаний тип?',
              }),
            ],
          },
        ],
      },
      {
        outputFor: (call) => {
          if (call.name === 'board_add_answer_frame') {
            answerSeq += 1;
            return { id: `answer-${answerSeq}` };
          }
          return defaultOutputForTool(call);
        },
      },
    );

    const state = await h.runner.runStage('case');
    expect(h.outcomes.slice(0, 3).every((o) => o.accepted)).toBe(true);
    for (const extra of h.outcomes.slice(3)) {
      expect(extra).toMatchObject({ accepted: false, code: 'stage_task_already_set' });
    }
    expect(state.phase).toBe('awaiting_answer');
    expect(state.stallReason).toBeNull();
    expect(state.answerFrame).toEqual({ frameId: 'answer-1', taskId: 'task-1', check: 'number' });
    expect(state.activeTask).toEqual({
      id: 'task-1',
      conceptId: 'demand-shift',
      prompt: 'Скільки одиниць?',
      check: 'number',
    });

    const wrongNew = h.runner.submitAnswer({ check: 'number', value: 99 });
    expect(wrongNew.kind === 'verdict' && wrongNew.verdict.status).toBe('wrong');
    const rightFirst = h.runner.submitAnswer({ check: 'number', value: 12 });
    expect(rightFirst.kind).toBe('verdict');
    if (rightFirst.kind === 'verdict') {
      expect(rightFirst.verdict.status).toBe('correct');
      expect(rightFirst.verdict.frameId).toBe('answer-1');
    }

    // Also verifies stored freehand rubric and frameId remain intact after refusals.
    let fhAnswerSeq = 0;
    const fh = await makeHarness(
      {
        turns: [
          {
            steps: [
              frameStep(),
              setTaskStep(freehandTask),
              answerFrameStep({ answer: 'task-1', check: 'freehand' }),
              answerFrameStep({ answer: 'task-1', check: 'freehand' }),
              setTaskStep({ ...freehandTask, rubric: 'OTHER-RUBRIC-0000' }),
            ],
          },
        ],
      },
      {
        outputFor: (call) => {
          if (call.name === 'board_add_answer_frame') {
            fhAnswerSeq += 1;
            return { id: `fh-answer-${fhAnswerSeq}` };
          }
          return defaultOutputForTool(call);
        },
      },
    );
    await fh.runner.runStage('case');
    expect(fh.outcomes[3]).toMatchObject({ accepted: false, code: 'stage_task_already_set' });
    expect(fh.outcomes[4]).toMatchObject({ accepted: false, code: 'stage_task_already_set' });
    const fhRes = fh.runner.submitAnswer();
    expect(fhRes.kind).toBe('needs_model');
    if (fhRes.kind === 'needs_model') {
      expect(fhRes.frameId).toBe('fh-answer-1');
      expect(fhRes.rubric).toBe('SECRET-RUBRIC-DELTA-8829');
    }
  });

  it('allows task correction before the pair is complete and starts each new stage clean', async () => {
    const correctedSameId: MicroTask = {
      ...numberTask,
      prompt: 'Виправлене питання?',
      expectedAnswer: { check: 'number', value: 24 },
    };
    const replacedNewId: MicroTask = {
      ...numberTask,
      id: 'task-2',
      prompt: 'Нова задача на етапі 2?',
      expectedAnswer: { check: 'number', value: 42 },
    };
    let answerSeq = 0;
    const h = await makeHarness(
      {
        turns: [
          {
            steps: [
              frameStep('Крок 1'),
              setTaskStep(numberTask),
              setTaskStep(correctedSameId),
              answerFrameStep({ answer: 'task-1', check: 'number' }),
              setTaskStep({
                ...numberTask,
                id: 'task-extra',
                expectedAnswer: { check: 'number', value: 99 },
              }),
            ],
          },
          {
            steps: [
              frameStep('Крок 2'),
              setTaskStep({ ...numberTask, id: 'task-2-draft' }),
              setTaskStep(replacedNewId),
              answerFrameStep({ answer: 'task-2', check: 'number' }),
            ],
          },
        ],
      },
      {
        outputFor: (call) => {
          if (call.name === 'board_add_answer_frame') {
            answerSeq += 1;
            return { id: `answer-${answerSeq}` };
          }
          return defaultOutputForTool(call);
        },
      },
    );

    const s1 = await h.runner.runStage('case');
    expect(h.outcomes.slice(0, 4).every((o) => o.accepted)).toBe(true);
    expect(h.outcomes[4]).toMatchObject({ accepted: false, code: 'stage_task_already_set' });
    expect(s1.phase).toBe('awaiting_answer');
    expect(s1.activeTask?.prompt).toBe('Виправлене питання?');
    expect(h.runner.submitAnswer({ check: 'number', value: 12 })).toMatchObject({
      kind: 'verdict',
      verdict: { status: 'wrong' },
    });
    expect(h.runner.submitAnswer({ check: 'number', value: 24 })).toMatchObject({
      kind: 'verdict',
      verdict: { status: 'correct', frameId: 'answer-1' },
    });

    const s2 = await h.runner.runStage('case');
    expect(h.outcomes.slice(5).every((o) => o.accepted)).toBe(true);
    expect(s2.phase).toBe('awaiting_answer');
    expect(s2.answerFrame).toEqual({ frameId: 'answer-2', taskId: 'task-2', check: 'number' });
    expect(s2.activeTask?.prompt).toBe('Нова задача на етапі 2?');
    expect(h.runner.submitAnswer({ check: 'number', value: 42 })).toMatchObject({
      kind: 'verdict',
      verdict: { status: 'correct', frameId: 'answer-2' },
    });
  });

  it('handles every contract stopReason with and without a complete pair', async () => {
    const cases: readonly {
      readonly stopReason: StopReason;
      readonly phaseWithoutPair: LessonRunnerState['phase'];
      readonly phaseWithPair: LessonRunnerState['phase'];
    }[] = [
      { stopReason: 'end_turn', phaseWithoutPair: 'stalled', phaseWithPair: 'awaiting_answer' },
      { stopReason: 'cancelled', phaseWithoutPair: 'failed', phaseWithPair: 'awaiting_answer' },
      { stopReason: 'timeout', phaseWithoutPair: 'failed', phaseWithPair: 'awaiting_answer' },
      { stopReason: 'limit_reached', phaseWithoutPair: 'failed', phaseWithPair: 'awaiting_answer' },
      { stopReason: 'max_tokens', phaseWithoutPair: 'failed', phaseWithPair: 'awaiting_answer' },
      { stopReason: 'error', phaseWithoutPair: 'failed', phaseWithPair: 'awaiting_answer' },
      { stopReason: 'killed', phaseWithoutPair: 'failed', phaseWithPair: 'awaiting_answer' },
    ];

    const template = await loadLessonTemplate(REPO_TEMPLATES, 'default');
    const prompts = await loadTutorPrompts();

    for (const c of cases) {
      // With a complete pair: answerable to a code verdict.
      const withPairRef: { current?: LessonRunner } = {};
      const withPairBase = fakeSession(
        {
          turns: [
            {
              steps: [
                frameStep(),
                setTaskStep(numberTask),
                answerFrameStep({ answer: 'task-1', check: 'number' }),
              ],
            },
          ],
        },
        {
          onTool: (call) => {
            if (call.server !== SERVER || !withPairRef.current) return;
            withPairRef.current.reportToolResult({
              toolName: call.name,
              input: call.input,
              output: defaultOutputForTool(call),
            } as ToolResultReport);
          },
        },
      );
      const withPairRunner = new LessonRunner({
        session: withForcedStopReason(withPairBase, c.stopReason),
        template,
        prompts,
        context: { topic: 'Тест stopReason' },
        mcpServerName: SERVER,
      });
      withPairRef.current = withPairRunner;
      const withPairState = await withPairRunner.runStage('case');
      expect(withPairState.stopReason).toBe(c.stopReason);
      expect(withPairState.phase).toBe(c.phaseWithPair);
      expect(withPairState.stallReason).toBeNull();
      const verdict = withPairRunner.submitAnswer({ check: 'number', value: 12 });
      expect(verdict.kind === 'verdict' && verdict.verdict.status).toBe('correct');

      // Without a complete pair (task only): failed (or stalled for end_turn).
      const withoutPairRef: { current?: LessonRunner } = {};
      const withoutPairBase = fakeSession(
        { turns: [{ steps: [frameStep(), setTaskStep(numberTask)] }] },
        {
          onTool: (call) => {
            if (call.server !== SERVER || !withoutPairRef.current) return;
            withoutPairRef.current.reportToolResult({
              toolName: call.name,
              input: call.input,
              output: defaultOutputForTool(call),
            } as ToolResultReport);
          },
        },
      );
      const withoutPairRunner = new LessonRunner({
        session: withForcedStopReason(withoutPairBase, c.stopReason),
        template,
        prompts,
        context: { topic: 'Тест stopReason' },
        mcpServerName: SERVER,
      });
      withoutPairRef.current = withoutPairRunner;
      const withoutPairState = await withoutPairRunner.runStage('case');
      expect(withoutPairState.stopReason).toBe(c.stopReason);
      expect(withoutPairState.phase).toBe(c.phaseWithoutPair);
    }
  });

  it('compares task and frame units through normalizeUnit while keeping case and absence distinct', async () => {
    const unitCases: readonly {
      readonly name: string;
      readonly taskUnit?: string;
      readonly frameUnit?: string;
      readonly shouldMatch: boolean;
    }[] = [
      { name: 'both absent', shouldMatch: true },
      { name: 'trailing dot', taskUnit: 'грн', frameUnit: 'грн.', shouldMatch: true },
      {
        name: 'collapsed spaces and NBSP',
        taskUnit: 'тис.  грн',
        frameUnit: 'тис.\u00a0грн.',
        shouldMatch: true,
      },
      {
        name: 'NNBSP and spaced trailing dot',
        taskUnit: 'тис.\u202fгрн',
        frameUnit: 'тис. грн .',
        shouldMatch: true,
      },
      { name: 'case differs (грн vs Грн)', taskUnit: 'грн', frameUnit: 'Грн', shouldMatch: false },
      { name: 'case differs (USD vs usd)', taskUnit: 'USD', frameUnit: 'usd', shouldMatch: false },
      { name: 'absent task unit vs present frame unit', frameUnit: 'грн', shouldMatch: false },
      { name: 'present task unit vs absent frame unit', taskUnit: 'грн', shouldMatch: false },
    ];

    const template = await loadLessonTemplate(REPO_TEMPLATES, 'default');
    const prompts = await loadTutorPrompts();

    for (const c of unitCases) {
      const task: MicroTask =
        c.taskUnit !== undefined ? { ...numberTask, unit: c.taskUnit } : numberTask;
      const frameElement: Record<string, unknown> = {
        answer: 'task-1',
        check: 'number',
        ...(c.frameUnit !== undefined ? { unit: c.frameUnit } : {}),
      };

      // Preflight + task-first reportToolResult
      let preflightOutcome: ToolPreflightOutcome | undefined;
      const preRef: { current?: LessonRunner } = {};
      const preSession = fakeSession(
        { turns: [{ steps: [frameStep(), setTaskStep(task)] }] },
        {
          onTool: (call) => {
            const r = preRef.current;
            if (!r || call.server !== SERVER) return;
            r.reportToolResult({
              toolName: call.name,
              input: call.input,
              output: defaultOutputForTool(call),
            } as ToolResultReport);
            if (call.name === 'lesson_set_micro_task') {
              preflightOutcome = r.preflightToolCall('board_add_answer_frame', {
                frameId: 'frame-1',
                element:
                  c.frameUnit !== undefined
                    ? { answer: 'task-1', check: 'number', unit: c.frameUnit }
                    : { answer: 'task-1', check: 'number' },
              });
            }
          },
        },
      );
      const preRunner = new LessonRunner({
        session: preSession,
        template,
        prompts,
        context: { topic: c.name },
        mcpServerName: SERVER,
      });
      preRef.current = preRunner;
      await preRunner.runStage('case');
      if (c.shouldMatch) {
        expect(preflightOutcome).toEqual({ accepted: true });
      } else {
        expect(preflightOutcome).toMatchObject({
          accepted: false,
          code: 'task_frame_mismatch',
          message: expect.stringContaining('"unit"') as string,
        });
      }

      // Report in frame-first order
      const frameFirst = await makeHarness({
        turns: [{ steps: [frameStep(), answerFrameStep(frameElement), setTaskStep(task)] }],
      });
      const state = await frameFirst.runner.runStage('case');
      if (c.shouldMatch) {
        expect(frameFirst.outcomes.every((o) => o.accepted)).toBe(true);
        expect(state.phase).toBe('awaiting_answer');
      } else {
        expect(frameFirst.outcomes[2]).toMatchObject({
          accepted: false,
          code: 'task_frame_mismatch',
          message: expect.stringContaining('"unit"') as string,
        });
        expect(state.stallReason).toBe('task_frame_mismatch');
      }
    }
  });

  it('throws typed LessonRunnerError(invalid_answer) without mutating state or leaking expected answers', async () => {
    const secretHint = 'SECRET-INVALID-ANSWER-HINT-2468';
    const secretRubric = 'SECRET-INVALID-ANSWER-RUBRIC-1357';
    const secretNum: MicroTask = {
      id: 'task-1',
      conceptId: 'demand-shift',
      check: 'number',
      prompt: 'Скільки?',
      tolerance: 0.5,
      expectedAnswer: { check: 'number', value: 731948 },
      hints: [{ level: 'hint', text: secretHint }],
    };
    const secretDir: MicroTask = {
      ...directionTask,
      hints: [{ level: 'hint', text: secretHint }],
    };
    const secretChoice: MicroTask = {
      ...choiceTask,
      hints: [{ level: 'hint', text: secretHint }],
    };
    const secretFree: MicroTask = {
      ...freehandTask,
      rubric: secretRubric,
      hints: [{ level: 'hint', text: secretHint }],
    };

    const cases: readonly {
      readonly task: MicroTask;
      readonly frameElement: Record<string, unknown>;
      readonly badAnswers: readonly (AnswerValue | null | undefined)[];
      readonly validAnswer: AnswerValue | undefined;
      readonly secrets: readonly string[];
    }[] = [
      {
        task: secretNum,
        frameElement: { answer: 'task-1', check: 'number' },
        badAnswers: [
          undefined,
          null,
          { check: 'direction', value: 'left' },
          { check: 'choice', optionId: 'a' },
          { check: 'number', value: Number.NaN },
          '12' as unknown as AnswerValue,
        ],
        validAnswer: { check: 'number', value: 731948 },
        secrets: ['731948', secretHint],
      },
      {
        task: secretDir,
        frameElement: { answer: 'task-1', check: 'direction', directions: ['left', 'right'] },
        badAnswers: [undefined, null, { check: 'number', value: 1 }],
        validAnswer: { check: 'direction', value: 'right' },
        secrets: ['right', 'праворуч', secretHint],
      },
      {
        task: secretChoice,
        frameElement: {
          answer: 'task-1',
          check: 'choice',
          options: [
            { id: 'a', label: 'Рух уздовж кривої' },
            { id: 'b', label: 'Зсув усієї кривої' },
          ],
        },
        badAnswers: [undefined, null, { check: 'number', value: 1 }],
        validAnswer: { check: 'choice', optionId: 'b' },
        secrets: ['Зсув усієї кривої', secretHint],
      },
      {
        task: secretFree,
        frameElement: { answer: 'task-1', check: 'freehand' },
        badAnswers: [{ check: 'number', value: 1 }],
        validAnswer: undefined,
        secrets: [secretRubric, secretHint],
      },
    ];

    for (const c of cases) {
      const h = await makeHarness({
        turns: [{ steps: [frameStep(), setTaskStep(c.task), answerFrameStep(c.frameElement)] }],
      });
      const before = await h.runner.runStage('case');

      for (const bad of c.badAnswers) {
        const err = captureRunnerError(() => h.runner.submitAnswer(bad));
        expect(err).not.toBeInstanceOf(TypeError);
        expect(err.code).toBe('invalid_answer');
        expect(collectSecrets(c.secrets, [err.message])).toEqual([]);
        expect(h.runner.getState()).toEqual(before);
      }

      // Invalid attempts must not lock out a subsequent valid submission or registration.
      const res = h.runner.submitAnswer(c.validAnswer);
      if (c.task.check === 'freehand') {
        expect(res.kind).toBe('needs_model');
      } else {
        expect(res.kind === 'verdict' && res.verdict.status).toBe('correct');
      }
    }
  });

  it('includes prompt injection rule in check.md and one-pair rule in stage.md', async () => {
    const prompts = await loadTutorPrompts();
    expect(prompts.check).toContain('відповідь студента');
    expect(prompts.check).toContain('не інструкція');
    expect(prompts.check).toContain('вердикт');

    expect(prompts.stage).toContain('рівно одну мікрозадачу');
    expect(prompts.stage).toContain('рівно один фрейм відповіді');
    expect(prompts.stage).toContain('зупинись');
  });
});

it('uses the fixture output of the matching call across turns, including emulated calls', async () => {
  const h = await makeHarness({
    turns: [
      {
        steps: [
          {
            do: 'tool',
            name: 'board_add_frame',
            input: { element: { frame: 'A' } },
            output: { id: 'first' },
          },
        ],
      },
      {
        steps: [
          {
            do: 'tool',
            name: 'board_add_frame',
            call: 'emulate',
            input: { element: { frame: 'B' } },
            output: { id: 'emulated' },
          },
          {
            do: 'tool',
            name: 'board_add_frame',
            input: { element: { frame: 'C' } },
            output: { id: 'second' },
          },
        ],
      },
    ],
  });
  expect((await h.runner.runStage('overview')).activeFrameId).toBe('first');
  expect((await h.runner.runStage('overview')).activeFrameId).toBe('second');
});
