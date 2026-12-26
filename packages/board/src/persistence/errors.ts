// Typed errors of saving and restoring a board (BOARD-12). Kept apart from `BoardApiError`: those
// codes are mapped to tool errors for the model, these ones are for the host application.

export const BOARD_SAVE_ERROR_CODES = [
  /** Not a board save, truncated JSON, or data that does not fit the format. */
  'corrupt',
  /** Written by a newer version of the application (version in `details`). */
  'unsupported_version',
  /** Valid save with tutor content this board cannot render (unknown primitive or curve). */
  'unsupported_content',
  /** Excalidraw does not hold the board: starting, being restored, or unmounted. */
  'not_ready',
  /** Beyond the limits of the format (see `MAX_SAVE_LENGTH`). */
  'too_large',
] as const;
export type BoardSaveErrorCode = (typeof BOARD_SAVE_ERROR_CODES)[number];

export class BoardSaveError extends Error {
  override readonly name = 'BoardSaveError';
  constructor(
    readonly code: BoardSaveErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const isBoardSaveError = (e: unknown): e is BoardSaveError => e instanceof BoardSaveError;
