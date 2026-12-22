// Errors raised by agent-bridge while choosing a provider or starting a session (CLI lookup,
// spawn, initialize, session/new). Turn-level failures are not thrown: `AgentSession.prompt`
// resolves with a `PromptResult` whose `stopReason` says what happened, so the lesson can be
// saved and resumed.
import type { AuthStatus, ProviderId } from '@tutor/contracts';

export type AgentBridgeErrorKind =
  /** The provider's CLI (or Claude's ACP adapter entry) is not installed / not found. */
  | 'cli_missing'
  /**
   * On Windows, the resolved CLI is a `.cmd`/`.bat` shim that cannot run with `shell: false`.
   * Config must point to a real `.exe` binary or `node <adapterEntry>`.
   */
  | 'cli_unsupported_shim'
  /** The provider exists in the contract but is not supported in this milestone (codex in M1). */
  | 'unsupported_provider'
  /** Provider config is missing, malformed, or weakens the provider's permission policy. */
  | 'config_invalid'
  /** The CLI was found but could not be started (permissions, ...). */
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
  /** Provider the error is about, when known. */
  readonly providerId: ProviderId | undefined;

  constructor(
    kind: AgentBridgeErrorKind,
    message: string,
    options?: { auth?: AuthStatus; providerId?: ProviderId; cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.kind = kind;
    this.auth = options?.auth;
    this.providerId = options?.providerId;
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
