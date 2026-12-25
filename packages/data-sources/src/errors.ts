export type DataSourceErrorCode =
  | 'invalid_request'
  | 'unknown_series'
  | 'ambiguous_series'
  | 'unsupported_country'
  | 'unsupported_source'
  | 'needs_api_key'
  | 'invalid_api_key'
  | 'no_data'
  | 'not_found'
  | 'rate_limited'
  | 'offline'
  | 'timeout'
  | 'aborted'
  | 'upstream_error'
  | 'bad_response'
  | 'blocked_url'
  | 'too_large';

/**
 * The only error this package throws. Messages are written here and never include a request URL
 * or an upstream body, so an API key cannot leak through them. No `cause` is attached either.
 */
export class DataSourceError extends Error {
  override readonly name = 'DataSourceError';

  constructor(
    readonly code: DataSourceErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Failures after which an expired cache entry is still worth showing. */
export function allowsStaleFallback(error: unknown): boolean {
  if (!(error instanceof DataSourceError)) return false;
  return (
    error.code === 'offline' ||
    error.code === 'timeout' ||
    error.code === 'rate_limited' ||
    error.code === 'upstream_error' ||
    error.code === 'bad_response'
  );
}
