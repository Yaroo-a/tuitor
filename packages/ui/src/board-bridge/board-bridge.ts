// React-independent bridge executing main's `board:command` push requests against `BoardApi`
// and replying via `invoke('board:command-result', { requestId, result })` (UI-12, ADR 0010).
//
// Guarantees:
// - Exactly one `board:command-result` per `requestId`, for success and for any failure.
// - Strict FIFO serial execution (including async commands like `snapshotFrame`); a failure
//   does not stop the queue.
// - Early subscription queues commands arriving before `<Board onReady>` fires, bounded by
//   `MAX_PENDING_BOARD_COMMANDS`. Overflowing commands get an immediate typed error.
// - No second timeout here: main's `BoardCommandBroker` owns command timeouts.
// - On detach (`setBoard(null)`) or `dispose()` (unmount), the listener is removed (on dispose)
//   and any waiting, not-yet-started commands immediately receive a typed `internal` error.
//   An already-running command finishes and sends its single result.
// - Never forwards stack traces, raw exception text, `BoardApiError.details`, or command
//   payloads (which can contain task text) into results or console output.
import { isBoardApiError, type BoardApiErrorCode } from '@tutor/board';
import type {
  BoardApi,
  BoardCommand,
  BoardCommandError,
  BoardCommandOutput,
  BoardCommandPushPayload,
  BoardCommandResult,
  BoardCommandResultResponse,
} from '@tutor/contracts';
import type { TutorApi } from '../theme/bridge';

/** Maximum commands waiting for `<Board onReady>` or behind an active command. */
export const MAX_PENDING_BOARD_COMMANDS = 64;

const INTERNAL_ERROR_MESSAGE = 'Board command failed due to an internal error.';
const QUEUE_FULL_MESSAGE = 'Board command queue is full.';
const BOARD_UNMOUNTED_MESSAGE = 'Board unmounted before command could run.';

/**
 * Exhaustive mapping from `@tutor/board`'s 8 error codes to the IPC contract's 4 error codes.
 * Uses fixed safe messages so raw exception text or input details never leave the renderer.
 * Keeping this `satisfies Record<BoardApiErrorCode, ...>` makes new board error codes fail tsc.
 */
const BOARD_API_ERROR_MAP = {
  invalid_input: {
    code: 'invalid_input',
    message: 'Board command input is invalid.',
  },
  unsupported_primitive: {
    code: 'invalid_input',
    message: 'Board error (unsupported_primitive): this primitive is not supported yet.',
  },
  not_found: {
    code: 'not_found',
    message: 'Referenced board element or frame was not found.',
  },
  kind_mismatch: {
    code: 'invalid_input',
    message: 'Board error (kind_mismatch): updating an element cannot change its kind.',
  },
  conflict: {
    code: 'invalid_input',
    message: 'Board error (conflict): command conflicts with the current board state.',
  },
  not_ready: {
    code: 'internal',
    message: 'Board is not ready yet.',
  },
  render_failed: {
    code: 'internal',
    message: 'Board failed to render the requested change.',
  },
  unknown_curve: {
    code: 'invalid_input',
    message: 'Board error (unknown_curve): curve id is not in the catalogue.',
  },
} as const satisfies Record<
  BoardApiErrorCode,
  { readonly code: BoardCommandError['code']; readonly message: string }
>;

export interface BoardCommandBridgeOptions {
  /** Override `MAX_PENDING_BOARD_COMMANDS` (must be a positive integer). */
  readonly maxQueueSize?: number;
}

function assertNever(_value: never): never {
  throw new Error('Unhandled board command.');
}

function safeErrorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** Exhaustive dispatcher: a new `BoardCommand` method in `@tutor/contracts` is a compile error. */
async function dispatchBoardCommand(
  board: BoardApi,
  command: BoardCommand,
): Promise<BoardCommandOutput> {
  switch (command.method) {
    case 'add':
      return { method: 'add', output: await board.add(command.input) };
    case 'update':
      return { method: 'update', output: await board.update(command.input) };
    case 'annotate':
      return { method: 'annotate', output: await board.annotate(command.input) };
    case 'snapshotFrame':
      return { method: 'snapshotFrame', output: await board.snapshotFrame(command.input) };
    default:
      return assertNever(command);
  }
}

function mapBoardError(
  requestId: string,
  method: BoardCommand['method'],
  error: unknown,
): BoardCommandError {
  if (isBoardApiError(error)) {
    const mapped = BOARD_API_ERROR_MAP[error.code];
    console.error('[board-bridge] board command failed', {
      requestId,
      method,
      boardCode: error.code,
      code: mapped.code,
    });
    return { code: mapped.code, message: mapped.message };
  }
  console.error('[board-bridge] board command failed', {
    requestId,
    method,
    code: 'internal',
    errorName: safeErrorName(error),
  });
  return { code: 'internal', message: INTERNAL_ERROR_MESSAGE };
}

async function executeBoardCommand(
  board: BoardApi,
  payload: BoardCommandPushPayload,
): Promise<BoardCommandResult> {
  try {
    const data = await dispatchBoardCommand(board, payload.command);
    return { ok: true, data };
  } catch (error) {
    return { ok: false, error: mapBoardError(payload.requestId, payload.command.method, error) };
  }
}

export class BoardCommandBridge {
  readonly #api: TutorApi | undefined;
  readonly #maxQueueSize: number;
  readonly #queue: BoardCommandPushPayload[] = [];
  #board: BoardApi | null = null;
  #unsubscribe: (() => void) | null = null;
  #connectionToken = 0;
  #activeRequestId: string | null = null;
  #running = false;

  constructor(api: TutorApi | undefined, options: BoardCommandBridgeOptions = {}) {
    const maxQueueSize = options.maxQueueSize ?? MAX_PENDING_BOARD_COMMANDS;
    if (!Number.isInteger(maxQueueSize) || maxQueueSize < 1) {
      throw new RangeError('maxQueueSize must be a positive integer');
    }
    this.#api = api;
    this.#maxQueueSize = maxQueueSize;
  }

  /** Subscribes to `board:command` and returns an idempotent unsubscribe function. */
  connect(): () => void {
    if (!this.#api) return () => undefined;
    this.#disconnect();
    const token = ++this.#connectionToken;
    const off = this.#api.on('board:command', (payload) => this.#enqueue(payload));
    this.#unsubscribe = off;
    return () => {
      if (this.#connectionToken !== token) return;
      this.#unsubscribe = null;
      off();
    };
  }

  /**
   * Attaches a ready `BoardApi` and flushes queued commands in arrival order.
   * Passing `null` detaches the board and replies with a typed `internal` error to any waiting
   * (not-yet-started) queued commands.
   */
  setBoard(board: BoardApi | null): void {
    if (board === null) {
      this.#board = null;
      this.#failQueue(BOARD_UNMOUNTED_MESSAGE);
      return;
    }
    this.#board = board;
    this.#pump();
  }

  /**
   * Unsubscribes from `board:command`, detaches the board, and replies with a typed `internal`
   * error to any waiting queued commands. May be re-connected later (e.g. React StrictMode).
   */
  dispose(): void {
    this.#disconnect();
    this.#board = null;
    this.#failQueue(BOARD_UNMOUNTED_MESSAGE);
  }

  #disconnect(): void {
    this.#connectionToken += 1;
    const off = this.#unsubscribe;
    this.#unsubscribe = null;
    off?.();
  }

  #enqueue(payload: BoardCommandPushPayload): void {
    if (
      this.#activeRequestId === payload.requestId ||
      this.#queue.some((entry) => entry.requestId === payload.requestId)
    ) {
      console.warn('[board-bridge] ignored duplicate active or queued requestId', {
        requestId: payload.requestId,
        method: payload.command.method,
      });
      return;
    }
    if (this.#queue.length >= this.#maxQueueSize) {
      console.error('[board-bridge] board command queue is full', {
        requestId: payload.requestId,
        method: payload.command.method,
        maxQueueSize: this.#maxQueueSize,
      });
      this.#reply(payload.requestId, {
        ok: false,
        error: { code: 'internal', message: QUEUE_FULL_MESSAGE },
      });
      return;
    }
    this.#queue.push(payload);
    this.#pump();
  }

  #failQueue(message: string): void {
    const dropped = this.#queue.splice(0);
    for (const entry of dropped) {
      console.warn('[board-bridge] dropped queued board command', {
        requestId: entry.requestId,
        method: entry.command.method,
      });
      this.#reply(entry.requestId, {
        ok: false,
        error: { code: 'internal', message },
      });
    }
  }

  #pump(): void {
    if (this.#running || !this.#board) return;
    const next = this.#queue.shift();
    if (!next) return;
    const board = this.#board;
    this.#running = true;
    this.#activeRequestId = next.requestId;
    void this.#runCommand(board, next);
  }

  async #runCommand(board: BoardApi, payload: BoardCommandPushPayload): Promise<void> {
    try {
      const result = await executeBoardCommand(board, payload);
      this.#activeRequestId = null;
      this.#reply(payload.requestId, result);
    } finally {
      this.#activeRequestId = null;
      this.#running = false;
      this.#pump();
    }
  }

  #reply(requestId: string, result: BoardCommandResult): void {
    if (!this.#api) return;
    let pending: Promise<BoardCommandResultResponse>;
    try {
      pending = this.#api.invoke('board:command-result', { requestId, result });
    } catch (error) {
      this.#logInvokeFailure(requestId, error);
      return;
    }
    void pending.then(
      (response) => {
        if (!response.accepted) {
          console.warn('[board-bridge] board:command-result was not accepted', { requestId });
        }
      },
      (error: unknown) => {
        this.#logInvokeFailure(requestId, error);
      },
    );
  }

  #logInvokeFailure(requestId: string, error: unknown): void {
    console.error('[board-bridge] failed to send board:command-result', {
      requestId,
      errorName: safeErrorName(error),
    });
  }
}
