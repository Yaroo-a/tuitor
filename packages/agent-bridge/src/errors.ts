// Errors raised by agent-bridge while starting a session (spawn, initialize, session/new).
// Turn-level failures are not thrown: `AgentSession.prompt` resolves with a `PromptResult`
// whose `stopReason` says what happened, so the lesson can be saved and resumed.
import type { AuthStatus } from '@tutor/contracts';

export type AgentBridgeErrorKind =
  /** The CLI could not be started (not installed, not executable). */
  | 'spawn_failed'
  /** `initialize` or `session/new` did not answer in time. */
  | 'timeout'
  /** The agent needs a login (`-32000 Authentication required`). See `auth`. */
  | 'auth_required'
  /** The agent cannot run under our permission policy (no `default` mode, undeclared transport). */
  | 'policy_unsupported'
  /** The agent exited or answered with an unexpected JSON-RPC error. */
  | 'protocol';

export class AgentBridgeError extends Error {
  override readonly name = 'AgentBridgeError';
  readonly kind: AgentBridgeErrorKind;
  /** Present for `auth_required`: structured status for the onboarding UI. */
  readonly auth: AuthStatus | undefined;

  constructor(
    kind: AgentBridgeErrorKind,
    message: string,
    options?: { auth?: AuthStatus; cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.kind = kind;
    this.auth = options?.auth;
  }
}

/** JSON-RPC `{ code, message, data }` of an ACP error, if `error` looks like one. */
export function rpcErrorInfo(
  error: unknown,
): { code: number; message: string; data: unknown } | null {
  if (typeof error !== 'object' || error === null) return null;
  const e = error as { code?: unknown; message?: unknown; data?: unknown };
  if (typeof e.code !== 'number' || typeof e.message !== 'string') return null;
  return { code: e.code, message: e.message, data: e.data };
}
