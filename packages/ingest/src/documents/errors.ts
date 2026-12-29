export type DocumentErrorCode =
  | 'not_found'
  | 'unsupported_type'
  | 'empty_file'
  | 'file_too_large'
  | 'too_many_pages'
  | 'unpacked_too_large'
  | 'text_too_large'
  | 'encrypted'
  | 'corrupted'
  /** The reader or the file could not be opened: says nothing about the content. */
  | 'unavailable'
  | 'timeout'
  | 'cancelled'
  | 'out_of_memory'
  | 'output_failed'
  | 'invalid_options';

/** Every expected failure of `processDocument`. Messages carry no file content. */
export class DocumentError extends Error {
  override readonly name = 'DocumentError';

  constructor(
    readonly code: DocumentErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DocumentError('cancelled', 'processing was cancelled');
}
