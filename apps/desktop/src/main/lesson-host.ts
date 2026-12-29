// The one active lesson of the app (SHELL-08, ADR 0015): owns its `LessonRunner`, starts and stops
// it with the agent session, and executes the tool calls that arrive from our MCP process.
//
// Tool calls of a lesson (all but `submit_verdict`) run strictly one after another, each as one
// operation:
//   preflight in the runner -> draw through the broker -> report to the runner.
// - A call can be refused only before drawing; then nothing appears on the board.
// - After drawing the model always gets success, even if the runner rejects the report.
// - Tasks and answer frames are accepted only while a `stage` turn runs. The runner enters
//   `agent_turn` before its turn leaves the queue, so its phase alone is not enough. A report is
//   dropped when the turn that asked for the drawing is over. A call that waited until a later turn
//   does not count for that turn: after "Next" it would end up in the wrong step.
// - A call has one deadline from its arrival, waiting included, below the wait of the MCP side.
//   With almost no time left nothing is drawn: the board would time out in an unknown state.
//
// A lesson outlives its CLI: after `process_exit` it stays until it is stopped or a new lesson has
// really started, so code-checked answers need no agent. Checks live in `lesson-check.ts`.
//
// Leaks (ADR 0014): tool inputs carry the reference answer, hints and rubric. Logs and errors hold
// codes and tool names only. No `electron` import: unit-tested with a fake session.
import { randomUUID } from 'node:crypto';
import {
  parseToolInput,
  primitiveKind,
  type AppConfig,
  type AppEvent,
  type BoardCommand,
  type BoardCommandResult,
  type Language,
  type LessonCheckRequest,
  type LessonCheckResponse,
  type LessonNextRequest,
  type LessonNextResponse,
  type LessonViewState,
  type LessonStartRequest,
  type LessonStartResponse,
  type LessonStopResponse,
  type LessonTemplate,
  type LessonTemplateStage,
  type McpToolName,
  type PrimitiveKind,
  type ToolResultReport,
  type ToolResultReportFor,
} from '@tutor/contracts';
import {
  buildCheckPrompt,
  buildStagePrompt,
  buildSystemPrompt,
  LessonRunner,
  LessonTemplateError,
  loadLessonTemplate,
  loadTutorPrompts,
  buildLessonFlow,
  nextTurnIndex,
  type LessonRunnerState,
  type LessonPromptContext,
  type TutorPromptTexts,
} from '@tutor/lesson';
import { M1_TOOL_NAMES, type HostToolName, type HostToolResult } from '@tutor/mcp-server';
import { DEFAULT_BOARD_COMMAND_TIMEOUT_MS } from './board-command-broker.js';
import { BOARD_TIMEOUT_TEXT, type BoardCommandHandler } from './board-ipc-server.js';
import { LessonChecks } from './lesson-check.js';
import { invalidInput, LessonHostError, toolRefusal, type Refusal } from './lesson-errors.js';
import { errorSummary, type Logger } from './logger.js';
import type { StartedLesson } from './lessons/lesson-rows.js';
import { ServiceHostError, TUTOR_MCP_SERVER_NAME, type ServiceHost } from './service-host.js';

/** Template used when `lesson:start` names none: `<templatesDir>/default.json`. */
export const DEFAULT_LESSON_TEMPLATE_ID = 'default';

/** Below this share of the time limit a board command is not sent any more. */
const MIN_DRAW_TIME_SHARE = 0.1;

export interface LessonHostDeps {
  readonly host: Pick<
    ServiceHost,
    | 'startSession'
    | 'stopSession'
    | 'stageSession'
    | 'queueTurn'
    | 'currentTurn'
    | 'activeSessionId'
  >;
  readonly getConfig: () => AppConfig;
  /**
   * Language of the tutor with the defaults of п.37 applied. Read once per lesson, at its start: a
   * later change of the setting reaches the next lesson.
   */
  readonly getTutorLanguage: () => Language;
  readonly templatesDir: string;
  readonly promptsDir: string;
  /** Draws on the board (in production: broker -> renderer). */
  readonly drawOnBoard: BoardCommandHandler;
  /** `lesson:state` to the window: at the start and the end of a stage turn and around a check. */
  readonly pushState: (state: LessonViewState) => void;
  /** The event bus. */
  readonly emitEvent: (event: AppEvent) => void;
  /** The lesson has really started; called before `lesson:start` answers. Must not throw. */
  readonly onStarted?: (lesson: StartedLesson) => void;
  /** It was stopped, replaced or lost its window. Once per started lesson; must not throw. */
  readonly onEnded?: (lessonId: string) => void;
  readonly logger: Logger;
  /** Limit of one tool call from its arrival. Default: the broker timeout. */
  readonly toolTimeoutMs?: number;
}

interface RunningLesson {
  readonly sessionId: string;
  readonly runner: LessonRunner;
  readonly checks: LessonChecks;
  /** End of the latest stage turn; never rejects. */
  stageEnded: Promise<void>;
}

type CurrentTurn = ReturnType<ServiceHost['currentTurn']>;

interface Lesson {
  readonly id: string;
  readonly courseId: string;
  /** Aborted when the lesson ends; the reason is a `LessonHostError`. */
  readonly end: AbortController;
  running: RunningLesson | null;
  /** End of the last queued tool call. */
  tail: Promise<unknown>;
}

interface LessonMaterial {
  readonly template: LessonTemplate;
  readonly stage: LessonTemplateStage;
  readonly prompts: TutorPromptTexts;
}

const LOG = 'lesson-host';

/** Only to prove at the start that the check prompt can be filled in. */
const SAMPLE_CHECK: Parameters<typeof buildCheckPrompt>[1] = {
  taskId: 'task',
  frameId: 'frame',
  taskPrompt: 'task',
  confidence: 'unsure',
};

const NO_LESSON: Refusal = { code: 'no_active_lesson', message: 'No lesson is active.' };
const NO_STAGE_TURN: Refusal = {
  code: 'no_active_turn',
  message:
    'Tasks and answer frames can be added only while you work on a lesson stage, not in a chat answer.',
};

export class LessonHost {
  readonly #deps: LessonHostDeps;
  /** The lesson that has started; its agent session may be dead. */
  #lesson: Lesson | null = null;
  /** Exists from the start request on, so a second start is refused at once. */
  #starting: Lesson | null = null;
  #stopping: { readonly lessonId: string | undefined; readonly done: Promise<void> } | null = null;

  constructor(deps: LessonHostDeps) {
    this.#deps = deps;
  }

  /**
   * Checks the course, template and prompts, then starts the agent session and the first available
   * stage. Resolves when the stage turn is queued, not when it ends: progress is in `agent:turn`.
   * A lesson whose CLI died is replaced only by a start that succeeds.
   */
  async start(request: LessonStartRequest): Promise<LessonStartResponse> {
    if (this.#starting || (this.#lesson && !this.#hasDeadSession(this.#lesson))) {
      throw new LessonHostError('lesson_active', 'a lesson is already active');
    }
    const course = this.#deps.getConfig().courses.find((c) => c.id === request.courseId);
    if (!course) throw new LessonHostError('unknown_course', 'the course is not in the config');

    const lesson: Lesson = {
      id: randomUUID(),
      courseId: course.id,
      end: new AbortController(),
      running: null,
      tail: Promise.resolve(),
    };
    this.#starting = lesson;
    try {
      const context: LessonPromptContext = {
        availableTools: M1_TOOL_NAMES,
        topic: request.title ?? course.title,
        extraContext: request.title === undefined ? [] : [`Курс: ${course.title}`],
      };
      const material = await this.#loadMaterial(request, context);
      this.#assertNotStopped(lesson);
      const { sessionId, runner } = await this.#startSession(lesson, material, context);
      this.#assertNotStopped(lesson);
      const { template, stage, prompts } = material;
      this.#lesson?.end.abort(lessonStopped());
      this.#lesson = lesson;
      this.#deps.logger.info(LOG, `lesson ${lesson.id} started (template ${template.id})`);
      const { host, drawOnBoard, emitEvent, logger } = this.#deps;
      const checks = new LessonChecks({
        ...{ lessonId: lesson.id, courseId: course.id, sessionId, runner, prompts },
        ...{ host, board: drawOnBoard, emitEvent, logger },
        stageEnded: () => running.stageEnded,
        pushState: () => this.#pushState(lesson),
        lessonEnded: lesson.end.signal,
      });
      const running: RunningLesson = { sessionId, runner, checks, stageEnded: Promise.resolve() };
      lesson.running = running;
      this.#deps.onStarted?.({
        id: lesson.id,
        courseId: course.id,
        templateId: template.id,
        title: context.topic,
        stageId: stage.id,
        providerId: this.#deps.getConfig().provider,
        startedAt: new Date().toISOString(),
      });
      lesson.end.signal.addEventListener('abort', () => this.#deps.onEnded?.(lesson.id));
      this.#trackTurn(lesson, running, runner.start());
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
    } finally {
      if (this.#starting === lesson) this.#starting = null;
    }
  }

  /**
   * `lesson:next`: at most one turn per call, and never one that waits for a second click. Answers at
   * once; how the turn goes is in `lesson:state`.
   */
  next({ lessonId, stageId, step }: LessonNextRequest): LessonNextResponse {
    const lesson = this.#lesson;
    if (!lesson?.running || lesson.id !== lessonId) return { moved: false, reason: 'no_lesson' };
    if (this.#hasDeadSession(lesson)) return { moved: false, reason: 'lesson_paused' };
    const result = lesson.running.runner.next({ stageId, step });
    if (!result.moved) return result;
    this.#trackTurn(lesson, lesson.running, result.turn, stageId);
    return { moved: true };
  }

  /** Whether a lesson of the course starts or runs. */
  hasLesson(courseId: string): boolean {
    return this.#lesson?.courseId === courseId || this.#starting?.courseId === courseId;
  }

  /** `lesson:stop`. Resolves when the CLI is gone; repeating it while it stops is fine. */
  async stopLesson(lessonId: string): Promise<LessonStopResponse> {
    const lesson = this.#lesson;
    if (lesson?.id === lessonId && this.#starting) {
      // The session belongs to the lesson that is starting; the old one has none.
      lesson.end.abort(lessonStopped());
      this.#lesson = null;
    } else if (lesson?.id === lessonId) await this.stop();
    else if (this.#stopping?.lessonId === lessonId) await this.#stopping.done;
    else throw new LessonHostError('no_lesson', 'no such active lesson');
    // The board is saved by the page; the lesson with its chat and summary by LESSON-04.
    return { saved: false };
  }

  /** Ends the lesson in any state (starting too); used when the window closes or reloads. */
  stop(): Promise<void> {
    const lesson = this.#lesson;
    const starting = this.#starting;
    if (!lesson && !starting) return this.#stopping?.done ?? Promise.resolve();
    this.#lesson = null;
    this.#starting = null;
    for (const ended of [lesson, starting]) ended?.end.abort(lessonStopped());
    const stopping = {
      lessonId: lesson?.id,
      done: this.#deps.host.stopSession().finally(() => {
        if (this.#stopping === stopping) this.#stopping = null;
      }),
    };
    this.#stopping = stopping;
    this.#deps.logger.info(LOG, `lesson ${(lesson ?? starting)?.id} stopping`);
    return stopping.done;
  }

  /** `lesson:check`; rejects with a `LessonHostError` only and never hangs. */
  async check(request: LessonCheckRequest): Promise<LessonCheckResponse> {
    const lesson = this.#lesson;
    if (!lesson?.running || lesson.id !== request.lessonId) {
      throw new LessonHostError('no_lesson', 'no such active lesson');
    }
    return lesson.running.checks.check(request);
  }

  /**
   * "Stop" of the student (`agent:cancel`): ends a check that still waits, before its turn exists
   * too. The running turn is cancelled by `ServiceHost.cancel`; queued chat turns stay.
   */
  cancelCheck(sessionId: string): void {
    const running = this.#lesson?.running;
    if (running?.sessionId === sessionId) running.checks.cancel();
  }

  /** A board command from the MCP process. */
  handleBoardCommand(command: BoardCommand): Promise<BoardCommandResult> {
    const turn = this.#deps.host.currentTurn();
    return this.#enqueue<BoardCommandResult>(
      (lesson, remainingMs) => this.#draw(lesson, command, remainingMs, this.#stillStage(turn)),
      (refusal) => boardRefusal(refusal),
      { ok: false, error: { code: 'timeout', message: BOARD_TIMEOUT_TEXT } },
      MIN_DRAW_TIME_SHARE,
    );
  }

  /** A host tool call from the MCP process; `input` is not validated yet. */
  handleTool(toolName: HostToolName, input: unknown): Promise<HostToolResult> {
    if (toolName === 'submit_verdict') return Promise.resolve(this.#submitVerdict(input));
    const turn = this.#deps.host.currentTurn();
    return this.#enqueue<HostToolResult>(
      (lesson) => this.#setMicroTask(lesson, input, this.#stillStage(turn) !== null),
      (refusal) => toolRefusal(refusal),
      toolRefusal({ code: 'timeout', message: 'The app did not run the call in time.' }),
    );
  }

  /**
   * Not queued behind drawings: a verdict belongs to the turn that runs when the call arrives, and
   * behind a slow drawing it could wait until the turn of a newer check.
   */
  #submitVerdict(input: unknown): HostToolResult {
    const lesson = this.#lesson;
    if (!lesson?.running || this.#hasDeadSession(lesson)) return toolRefusal(NO_LESSON);
    return lesson.running.checks.submitVerdict(input);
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
    const language = this.#deps.getTutorLanguage();
    try {
      const [template, prompts] = await Promise.all([
        loadLessonTemplate(this.#deps.templatesDir, templateId, language),
        loadTutorPrompts(this.#deps.promptsDir, language),
      ]);
      const flow = buildLessonFlow(template, language, context.availableTools);
      const first = nextTurnIndex(flow, -1);
      const stage = template.stages.find((s) => s.id === flow.turns[first ?? -1]?.stageId);
      if (!stage) throw new Error('no available stage');
      // A broken prompt file must fail here, before the CLI starts.
      buildSystemPrompt(prompts, template, context);
      buildStagePrompt(prompts, template, stage);
      buildCheckPrompt(prompts, SAMPLE_CHECK);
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
  ): Promise<Pick<RunningLesson, 'sessionId' | 'runner'>> {
    const { host } = this.#deps;
    try {
      const sessionId = await host.startSession();
      this.#assertNotStopped(lesson);
      const runner: LessonRunner = new LessonRunner({
        session: host.stageSession(sessionId, {
          taskReady: () => {
            const { expectsTask, activeTask, answerFrame } = runner.getState();
            return expectsTask ? activeTask !== null && answerFrame !== null : undefined;
          },
        }),
        template,
        prompts,
        context,
        mcpServerName: TUTOR_MCP_SERVER_NAME,
        lessonId: lesson.id,
      });
      return { sessionId, runner };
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
    if (lesson.end.signal.aborted) throw startCancelled();
  }

  #pushState(lesson: Lesson): void {
    if (lesson !== this.#lesson || !lesson.running) return;
    try {
      const view = lesson.running.runner.getView();
      this.#deps.pushState({ lessonId: lesson.id, courseId: lesson.courseId, ...view });
    } catch (error) {
      this.#deps.logger.warn(LOG, `lesson state not sent: ${errorSummary(error)}`);
    }
  }

  /**
   * The task and its frame are both there, though the turn still runs: the page offers «Check» only
   * for the task it knows, and a check may already be asked for.
   */
  #pushTask(runner: LessonRunner): void {
    const lesson = this.#lesson;
    if (lesson?.running?.runner === runner && runner.getView().task) this.#pushState(lesson);
  }

  /** Follows a stage turn the runner has just started. */
  #trackTurn(
    lesson: Lesson,
    running: RunningLesson,
    turn: Promise<LessonRunnerState>,
    previousStageId?: string,
  ): void {
    const { logger, emitEvent } = this.#deps;
    running.stageEnded = turn
      .then(
        ({ phase, stallReason }) => {
          const reason = stallReason === null ? '' : ` (${stallReason})`;
          logger.info(LOG, `lesson ${lesson.id}: stage ended as ${phase}${reason}`);
        },
        (error: unknown) => {
          logger.warn(LOG, `lesson ${lesson.id}: stage did not run: ${errorSummary(error)}`);
        },
      )
      .then(() => this.#pushState(lesson));
    this.#pushState(lesson);
    const { stages } = running.runner.getView();
    const stageIndex = stages.findIndex((stage) => stage.status === 'current');
    const stageId = stages[stageIndex]?.id;
    if (!stageId || stageId === previousStageId) return;
    try {
      emitEvent({
        type: 'lesson_stage_changed',
        timestamp: new Date().toISOString(),
        courseId: lesson.courseId,
        lessonId: lesson.id,
        stageId,
        stageIndex,
        stageCount: stages.length,
        ...(previousStageId === undefined ? {} : { previousStageId }),
      });
    } catch (error) {
      logger.error(LOG, `stage event failed: ${errorSummary(error)}`);
    }
  }

  /**
   * Runs `operation` after the lesson's earlier tool calls. `late` is the answer when the time was
   * used up by waiting: the operation then never starts. `minTimeShare` is the part of the limit it
   * needs at least.
   */
  #enqueue<T>(
    operation: (lesson: RunningLesson, remainingMs: number) => Promise<T> | T,
    refuse: (refusal: Refusal) => T,
    late: T,
    minTimeShare = 0,
  ): Promise<T> {
    const lesson = this.#lesson;
    if (!lesson) return Promise.resolve(refuse(NO_LESSON));
    const limitMs = this.#deps.toolTimeoutMs ?? DEFAULT_BOARD_COMMAND_TIMEOUT_MS;
    const deadline = Date.now() + limitMs;
    const result = lesson.tail.then(() => {
      const { running } = lesson;
      if (this.#lesson !== lesson || !running || this.#hasDeadSession(lesson)) {
        return refuse(NO_LESSON);
      }
      const remainingMs = deadline - Date.now();
      return remainingMs > limitMs * minTimeShare ? operation(running, remainingMs) : late;
    });
    lesson.tail = result.catch(() => undefined);
    return result;
  }

  /** The turn a call arrived in, if it is a stage turn that still runs. */
  #stillStage(turn: CurrentTurn): CurrentTurn {
    if (turn?.kind !== 'stage') return null;
    return this.#deps.host.currentTurn()?.turnId === turn.turnId ? turn : null;
  }

  async #draw(
    { runner }: RunningLesson,
    command: BoardCommand,
    remainingMs: number,
    stageTurn: CurrentTurn,
  ): Promise<BoardCommandResult> {
    const report = reportFor(command);
    if (stageTurn && report?.toolName === 'board_add_text') {
      const refusal = refusalOf(runner.preflightToolCall(report.toolName, report.input));
      if (refusal) {
        this.#logRefusal(report.toolName, refusal);
        return boardRefusal(refusal);
      }
    }
    if (command.method === 'add' && primitiveKind(command.input.element) === 'answer') {
      const toolName = 'board_add_answer_frame';
      const parsed = parseToolInput(toolName, command.input);
      let refusal: Refusal | null;
      if (!parsed.ok) refusal = invalidInput(toolName);
      else if (!stageTurn) refusal = NO_STAGE_TURN;
      else refusal = refusalOf(runner.preflightToolCall(toolName, parsed.data));
      if (refusal) {
        this.#logRefusal(toolName, refusal);
        return boardRefusal(refusal);
      }
    }

    const result = await this.#deps.drawOnBoard(command, { timeoutMs: remainingMs });

    // From here on the element is on the board: nothing below may turn success into an error.
    if (report && result.ok && result.data.method === 'add' && stageTurn) {
      if (this.#stillStage(stageTurn)) {
        this.#report(runner, { ...report, output: result.data.output } as ToolResultReport);
        if (report.toolName === 'board_add_answer_frame') this.#pushTask(runner);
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

  #setMicroTask({ runner }: RunningLesson, input: unknown, inStageTurn: boolean): HostToolResult {
    const toolName = 'lesson_set_micro_task';
    const parsed = parseToolInput(toolName, input);
    let refusal: Refusal | null;
    if (!parsed.ok) {
      refusal = invalidInput(toolName);
    } else if (!inStageTurn) {
      refusal = NO_STAGE_TURN;
    } else {
      refusal = refusalOf(runner.preflightToolCall(toolName, parsed.data));
      if (!refusal) {
        const { id: taskId, check } = parsed.data.task;
        const output = { taskId, check };
        // Nothing is drawn here, so a rejected report is an honest refusal.
        refusal = refusalOf(runner.reportToolResult({ toolName, input: parsed.data, output }));
        if (!refusal) {
          this.#pushTask(runner);
          return { ok: true, output };
        }
      }
    }
    this.#logRefusal(toolName, refusal);
    return toolRefusal(refusal);
  }

  #logRefusal(toolName: string, refusal: Refusal): void {
    this.#deps.logger.info(LOG, `${toolName} refused: ${refusal.code}`);
  }
}

type DrawingReport = {
  [N in McpToolName]: Omit<ToolResultReportFor<N>, 'output'>;
}[McpToolName];

const DRAWING_TOOLS = {
  frame: 'board_add_frame',
  text: 'board_add_text',
  curve: 'board_add_curve',
  series: 'board_add_series',
  slide: 'board_add_slide',
  image: 'board_add_image',
  diagram: 'board_add_diagram',
  annotation: 'board_annotate',
  answer: 'board_add_answer_frame',
} as const satisfies Record<PrimitiveKind, McpToolName>;

/** Does not compile when a new `board_add_*` tool is missing above: its turn would end as stalled. */
type DrawingTool = (typeof DRAWING_TOOLS)[PrimitiveKind];
type ForgottenTool = Exclude<Extract<McpToolName, `board_add_${string}`>, DrawingTool>;
true satisfies [ForgottenTool] extends [never] ? true : ForgottenTool;

/** The tool call behind a board command: the runner has to know what a step put on the board. */
function reportFor(command: BoardCommand): DrawingReport | null {
  if (command.method !== 'add') return null;
  const toolName = DRAWING_TOOLS[primitiveKind(command.input.element)];
  const parsed = parseToolInput(toolName, command.input);
  return parsed.ok ? ({ toolName, input: parsed.data } as DrawingReport) : null;
}

function refusalOf(
  outcome: { readonly accepted: true } | ({ readonly accepted: false } & Refusal),
): Refusal | null {
  return outcome.accepted ? null : { code: outcome.code, message: outcome.message };
}

/** The board contract has a closed list of codes, so the exact one goes into the text. */
function boardRefusal({ code, message }: Refusal): BoardCommandResult {
  return { ok: false, error: { code: 'invalid_input', message: `${message} (${code})` } };
}

function lessonStopped(): LessonHostError {
  return new LessonHostError('lesson_stopped', 'the lesson has ended');
}

function startCancelled(): LessonHostError {
  return new LessonHostError('start_cancelled', 'the lesson was stopped before it started');
}
