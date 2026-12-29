// `lesson:check` of one lesson (SHELL-09, ADR 0015).
//
// - number / direction / choice: graded by code. No model, no agent session needed.
// - freehand: PNG of the registered answer frame -> one `check` turn (one text, one image) ->
//   `submit_verdict`. The verdict is returned at once, not at the end of the turn.
//
// Invariants:
// - One check at a time; `check()` always settles: every wait ends with the lesson or with "Stop".
// - "Stop" ends the check in any phase; a turn that has not started never reaches the model.
// - However a check ends, the runner is not left in `needs_model`.
// - `submit_verdict` counts only while the turn of the current check runs, so a late verdict of an
//   earlier or cancelled check cannot grade a newer one.
// - Only a verdict counts as an attempt. `task_correct` / `task_wrong` follow it; `partial` has no
//   event. There is no automatic retry.
//
// Leaks (ADR 0014): the prompt holds the rubric, the verdict the student's work. Logs get codes only.
import {
  parseToolInput,
  type AppEvent,
  type LessonCheckRequest,
  type LessonCheckResponse,
  type PromptContentBlock,
  type PromptResult,
  type PublicMicroTask,
  type Verdict,
} from '@tutor/contracts';
import {
  buildCheckPrompt,
  LessonRunnerError,
  type LessonRunner,
  type TutorPromptTexts,
} from '@tutor/lesson';
import type { HostToolResult } from '@tutor/mcp-server';
import type { BoardCommandHandler } from './board-ipc-server.js';
import { invalidInput, LessonHostError, toolRefusal, type Refusal } from './lesson-errors.js';
import { errorSummary, type Logger } from './logger.js';
import { ServiceHostError, type ServiceHost } from './service-host.js';
import { DEFAULT_FAILURE_PAUSE_MS, TurnNotStartedError, type TurnHandle } from './session-turns.js';

export interface LessonChecksDeps {
  readonly lessonId: string;
  readonly courseId: string;
  readonly sessionId: string;
  readonly runner: LessonRunner;
  readonly prompts: TutorPromptTexts;
  /** Settles when the stage turn of the current step is over; an answer cannot be submitted earlier. Never rejects. */
  readonly stageEnded: () => Promise<void>;
  /** The model starts to check, or the check is over. */
  readonly pushState: () => void;
  /** Aborted when the lesson ends, with the `LessonHostError` for the student as its reason. */
  readonly lessonEnded: AbortSignal;
  readonly host: Pick<ServiceHost, 'activeSessionId' | 'queueTurn'>;
  readonly board: BoardCommandHandler;
  readonly emitEvent: (event: AppEvent) => void;
  readonly logger: Logger;
}

type ImageBlock = Extract<PromptContentBlock, { type: 'image' }>;

const LOG = 'lesson-check';

export class LessonChecks {
  readonly #deps: LessonChecksDeps;
  /** Aborted by "Stop"; `null` when no check is in progress. */
  #cancel: AbortController | null = null;
  /** Turn of the latest model check; it may still run after its verdict was returned. */
  #turn: TurnHandle | null = null;
  #onVerdict: (verdict: Verdict) => void = () => undefined;

  constructor(deps: LessonChecksDeps) {
    this.#deps = deps;
  }

  /** Rejects with a `LessonHostError` only. */
  async check(request: LessonCheckRequest): Promise<LessonCheckResponse> {
    if (this.#cancel) {
      throw new LessonHostError('check_in_progress', 'another check is in progress');
    }
    this.#cancel = new AbortController();
    const { runner, logger } = this.#deps;
    try {
      const verdict = await this.#run(request);
      logger.info(LOG, `checked by ${verdict.checkedBy}: ${verdict.status}`);
      return { verdict };
    } catch (error) {
      const known = this.#toLessonError(error);
      logger.info(LOG, `no verdict: ${known.code}`);
      throw known;
    } finally {
      // Both do nothing after a verdict.
      this.#turn?.withdraw();
      runner.cancelActiveCheck();
      this.#cancel = null;
      this.#deps.pushState();
    }
  }

  /** "Stop" of the student: the check in progress, if any, ends with `check_cancelled`. */
  cancel(): void {
    if (!this.#cancel) return;
    this.#cancel.abort(new LessonHostError('check_cancelled', 'the check was cancelled'));
    // Now, not when `check()` settles: the running turn may end first and let this one start.
    this.#turn?.withdraw();
  }

  /** `submit_verdict` of the model; `input` is not validated yet. */
  submitVerdict(input: unknown): HostToolResult {
    const parsed = parseToolInput('submit_verdict', input);
    let refusal: Refusal;
    if (!parsed.ok) {
      refusal = invalidInput('submit_verdict');
    } else if (!this.#turn?.isRunning()) {
      refusal = { code: 'no_active_check', message: 'No answer is waiting for your verdict.' };
    } else {
      const outcome = this.#deps.runner.acceptVerdict(parsed.data);
      if (outcome.accepted) {
        const { verdict } = outcome;
        this.#onVerdict(verdict);
        const { taskId, status } = verdict;
        // Evidence is not stored yet (M3).
        return { ok: true, output: { accepted: true, taskId, status, recordedEvidence: false } };
      }
      refusal = outcome;
    }
    this.#deps.logger.info(LOG, `submit_verdict refused: ${refusal.code}`);
    return toolRefusal(refusal);
  }

  async #run(request: LessonCheckRequest): Promise<Verdict> {
    const { runner } = this.#deps;
    const stageEnded = this.#deps.stageEnded();
    const task = this.#ownTask(request);
    if ((task.check === 'freehand') !== (request.answer === null)) {
      throw new LessonHostError('invalid_answer', 'the answer does not fit the task');
    }
    let verdict: Verdict;
    if (task.check === 'freehand') {
      this.#assertCanAskModel();
      // At once: the student may go on drawing while the check waits for its turn.
      const image = await this.#snapshot(request.frameId);
      await this.#untilStopped(stageEnded);
      this.#ownTask(request);
      verdict = await this.#askModel(request, task, image);
    } else {
      await this.#untilStopped(stageEnded);
      this.#ownTask(request);
      const result = runner.submitAnswer(request.answer);
      if (result.kind !== 'verdict') throw new Error('a code check returned no verdict');
      verdict = result.verdict;
    }
    this.#emitResult(request, task, verdict);
    return verdict;
  }

  /** The registered task, if the request is about it and its registered frame. */
  #ownTask(request: LessonCheckRequest): PublicMicroTask {
    const { activeTask, answerFrame } = this.#deps.runner.getState();
    if (!activeTask || !answerFrame) {
      throw new LessonHostError('no_task', 'the lesson has no task to check');
    }
    if (request.taskId !== activeTask.id) {
      throw new LessonHostError('task_mismatch', 'this is not the current task');
    }
    // A frame drawn after its board timeout is not registered and may stay on the board.
    if (request.frameId !== answerFrame.frameId) {
      throw new LessonHostError('frame_mismatch', 'this is not the answer frame of the task');
    }
    return activeTask;
  }

  /** Refusals known before the board has to render a snapshot. */
  #assertCanAskModel(): void {
    const { lastCheck } = this.#deps.runner.getState();
    if (lastCheck?.kind === 'verdict' && lastCheck.verdict.status === 'correct') {
      throw new LessonHostError('task_already_correct', 'the task is already answered correctly');
    }
    if (!this.#sessionAlive()) throw sessionEnded();
  }

  async #snapshot(frameId: string): Promise<ImageBlock> {
    const result = await this.#untilStopped(
      this.#deps.board({ method: 'snapshotFrame', input: { frameId } }),
    );
    if (!result.ok && result.error.code === 'timeout') {
      throw new LessonHostError('snapshot_timeout', 'the board did not answer in time');
    }
    if (
      !result.ok ||
      result.data.method !== 'snapshotFrame' ||
      result.data.output.frameId !== frameId
    ) {
      throw new LessonHostError('snapshot_failed', 'no snapshot of the answer frame');
    }
    return { type: 'image', ...result.data.output.image };
  }

  async #askModel(
    { taskId, frameId, confidence }: LessonCheckRequest,
    task: PublicMicroTask,
    image: ImageBlock,
  ): Promise<Verdict> {
    const { runner, prompts, host, sessionId } = this.#deps;
    const pending = runner.submitAnswer(null);
    if (pending.kind !== 'needs_model') throw new Error('a freehand check needs the model');
    this.#deps.pushState();
    const { rubric } = pending;
    const text = buildCheckPrompt(prompts, {
      ...{ taskId, frameId, confidence, taskPrompt: task.prompt },
      ...(rubric === undefined ? {} : { rubric }),
    });
    const submitted = new Promise<Verdict>((resolve) => (this.#onVerdict = resolve));
    const turn = host.queueTurn(sessionId, [{ type: 'text', text }, image], 'check');
    this.#turn = turn;
    const outcome = await this.#untilStopped(
      Promise.race([
        submitted.then((verdict) => ({ verdict })),
        turn.result.then(({ stopReason }) => ({ stopReason })),
      ]),
    );
    if ('verdict' in outcome) return outcome.verdict;
    throw await this.#turnFailure(outcome.stopReason);
  }

  /** The turn is over and there is no verdict. */
  async #turnFailure(stopReason: PromptResult['stopReason']): Promise<LessonHostError> {
    switch (stopReason) {
      case 'end_turn':
      case 'max_tokens':
        return new LessonHostError('no_verdict', 'the tutor gave no verdict');
      case 'cancelled':
        return new LessonHostError('check_cancelled', 'the check was cancelled');
      case 'limit_reached':
        return new LessonHostError('limit_reached', 'the usage limit of the agent is reached');
      case 'timeout':
        return new LessonHostError('check_timeout', 'the tutor did not finish the check in time');
      case 'killed':
        return sessionEnded();
      case 'error':
        // A dying CLI can fail its turn slightly before its exit is reported.
        if (this.#sessionAlive()) {
          await this.#untilStopped(new Promise((r) => setTimeout(r, DEFAULT_FAILURE_PAUSE_MS)));
        }
        return this.#sessionAlive()
          ? new LessonHostError('check_failed', 'the agent failed to check the answer')
          : sessionEnded();
    }
  }

  #emitResult(request: LessonCheckRequest, task: PublicMicroTask, verdict: Verdict): void {
    if (verdict.status === 'partial') return;
    const { lessonId, courseId, runner, emitEvent, logger } = this.#deps;
    const { attempt, hintLevel } = runner.getState();
    try {
      emitEvent({
        type: verdict.status === 'correct' ? 'task_correct' : 'task_wrong',
        timestamp: new Date().toISOString(),
        ...{ courseId, lessonId, taskId: task.id, conceptId: task.conceptId },
        ...{ checkedBy: verdict.checkedBy, confidence: request.confidence, attempt, hintLevel },
      });
    } catch (error) {
      // The student still gets the verdict.
      logger.error(LOG, `event of a verdict failed: ${errorSummary(error)}`);
    }
  }

  #sessionAlive(): boolean {
    return this.#deps.host.activeSessionId() === this.#deps.sessionId;
  }

  /** Why the check must not go on: the lesson has ended or the student pressed "Stop". */
  #stopReason(): LessonHostError | null {
    for (const signal of [this.#deps.lessonEnded, this.#cancel?.signal]) {
      if (signal?.aborted) return signal.reason as LessonHostError;
    }
    return null;
  }

  /** Waits for `promise`, but not longer than the lesson lives and the check is wanted. */
  async #untilStopped<T>(promise: Promise<T>): Promise<T> {
    const signals = [this.#deps.lessonEnded, this.#cancel?.signal];
    let onEnd: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => (onEnd = resolve));
    for (const signal of signals) signal?.addEventListener('abort', onEnd, { once: true });
    try {
      if (!this.#stopReason()) await Promise.race([promise, ended]);
      else promise.catch(() => undefined);
      const reason = this.#stopReason();
      if (reason) throw reason;
      return await promise;
    } finally {
      for (const signal of signals) signal?.removeEventListener('abort', onEnd);
    }
  }

  #toLessonError(error: unknown): LessonHostError {
    // First: a withdrawn turn or a killed session is only the effect of it.
    const stopped = this.#stopReason();
    if (stopped) return stopped;
    if (error instanceof LessonHostError) return error;
    if (error instanceof LessonRunnerError) {
      return error.code === 'cannot_submit'
        ? new LessonHostError('no_task', 'the lesson has no task to check')
        : new LessonHostError(error.code, error.message);
    }
    if (error instanceof TurnNotStartedError) {
      return error.code === 'images_not_supported'
        ? new LessonHostError('images_not_supported', error.message)
        : sessionEnded();
    }
    if (error instanceof ServiceHostError) return sessionEnded();
    this.#deps.logger.error(LOG, `check failed: ${errorSummary(error, { frames: true })}`);
    return new LessonHostError('check_failed', 'the check failed');
  }
}

function sessionEnded(): LessonHostError {
  return new LessonHostError(
    'session_ended',
    'the agent session has ended; a drawn answer needs a new lesson',
  );
}
