// The one active lesson of the app (SHELL-08, ADR 0015): owns its `LessonRunner`, starts and stops
// it with the agent session, and executes the tool calls that arrive from our MCP process.
//
// Tool calls of a lesson run strictly one after another, each as one operation:
//   preflight in the runner -> draw through the broker -> report to the runner.
// - A call can be refused only before drawing; then nothing appears on the board.
// - After drawing the model always gets success, even if the runner rejects the report.
// - Tasks and answer frames are accepted only while a `stage` turn runs. The runner enters
//   `agent_turn` before its turn leaves the queue, so its phase alone is not enough. A report is
//   dropped when the turn that asked for the drawing is over.
// - A call has one deadline from its arrival, waiting included, below the wait of the MCP side.
//
// A lesson outlives its CLI: after `process_exit` it stays until it is stopped or replaced by the
// next start, so code-checked answers need no agent (SHELL-09).
//
// Leaks (ADR 0014): tool inputs carry the reference answer, hints and rubric. Logs and errors hold
// codes and tool names only. No `electron` import: unit-tested with a fake session.
import { randomUUID } from 'node:crypto';
import {
  parseToolInput,
  primitiveKind,
  type AppConfig,
  type BoardCommand,
  type BoardCommandResult,
  type LessonStartRequest,
  type LessonStartResponse,
  type LessonStopResponse,
  type LessonTemplate,
  type LessonTemplateStage,
  type ToolResultReport,
} from '@tutor/contracts';
import {
  buildStagePrompt,
  buildSystemPrompt,
  LessonRunner,
  LessonTemplateError,
  loadLessonTemplate,
  loadTutorPrompts,
  selectPracticalStage,
  type LessonPromptContext,
  type TutorPromptTexts,
} from '@tutor/lesson';
import type { HostToolName, HostToolResult } from '@tutor/mcp-server';
import { DEFAULT_BOARD_COMMAND_TIMEOUT_MS } from './board-command-broker.js';
import { BOARD_TIMEOUT_TEXT, type BoardCommandHandler } from './board-ipc-server.js';
import { errorSummary, type Logger } from './logger.js';
import { ServiceHostError, TUTOR_MCP_SERVER_NAME, type ServiceHost } from './service-host.js';

/** Template used when `lesson:start` names none: `<templatesDir>/default.json`. */
export const DEFAULT_LESSON_TEMPLATE_ID = 'default';

export type LessonHostErrorCode =
  | 'lesson_active'
  | 'no_lesson'
  | 'unknown_course'
  | 'template_error'
  | 'start_cancelled'
  | 'session_failed';

/** Safe-to-show error (no paths, no lesson content). */
export class LessonHostError extends Error {
  constructor(
    readonly code: LessonHostErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LessonHostError';
  }
}

export interface LessonHostDeps {
  readonly host: Pick<
    ServiceHost,
    'startSession' | 'stopSession' | 'stageSession' | 'currentTurn' | 'activeSessionId'
  >;
  readonly getConfig: () => AppConfig;
  readonly templatesDir: string;
  readonly promptsDir: string;
  /** Draws on the board (in production: broker -> renderer). */
  readonly drawOnBoard: BoardCommandHandler;
  readonly logger: Logger;
  /** Limit of one tool call from its arrival. Default: the broker timeout. */
  readonly toolTimeoutMs?: number;
}

interface RunningLesson {
  readonly sessionId: string;
  readonly runner: LessonRunner;
}

/** Exists from the start request on, so a second start is refused at once. */
interface Lesson {
  readonly id: string;
  stopped: boolean;
  running: RunningLesson | null;
  /** End of the last queued tool call. */
  tail: Promise<unknown>;
}

interface LessonMaterial {
  readonly template: LessonTemplate;
  readonly stage: LessonTemplateStage;
  readonly prompts: TutorPromptTexts;
}

interface Refusal {
  readonly code: string;
  readonly message: string;
}

const LOG = 'lesson-host';

const NO_LESSON: Refusal = { code: 'no_active_lesson', message: 'No lesson is active.' };
const NO_STAGE_TURN: Refusal = {
  code: 'no_active_turn',
  message:
    'Tasks and answer frames can be added only while you work on a lesson stage, not in a chat answer.',
};

export class LessonHost {
  readonly #deps: LessonHostDeps;
  #lesson: Lesson | null = null;
  #stopping: { readonly lessonId: string; readonly done: Promise<void> } | null = null;

  constructor(deps: LessonHostDeps) {
    this.#deps = deps;
  }

  /**
   * Checks the course, template and prompts, then starts the agent session and the practical
   * stage. Resolves when the stage turn is queued, not when it ends: progress is in `agent:turn`.
   */
  async start(request: LessonStartRequest): Promise<LessonStartResponse> {
    if (this.#lesson && !this.#hasDeadSession(this.#lesson)) {
      throw new LessonHostError('lesson_active', 'a lesson is already active');
    }
    const course = this.#deps.getConfig().courses.find((c) => c.id === request.courseId);
    if (!course) throw new LessonHostError('unknown_course', 'the course is not in the config');

    const lesson: Lesson = {
      id: randomUUID(),
      stopped: false,
      running: null,
      tail: Promise.resolve(),
    };
    this.#lesson = lesson;
    try {
      const context: LessonPromptContext = {
        topic: request.title ?? course.title,
        extraContext: request.title === undefined ? [] : [`Курс: ${course.title}`],
      };
      const material = await this.#loadMaterial(request, context);
      this.#assertNotStopped(lesson);
      const { sessionId, runner } = await this.#startSession(lesson, material, context);
      const { template, stage } = material;
      this.#deps.logger.info(LOG, `lesson ${lesson.id} started (template ${template.id})`);
      this.#runStage(lesson, runner, stage.id);
      return {
        lessonId: lesson.id,
        sessionId,
        courseId: course.id,
        templateId: template.id,
        mode: template.mode,
        stageId: stage.id,
        stageIndex: template.stages.indexOf(stage),
        stageCount: template.stages.length,
      };
    } catch (error) {
      if (this.#lesson === lesson) this.#lesson = null;
      throw error;
    }
  }

  /** `lesson:stop`. Resolves when the CLI is gone; repeating it while it stops is fine. */
  async stopLesson(lessonId: string): Promise<LessonStopResponse> {
    if (this.#lesson?.id === lessonId) await this.stop();
    else if (this.#stopping?.lessonId === lessonId) await this.#stopping.done;
    else throw new LessonHostError('no_lesson', 'no such active lesson');
    // Saving a lesson is LESSON-04.
    return { saved: false };
  }

  /** Ends the lesson in any state (starting too); used when the window closes or reloads. */
  stop(): Promise<void> {
    const lesson = this.#lesson;
    if (!lesson) return this.#stopping?.done ?? Promise.resolve();
    lesson.stopped = true;
    this.#lesson = null;
    const stopping = {
      lessonId: lesson.id,
      done: this.#deps.host.stopSession().finally(() => {
        if (this.#stopping === stopping) this.#stopping = null;
      }),
    };
    this.#stopping = stopping;
    this.#deps.logger.info(LOG, `lesson ${lesson.id} stopping`);
    return stopping.done;
  }

  /** A board command from the MCP process. */
  handleBoardCommand(command: BoardCommand): Promise<BoardCommandResult> {
    return this.#enqueue<BoardCommandResult>(
      (lesson, remainingMs) => this.#draw(lesson, command, remainingMs),
      (refusal) => boardRefusal(refusal),
      { ok: false, error: { code: 'timeout', message: BOARD_TIMEOUT_TEXT } },
    );
  }

  /** A host tool call from the MCP process; `input` is not validated yet. */
  handleTool(toolName: HostToolName, input: unknown): Promise<HostToolResult> {
    if (toolName === 'submit_verdict') {
      return Promise.resolve(
        toolRefusal({
          code: 'not_implemented',
          message: 'Checking student answers is not available yet. Do not repeat this call.',
        }),
      );
    }
    return this.#enqueue<HostToolResult>(
      (lesson) => this.#setMicroTask(lesson, input),
      (refusal) => toolRefusal(refusal),
      toolRefusal({ code: 'timeout', message: 'The app did not run the call in time.' }),
    );
  }

  /** The agent process is gone; only code-checked answers still work in such a lesson. */
  #hasDeadSession(lesson: Lesson): boolean {
    return (
      lesson.running !== null && this.#deps.host.activeSessionId() !== lesson.running.sessionId
    );
  }

  async #loadMaterial(
    request: LessonStartRequest,
    context: LessonPromptContext,
  ): Promise<LessonMaterial> {
    const templateId = request.templateId ?? DEFAULT_LESSON_TEMPLATE_ID;
    try {
      const [template, prompts] = await Promise.all([
        loadLessonTemplate(this.#deps.templatesDir, templateId),
        loadTutorPrompts(this.#deps.promptsDir),
      ]);
      const stage = selectPracticalStage(template);
      // A broken prompt file must fail here, before the CLI starts.
      buildSystemPrompt(prompts, template, context);
      buildStagePrompt(prompts, template, stage);
      if (request.mode !== undefined && request.mode !== template.mode) {
        throw new LessonHostError('template_error', 'the lesson template is for another mode');
      }
      return { template, stage, prompts };
    } catch (error) {
      if (error instanceof LessonHostError) throw error;
      // Template errors name a file path: only the code goes on.
      const detail = error instanceof LessonTemplateError ? error.code : errorSummary(error);
      this.#deps.logger.error(LOG, `template "${templateId}" cannot be used: ${detail}`);
      throw new LessonHostError('template_error', 'the lesson template cannot be used');
    }
  }

  async #startSession(
    lesson: Lesson,
    { template, prompts }: LessonMaterial,
    context: LessonPromptContext,
  ): Promise<RunningLesson> {
    const { host } = this.#deps;
    try {
      const sessionId = await host.startSession();
      this.#assertNotStopped(lesson);
      const runner: LessonRunner = new LessonRunner({
        session: host.stageSession(sessionId, {
          taskReady: () => runner.getState().activeTask !== null,
        }),
        template,
        prompts,
        context,
        mcpServerName: TUTOR_MCP_SERVER_NAME,
        lessonId: lesson.id,
      });
      lesson.running = { sessionId, runner };
      return lesson.running;
    } catch (error) {
      if (error instanceof LessonHostError) throw error;
      if (error instanceof ServiceHostError && error.code === 'start_cancelled') {
        throw startCancelled();
      }
      this.#deps.logger.error(LOG, `lesson did not start: ${errorSummary(error)}`);
      throw new LessonHostError('session_failed', 'the agent session could not be started');
    }
  }

  #assertNotStopped(lesson: Lesson): void {
    if (lesson.stopped) throw startCancelled();
  }

  #runStage(lesson: Lesson, runner: LessonRunner, stageId: string): void {
    const { logger } = this.#deps;
    runner.runStage(stageId).then(
      ({ phase, stallReason }) => {
        const reason = stallReason === null ? '' : ` (${stallReason})`;
        logger.info(LOG, `lesson ${lesson.id}: stage ended as ${phase}${reason}`);
      },
      (error: unknown) => {
        logger.warn(LOG, `lesson ${lesson.id}: stage did not run: ${errorSummary(error)}`);
      },
    );
  }

  /**
   * Runs `operation` after the lesson's earlier tool calls. `late` is the answer when the time was
   * used up by waiting: the operation then never starts.
   */
  #enqueue<T>(
    operation: (lesson: RunningLesson, remainingMs: number) => Promise<T> | T,
    refuse: (refusal: Refusal) => T,
    late: T,
  ): Promise<T> {
    const lesson = this.#lesson;
    if (!lesson) return Promise.resolve(refuse(NO_LESSON));
    const deadline = Date.now() + (this.#deps.toolTimeoutMs ?? DEFAULT_BOARD_COMMAND_TIMEOUT_MS);
    const result = lesson.tail.then(() => {
      const { running } = lesson;
      if (this.#lesson !== lesson || !running || this.#hasDeadSession(lesson)) {
        return refuse(NO_LESSON);
      }
      const remainingMs = deadline - Date.now();
      return remainingMs > 0 ? operation(running, remainingMs) : late;
    });
    lesson.tail = result.catch(() => undefined);
    return result;
  }

  async #draw(
    { runner }: RunningLesson,
    command: BoardCommand,
    remainingMs: number,
  ): Promise<BoardCommandResult> {
    const turn = this.#deps.host.currentTurn();
    const report = reportFor(command);
    if (command.method === 'add' && primitiveKind(command.input.element) === 'answer') {
      const toolName = 'board_add_answer_frame';
      const parsed = parseToolInput(toolName, command.input);
      let refusal: Refusal | null;
      if (!parsed.ok) refusal = invalidInput(toolName);
      else if (turn?.kind !== 'stage') refusal = NO_STAGE_TURN;
      else refusal = refusalOf(runner.preflightToolCall(toolName, parsed.data));
      if (refusal) {
        this.#logRefusal(toolName, refusal);
        return boardRefusal(refusal);
      }
    }

    const result = await this.#deps.drawOnBoard(command, { timeoutMs: remainingMs });

    // From here on the element is on the board: nothing below may turn success into an error.
    if (report && result.ok && result.data.method === 'add' && turn?.kind === 'stage') {
      if (this.#deps.host.currentTurn()?.turnId === turn.turnId) {
        this.#report(runner, { ...report, output: result.data.output });
      } else {
        this.#deps.logger.warn(LOG, `${report.toolName}: drawn after its turn, not reported`);
      }
    }
    return result;
  }

  #report(runner: LessonRunner, report: ToolResultReport): void {
    try {
      const outcome = runner.reportToolResult(report);
      if (outcome.accepted) return;
      this.#deps.logger.warn(LOG, `${report.toolName}: report rejected: ${outcome.code}`);
    } catch (error) {
      this.#deps.logger.error(LOG, `${report.toolName}: report failed: ${errorSummary(error)}`);
    }
  }

  #setMicroTask({ runner }: RunningLesson, input: unknown): HostToolResult {
    const toolName = 'lesson_set_micro_task';
    const parsed = parseToolInput(toolName, input);
    let refusal: Refusal | null;
    if (!parsed.ok) {
      refusal = invalidInput(toolName);
    } else if (this.#deps.host.currentTurn()?.kind !== 'stage') {
      refusal = NO_STAGE_TURN;
    } else {
      refusal = refusalOf(runner.preflightToolCall(toolName, parsed.data));
      if (!refusal) {
        const { id: taskId, check } = parsed.data.task;
        const output = { taskId, check };
        // Nothing is drawn here, so a rejected report is an honest refusal.
        refusal = refusalOf(runner.reportToolResult({ toolName, input: parsed.data, output }));
        if (!refusal) return { ok: true, output };
      }
    }
    this.#logRefusal(toolName, refusal);
    return toolRefusal(refusal);
  }

  #logRefusal(toolName: string, refusal: Refusal): void {
    this.#deps.logger.info(LOG, `${toolName} refused: ${refusal.code}`);
  }
}

type FrameReport =
  | Omit<Extract<ToolResultReport, { toolName: 'board_add_frame' }>, 'output'>
  | Omit<Extract<ToolResultReport, { toolName: 'board_add_answer_frame' }>, 'output'>;

/** The tool call behind a board command, for the two frames the runner follows. */
function reportFor(command: BoardCommand): FrameReport | null {
  if (command.method !== 'add') return null;
  const { input } = command;
  switch (primitiveKind(input.element)) {
    case 'frame': {
      const parsed = parseToolInput('board_add_frame', input);
      return parsed.ok ? { toolName: 'board_add_frame', input: parsed.data } : null;
    }
    case 'answer': {
      const parsed = parseToolInput('board_add_answer_frame', input);
      return parsed.ok ? { toolName: 'board_add_answer_frame', input: parsed.data } : null;
    }
    default:
      return null;
  }
}

function refusalOf(
  outcome: { readonly accepted: true } | ({ readonly accepted: false } & Refusal),
): Refusal | null {
  return outcome.accepted ? null : { code: outcome.code, message: outcome.message };
}

function invalidInput(toolName: string): Refusal {
  return { code: 'invalid_input', message: `Invalid input for ${toolName}.` };
}

/** The board contract has a closed list of codes, so the exact one goes into the text. */
function boardRefusal({ code, message }: Refusal): BoardCommandResult {
  return { ok: false, error: { code: 'invalid_input', message: `${message} (${code})` } };
}

function toolRefusal({ code, message }: Refusal): HostToolResult {
  return { ok: false, error: { code, message } };
}

function startCancelled(): LessonHostError {
  return new LessonHostError('start_cancelled', 'the lesson was stopped before it started');
}
