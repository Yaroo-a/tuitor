// Typed errors of the board facade. The MCP server / IPC layer maps `code` to a tool error the
// model can act on (e.g. "unsupported_primitive" → do not retry with the same primitive).

export const BOARD_API_ERROR_CODES = [
  /** Input failed the contract schema (zod issues in `details`). */
  'invalid_input',
  /** Valid contract primitive that this board version does not render yet (kind in `details`). */
  'unsupported_primitive',
  /** Referenced element does not exist or is not of the expected kind. */
  'not_found',
  /** `update` tried to change the kind of an element. */
  'kind_mismatch',
  /** The operation conflicts with the board state (e.g. a second answer frame for a frame). */
  'conflict',
  /** The board is not mounted yet. */
  'not_ready',
  /** Rendering or export failed. */
  'render_failed',
  /** Curve id is not present in the curve catalogue. */
  'unknown_curve',
] as const;
export type BoardApiErrorCode = (typeof BOARD_API_ERROR_CODES)[number];

export class BoardApiError extends Error {
  override readonly name = 'BoardApiError';
  constructor(
    readonly code: BoardApiErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const isBoardApiError = (e: unknown): e is BoardApiError => e instanceof BoardApiError;
