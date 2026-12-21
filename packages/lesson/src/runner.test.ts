import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDER_SESSION_DEFAULTS } from '@tutor/contracts';
import type {
  AgentSession,
  AgentSessionEvent,
  MicroTask,
  PromptContentBlock,
  PromptResult,
  SessionEventListener,
} from '@tutor/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadTutorPrompts } from './prompts.js';
import { LessonRunner } from './runner.js';
import type { ToolResultReport } from './runner.js';
import { loadLessonTemplate } from './template-loader.js';

const REPO_TEMPLATES = fileURLToPath(new URL('../../../templates/lessons/', import.meta.url));
const SERVER = 'tutor';

interface ScriptStep {
  readonly event: AgentSessionEvent;
  /** What the app's MCP server would report to the runner for this tool call. */
  readonly report?: ToolResultReport;
}

// TODO(QA-01): replace with the shared fake ACP agent from packages/testkit.
class ScriptedSession implements AgentSession {
  readonly sessionId = 'fake-session';
  readonly providerId = 'claude-code' as const;
  readonly capabilities = PROVIDER_SESSION_DEFAULTS['claude-code'].capabilities;
  readonly prompts: PromptContentBlock[][] = [];
  readonly #listeners = new Set<SessionEventListener>();

  constructor(
    private readonly script: readonly ScriptStep[],
    private readonly sink: (r: ToolResultReport) => void,
    private readonly stopReason: PromptResult['stopReason'] = 'end_turn',
  ) {}

  prompt(blocks: readonly PromptContentBlock[]): Promise<PromptResult> {
    this.prompts.push([...blocks]);
    for (const step of this.script) {
      for (const l of this.#listeners) l(step.event);
      if (step.report) this.sink(step.report);
    }
    return Promise.resolve({ stopReason: this.stopReason });
  }
  cancel(): Promise<void> {
    return Promise.resolve();
  }
  kill(): Promise<void> {
    return Promise.resolve();
  }
  onEvent(listener: SessionEventListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

function toolStep(toolName: string, callId: string, input: unknown, output: unknown): ScriptStep {
  return {
    event: { type: 'tool_call', callId, identity: { serverName: SERVER, toolName } },
    report: { toolName, input, output },
  };
}

const numberTask: MicroTask = {
  id: 'task-1',
  conceptId: 'demand-shift',
  check: 'number',
  prompt: 'Скільки одиниць?',
  tolerance: 0.5,
  expectedAnswer: { check: 'number', value: 12 },
};

const tutorScript: ScriptStep[] = [
  toolStep('board_add_frame', 'c1', { element: { frame: 'Крок 1' } }, { id: 'frame-1' }),
  toolStep(
    'board_add_text',
    'c2',
    { frameId: 'frame-1', element: { text: 'Теорія' } },
    { id: 'text-1' },
  ),
  toolStep(
    'board_add_answer_frame',
    'c3',
    { frameId: 'frame-1', element: { answer: 'task-1', check: 'number' } },
    { id: 'answer-1' },
  ),
];

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'lesson-run-'));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function makeRunner(session: ScriptedSession, templatesDir: string, id: string) {
  const template = await loadLessonTemplate(templatesDir, id);
  const prompts = await loadTutorPrompts();
  return new LessonRunner({
    session,
    template,
    prompts,
    context: { topic: 'Зсув кривої попиту' },
    mcpServerName: SERVER,
  });
}

describe('LessonRunner with a scripted agent', () => {
  it('reaches the micro-task and then waits for the student answer', async () => {
    const h = {} as { runner: LessonRunner };
    const session = new ScriptedSession(tutorScript, (r) => h.runner.reportToolResult(r));
    const runner = (h.runner = await makeRunner(session, REPO_TEMPLATES, 'default'));
    runner.registerMicroTask(numberTask);

    const state = await runner.runStage('case');

    expect(state.phase).toBe('awaiting_answer');
    expect(state.stageId).toBe('case');
    expect(state.activeFrameId).toBe('frame-1');
    expect(state.answerFrame).toEqual({ frameId: 'answer-1', taskId: 'task-1', check: 'number' });
    expect(state.activeTask?.id).toBe('task-1');
    expect(state.toolsCalled).toEqual([
      'board_add_frame',
      'board_add_text',
      'board_add_answer_frame',
    ]);
    expect(state.foreignToolCalls).toBe(0);
  });

  it('checks a number answer by code and never reveals it to the model', async () => {
    const h = {} as { runner: LessonRunner };
    const session = new ScriptedSession(tutorScript, (r) => h.runner.reportToolResult(r));
    const runner = (h.runner = await makeRunner(session, REPO_TEMPLATES, 'default'));
    runner.registerMicroTask(numberTask);
    await runner.runStage('case');

    const right = runner.submitAnswer({ check: 'number', value: 12 });
    expect(right.kind).toBe('verdict');
    if (right.kind === 'verdict') {
      expect(right.verdict.status).toBe('correct');
      expect(right.verdict.checkedBy).toBe('code');
      expect(right.verdict.frameId).toBe('answer-1');
    }
    expect(runner.getState().phase).toBe('checked');
    expect(JSON.stringify(session.prompts)).not.toContain('"value":12');
  });

  it('marks a wrong direction/choice answer as wrong', async () => {
    const dirTask: MicroTask = {
      id: 'task-1',
      conceptId: 'demand-shift',
      check: 'direction',
      prompt: 'Куди зсунеться крива?',
      directions: ['left', 'right'],
      expectedAnswer: { check: 'direction', value: 'right' },
    };
    const h = {} as { runner: LessonRunner };
    const script = [
      ...tutorScript.slice(0, 2),
      toolStep(
        'board_add_answer_frame',
        'c3',
        {
          frameId: 'frame-1',
          element: { answer: 'task-1', check: 'direction', directions: ['left', 'right'] },
        },
        { id: 'answer-1' },
      ),
    ];
    const session = new ScriptedSession(script, (r) => h.runner.reportToolResult(r));
    const runner = (h.runner = await makeRunner(session, REPO_TEMPLATES, 'default'));
    runner.registerMicroTask(dirTask);
    await runner.runStage('case');
    const res = runner.submitAnswer({ check: 'direction', value: 'left' });
    expect(res.kind === 'verdict' && res.verdict.status).toBe('wrong');
  });

  it('routes a freehand task to needs_model instead of grading it', async () => {
    const freehand: MicroTask = {
      id: 'task-1',
      conceptId: 'demand-shift',
      check: 'freehand',
      prompt: 'Поясни.',
    };
    const h = {} as { runner: LessonRunner };
    const script = [
      tutorScript[0]!,
      toolStep(
        'board_add_answer_frame',
        'c3',
        { frameId: 'frame-1', element: { answer: 'task-1', check: 'freehand' } },
        { id: 'answer-1' },
      ),
    ];
    const session = new ScriptedSession(script, (r) => h.runner.reportToolResult(r));
    const runner = (h.runner = await makeRunner(session, REPO_TEMPLATES, 'default'));
    runner.registerMicroTask(freehand);
    await runner.runStage('case');
    const res = runner.submitAnswer();
    expect(res.kind).toBe('needs_model');
    expect(runner.getState().phase).toBe('needs_model');
  });

  it('stalls when the agent never created an answer frame', async () => {
    const h = {} as { runner: LessonRunner };
    const session = new ScriptedSession(tutorScript.slice(0, 2), (r) =>
      h.runner.reportToolResult(r),
    );
    const runner = (h.runner = await makeRunner(session, REPO_TEMPLATES, 'default'));
    const state = await runner.runStage('case');
    expect(state.phase).toBe('stalled');
    expect(state.stallReason).toBe('no_answer_frame');
    expect(() => runner.submitAnswer({ check: 'number', value: 1 })).toThrow(/phase "stalled"/);
  });

  it('stalls when the task behind the answer frame is unknown', async () => {
    const h = {} as { runner: LessonRunner };
    const session = new ScriptedSession(tutorScript, (r) => h.runner.reportToolResult(r));
    const runner = (h.runner = await makeRunner(session, REPO_TEMPLATES, 'default'));
    const state = await runner.runStage('case');
    expect(state.stallReason).toBe('task_not_registered');
  });

  it('flags a task whose check type differs from the answer frame', async () => {
    const h = {} as { runner: LessonRunner };
    const session = new ScriptedSession(tutorScript, (r) => h.runner.reportToolResult(r));
    const runner = (h.runner = await makeRunner(session, REPO_TEMPLATES, 'default'));
    runner.registerMicroTask({ id: 'task-1', conceptId: 'x', check: 'freehand', prompt: 'p' });
    const state = await runner.runStage('case');
    expect(state.stallReason).toBe('task_frame_mismatch');
  });

  it('counts tool calls from other servers as foreign', async () => {
    const h = {} as { runner: LessonRunner };
    const script: ScriptStep[] = [
      {
        event: {
          type: 'tool_call',
          callId: 'x',
          identity: { serverName: 'other', toolName: 'bash' },
        },
      },
      { event: { type: 'tool_call', callId: 'y', identity: null } },
    ];
    const session = new ScriptedSession(script, (r) => h.runner.reportToolResult(r));
    const runner = (h.runner = await makeRunner(session, REPO_TEMPLATES, 'default'));
    const state = await runner.runStage('case');
    expect(state.foreignToolCalls).toBe(2);
    expect(state.toolsCalled).toEqual([]);
  });

  it('fails when the turn does not end normally', async () => {
    const h = {} as { runner: LessonRunner };
    const session = new ScriptedSession([], (r) => h.runner.reportToolResult(r), 'limit_reached');
    const runner = (h.runner = await makeRunner(session, REPO_TEMPLATES, 'default'));
    const state = await runner.runStage('case');
    expect(state.phase).toBe('failed');
    expect(state.stopReason).toBe('limit_reached');
  });

  it('rejects an unknown stage with the list of valid ones', async () => {
    const session = new ScriptedSession([], () => undefined);
    const runner = await makeRunner(session, REPO_TEMPLATES, 'default');
    await expect(runner.runStage('nope')).rejects.toThrow(/recap, overview, case/);
  });
});

describe('prompts are driven by template data', () => {
  it('sends the system prompt once and stage text from the template file', async () => {
    const base = JSON.parse(await readFile(path.join(REPO_TEMPLATES, 'default.json'), 'utf8')) as {
      stages: { id: string; goal: string }[];
    };
    const caseStage = base.stages.find((s) => s.id === 'case')!;
    caseStage.goal = 'УНІКАЛЬНА-МЕТА-ЕТАПУ';
    await writeFile(path.join(tmp, 'default.json'), JSON.stringify(base));

    const session = new ScriptedSession([], () => undefined);
    const runner = await makeRunner(session, tmp, 'default');
    await runner.runStage('case');
    await runner.runStage('summary');

    const first = session.prompts[0]![0]!;
    const second = session.prompts[1]![0]!;
    if (first.type !== 'text' || second.type !== 'text') throw new Error('expected text blocks');
    expect(first.text).toContain('УНІКАЛЬНА-МЕТА-ЕТАПУ');
    expect(first.text).toContain('Зсув кривої попиту');
    expect(first.text).toContain('board_add_answer_frame');
    expect(first.text).toContain('Драбина підказок');
    expect(second.text).not.toContain('Драбина підказок');
    expect(second.text).toContain('Підсумок');
  });

  it('only whitelisted placeholders: unfilled text is an error', async () => {
    const { renderPromptText } = await import('./prompts.js');
    expect(() => renderPromptText('a {{missing}}', {})).toThrow(/missing/);
  });
});
