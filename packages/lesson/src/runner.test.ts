import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_MODEL_RELATIVE_TOLERANCE, MAX_MODEL_ZERO_TOLERANCE } from '@tutor/contracts';
import type { MicroTask, ToolResultReport } from '@tutor/contracts';
import { fakeSession } from '@tutor/testkit';
import type { FakeAgentSession, FakeToolCall, ScenarioInput, StepInput } from '@tutor/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadTutorPrompts, renderPromptText } from './prompts.js';
import { LessonRunner } from './runner.js';
import type { LessonRunnerState, ToolReportOutcome } from './runner.js';
import { loadLessonTemplate } from './template-loader.js';

const REPO_TEMPLATES = fileURLToPath(new URL('../../../templates/lessons/', import.meta.url));
const SERVER = 'tutor';
const LESSON_ID = 'lesson-1';

// Testkit gap: `FakeToolCall` from `@tutor/testkit` provides `{ callId, server, name, input }`
// without `output` (even when `step.output` is set in the scenario). This helper stands in for
// the MCP host and builds contract `ToolResultReport` objects before forwarding them to the runner.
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
        output: options?.outputFor ? options.outputFor(call) : defaultOutputForTool(call),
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

  it('allows replacing a task before submission and updates the active frame', async () => {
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
    expect(h.outcomes.every((o) => o.accepted)).toBe(true);
    expect(state.phase).toBe('awaiting_answer');
    expect(state.activeTask?.prompt).toBe('Оновлене питання?');
    const oldAns = h.runner.submitAnswer({ check: 'number', value: 12 });
    expect(oldAns.kind === 'verdict' && oldAns.verdict.status).toBe('wrong');
  });

  it('enters mismatch state when replacing a framed task with another check type', async () => {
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
    expect(h.outcomes[3]).toMatchObject({ accepted: false, code: 'task_frame_mismatch' });
    expect(state.phase).toBe('stalled');
    expect(state.stallReason).toBe('task_frame_mismatch');
    expect(state.activeTask).toBeNull();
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
            answerFrameStep({ answer: 'task-secret-num', check: 'number' }),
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
    expect(second).toContain('lesson_set_micro_task');
    expect(second).toContain('Підсумок');
  });

  it('loads the same prompt text from CRLF files', async () => {
    await writeFile(path.join(tmp, 'tutor-system.md'), 'a\r\n\r\nb\r\n');
    await writeFile(path.join(tmp, 'stage.md'), 'c\r\nd');
    expect(await loadTutorPrompts(tmp)).toEqual({ system: 'a\n\nb\n', stage: 'c\nd' });
  });

  it('only whitelisted placeholders: unfilled text is an error', () => {
    expect(() => renderPromptText('a {{missing}}', {})).toThrow(/missing/);
  });
});
