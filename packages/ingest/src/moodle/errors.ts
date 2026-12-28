export type MoodleErrorCode =
  | 'invalid_token'
  | 'services_disabled'
  | 'access_denied'
  | 'not_found'
  | 'maintenance'
  | 'rate_limited'
  | 'offline'
  | 'timeout'
  | 'cancelled'
  | 'server_error'
  | 'rejected'
  | 'bad_response'
  | 'too_large'
  | 'blocked_url'
  | 'blocked_redirect'
  | 'forbidden_function'
  | 'output_failed'
  | 'invalid_options';

const MESSAGES: Record<MoodleErrorCode, string> = {
  invalid_token: 'Moodle no longer accepts the token; the student has to sign in again',
  services_disabled: 'the site has no Moodle mobile web services, or they are switched off',
  access_denied: 'Moodle denies access to this account or course',
  not_found: 'Moodle has no such course or file',
  maintenance: 'the Moodle site is under maintenance or temporarily unavailable',
  rate_limited: 'Moodle asks to slow down',
  offline: 'the Moodle site cannot be reached',
  timeout: 'the Moodle site did not answer in time',
  cancelled: 'the Moodle request was cancelled',
  server_error: 'the Moodle server failed',
  rejected: 'Moodle rejected the request',
  bad_response: 'the reply is not what Moodle sends',
  too_large: 'the reply or file is larger than allowed',
  blocked_url: 'the file address is outside the configured Moodle site',
  blocked_redirect: 'the site redirects to another address; the token was not sent there',
  forbidden_function: 'the web service function is not on the read-only list',
  output_failed: 'the file could not be written',
  invalid_options: 'invalid options for the Moodle client',
};

/**
 * The only error of the Moodle client. The message is a fixed text for the code: no URL, no server
 * text, no `cause`, so neither the token nor student data can leak through it.
 *
 * `invalid_token` is the one that needs a new sign-in (`needs_login`, `moodle_relogin_required`).
 */
export class MoodleError extends Error {
  override readonly name = 'MoodleError';

  constructor(
    readonly code: MoodleErrorCode,
    details: { serverCode?: string | undefined; retryAfterMs?: number | undefined } = {},
  ) {
    super(MESSAGES[code]);
    this.serverCode = details.serverCode;
    this.retryAfterMs = details.retryAfterMs;
  }

  /** Moodle's own `errorcode`, when it looks like one. */
  readonly serverCode: string | undefined;
  /** How long the server asked to wait. */
  readonly retryAfterMs: number | undefined;
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new MoodleError('cancelled');
}
