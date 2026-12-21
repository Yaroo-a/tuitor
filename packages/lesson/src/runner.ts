// Minimal lesson runner (LESSON-01): one stage «case → micro-task».
//
// Flow: runStage() sends the stage prompt (system prompt only on the first turn) to the agent
// session; the agent builds the board through MCP tools; the host (MCP server) reports the tool
// results to the runner via reportToolResult(); when an answer frame and its micro-task are known
// the runner waits for the student's answer (phase `awaiting_answer`). submitAnswer() checks
// number/direction/choice with @tutor/checkers; freehand becomes `needs_model` (the «Перевір»
// flow itself is AGENT-05, not here).
//
// Why reportToolResult(): `AgentSessionEvent.tool_call` carries only the tool identity, not its
// arguments or result, so the runner cannot read frame ids or micro-tasks from session events.
// The MCP server sees them and passes them here. See the report for the contract gaps.
import { checkAnswer } from '@tutor/checkers';
import type { CheckResult } from '@tutor/checkers';
import { AddElementResult, BoardAddAnswerFrameInput, MicroTask } from '@tutor/contracts';
import type {
  AgentSession,
  AnswerValue,
  BoardElementId,
  HintLevel,
  LessonTemplate,
  LessonTemplateStage,
  PromptResult,
  StageId,
} from '@tutor/contracts';
import { buildStagePrompt, buildSystemPrompt } from './prompts.js';
import type { LessonPromptContext, TutorPromptTexts } from './prompts.js';

export type LessonPhase =
  'idle' | 'agent_turn' | 'awaiting_answer' | 'checked' | 'needs_model' | 'stalled' | 'failed';

export type StallReason = 'no_answer_frame' | 'task_not_registered' | 'task_frame_mismatch';

/** Result of an MCP tool call as seen by the app's MCP server. */
export interface ToolResultReport {
  readonly toolName: string;
  readonly input: unknown;
  readonly output: unknown;
}

export interface AnswerFrameRef {
  readonly frameId: BoardElementId;
  readonly taskId: string;
  readonly check: MicroTask['check'];
}

export interface LessonRunnerState {
  readonly phase: LessonPhase;
  readonly stageId: StageId | null;
  readonly activeFrameId: BoardElementId | null;
  readonly answerFrame: AnswerFrameRef | null;
  readonly activeTask: MicroTask | null;
  readonly hintLevel: HintLevel;
  readonly stallReason: StallReason | null;
  readonly stopReason: PromptResult['stopReason'] | null;
  /** Names of this lesson's MCP tools the agent called during the current stage. */
  readonly toolsCalled: readonly string[];
  /** Tool calls that were not from our MCP server (should be impossible under permission policy). */
  readonly foreignToolCalls: number;
  readonly lastCheck: CheckResult | null;
}

export interface LessonRunnerOptions {
  readonly session: AgentSession;
  readonly template: LessonTemplate;
  readonly prompts: TutorPromptTexts;
  readonly context: LessonPromptContext;
  /** Name under which our MCP server is registered in the session (from app config). */
  readonly mcpServerName: string;
}

const ADD_ANSWER_FRAME = 'board_add_answer_frame';
const ADD_FRAME = 'board_add_frame';

export class LessonRunner {
  readonly #opts: LessonRunnerOptions;
  readonly #tasks = new Map<string, MicroTask>();
  #systemSent = false;
  #state: LessonRunnerState = {
    phase: 'idle',
    stageId: null,
    activeFrameId: null,
    answerFrame: null,
    activeTask: null,
    hintLevel: 'none',
    stallReason: null,
    stopReason: null,
    toolsCalled: [],
    foreignToolCalls: 0,
    lastCheck: null,
  };

  constructor(options: LessonRunnerOptions) {
    this.#opts = options;
  }

  getState(): LessonRunnerState {
    return this.#state;
  }

  #patch(patch: Partial<LessonRunnerState>): void {
    this.#state = { ...this.#state, ...patch };
  }

  /**
   * Registers a micro-task with its (code-side) expected answer. The model never sees the
   * correct answer; the task definition comes from the app side (source: see report, gap #1).
   */
  registerMicroTask(task: unknown): MicroTask {
    const parsed = MicroTask.parse(task);
    this.#tasks.set(parsed.id, parsed);
    this.#resolveTask();
    return parsed;
  }

  /** Called by the MCP server after a board tool call completed successfully. */
  reportToolResult(call: ToolResultReport): void {
    if (call.toolName === ADD_FRAME) {
      const out = AddElementResult.safeParse(call.output);
      if (out.success) this.#patch({ activeFrameId: out.data.id });
    } else if (call.toolName === ADD_ANSWER_FRAME) {
      const input = BoardAddAnswerFrameInput.safeParse(call.input);
      const out = AddElementResult.safeParse(call.output);
      if (input.success && out.success) {
        this.#patch({
          answerFrame: {
            frameId: out.data.id,
            taskId: input.data.element.answer,
            check: input.data.element.check,
          },
        });
        this.#resolveTask();
      }
    }
  }

  #resolveTask(): void {
    const frame = this.#state.answerFrame;
    if (!frame) return;
    const task = this.#tasks.get(frame.taskId);
    if (!task) return;
    if (task.check !== frame.check) {
      this.#patch({ activeTask: null, stallReason: 'task_frame_mismatch' });
      return;
    }
    this.#patch({ activeTask: task, stallReason: null });
  }

  /** Sends the stage prompt to the agent and waits for the turn to end. */
  async runStage(stageId: string): Promise<LessonRunnerState> {
    if (this.#state.phase === 'agent_turn') throw new Error('A stage turn is already running.');
    const stage = this.#findStage(stageId);
    this.#patch({
      phase: 'agent_turn',
      stageId: stage.id,
      activeFrameId: null,
      answerFrame: null,
      activeTask: null,
      stallReason: null,
      stopReason: null,
      toolsCalled: [],
      foreignToolCalls: 0,
      lastCheck: null,
      hintLevel: 'none',
    });

    const { mcpServerName } = this.#opts;
    const unsubscribe = this.#opts.session.onEvent((event) => {
      if (event.type !== 'tool_call') return;
      if (event.identity?.serverName === mcpServerName) {
        this.#patch({ toolsCalled: [...this.#state.toolsCalled, event.identity.toolName] });
      } else {
        this.#patch({ foreignToolCalls: this.#state.foreignToolCalls + 1 });
      }
    });

    let result: PromptResult;
    try {
      const stageText = buildStagePrompt(this.#opts.prompts, this.#opts.template, stage);
      const text = this.#systemSent
        ? stageText
        : `${buildSystemPrompt(this.#opts.prompts, this.#opts.template, this.#opts.context)}\n\n${stageText}`;
      result = await this.#opts.session.prompt([{ type: 'text', text }]);
      this.#systemSent = true;
    } catch (error) {
      this.#patch({ phase: 'failed' });
      throw error;
    } finally {
      unsubscribe();
    }

    this.#patch({ stopReason: result.stopReason });
    if (result.stopReason !== 'end_turn') {
      this.#patch({ phase: 'failed' });
    } else if (!this.#state.answerFrame) {
      this.#patch({ phase: 'stalled', stallReason: 'no_answer_frame' });
    } else if (!this.#state.activeTask) {
      this.#patch({
        phase: 'stalled',
        stallReason: this.#state.stallReason ?? 'task_not_registered',
      });
    } else {
      this.#patch({ phase: 'awaiting_answer', stallReason: null });
    }
    return this.#state;
  }

  /**
   * Checks the student's answer. number/direction/choice are graded here by code; freehand
   * (`answer` omitted) yields `needs_model` for the «Перевір» flow (AGENT-05).
   */
  submitAnswer(answer?: AnswerValue | null): CheckResult {
    const { phase, activeTask, answerFrame, hintLevel } = this.#state;
    if (phase !== 'awaiting_answer' || !activeTask || !answerFrame) {
      throw new Error(`Cannot submit an answer in phase "${phase}".`);
    }
    const result = checkAnswer(activeTask, answer, { frameId: answerFrame.frameId, hintLevel });
    this.#patch({
      lastCheck: result,
      phase: result.kind === 'needs_model' ? 'needs_model' : 'checked',
    });
    return result;
  }

  #findStage(stageId: string): LessonTemplateStage {
    const stage = this.#opts.template.stages.find((s) => s.id === stageId);
    if (!stage) {
      throw new Error(
        `Stage "${stageId}" is not in template "${this.#opts.template.id}" (stages: ${this.#opts.template.stages.map((s) => s.id).join(', ')}).`,
      );
    }
    return stage;
  }
}
