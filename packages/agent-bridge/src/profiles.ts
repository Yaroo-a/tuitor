// Per-provider session policy: which ACP mode the permission policy needs, whether the agent
// must report its modes, isolation `_meta` for `session/new`, the reasoning-effort option and
// how tool identity is read. Built-in values come from the contract (`PROVIDER_SESSION_DEFAULTS`,
// `TOOL_IDENTITY_EXTRACTORS`, SPIKE-02/03); config and spawn options may only tighten them.
//
// Fail closed (ADR 0009): a field missing from config takes the provider default, so a Claude
// session without explicit settings is still switched from `auto` to `default` (or does not
// start). An override that would weaken the default (drop the required mode, skip the mode
// report, send another provider's `_meta`) is a config error.
import { isDeepStrictEqual } from 'node:util';
import {
  PROVIDER_SESSION_DEFAULTS,
  TOOL_IDENTITY_EXTRACTORS,
  type ProviderCapabilities,
  type ProviderId,
  type RequiredSessionMode,
  type SessionMeta,
  type ToolIdentityExtractor,
} from '@tutor/contracts';
import { AgentBridgeError } from './errors.js';

/** Providers supported in M1. `codex` is in the contract, but its adapter is not verified. */
export const SUPPORTED_PROVIDER_IDS: readonly ProviderId[] = ['antigravity', 'claude-code'];

/** Default provider when app config does not choose one (ADR 0002: `agy acp`). */
export const DEFAULT_PROVIDER_ID: ProviderId = 'antigravity';

/** Throws `unsupported_provider` for providers that cannot be used in this milestone. */
export function assertSupportedProvider(id: ProviderId): void {
  if (SUPPORTED_PROVIDER_IDS.includes(id)) return;
  throw new AgentBridgeError(
    'unsupported_provider',
    `Provider "${id}" is not supported in this version yet. Choose ${SUPPORTED_PROVIDER_IDS.map((p) => `"${p}"`).join(' or ')} in the provider settings.`,
    { providerId: id },
  );
}

export interface SessionPolicy {
  readonly id: ProviderId;
  /** Capabilities known before spawning; refined from `initialize` for a live session. */
  readonly capabilities: ProviderCapabilities;
  readonly extractIdentity: ToolIdentityExtractor;
  /**
   * The ACP session mode our permission policy needs (`default`: the agent asks before every
   * tool call). If the agent reports another current mode, the client switches; if it cannot,
   * the session fails closed. `null`: the client leaves modes alone.
   */
  readonly requiredMode: RequiredSessionMode;
  /** If true, a `session/new` without a mode report fails closed (Claude starts in `auto`). */
  readonly requireModeReport: boolean;
  /** `_meta` for `session/new` (isolation from the user's own agent setup). */
  readonly sessionMeta: SessionMeta | undefined;
  /** `session/set_config_option` id that sets reasoning effort, if the agent has one. */
  readonly effortConfigId: string | undefined;
}

/** Optional overrides, in the shape of `ProviderConfig` / `SpawnSessionOptions`. */
export interface SessionPolicyOverrides {
  readonly requiredMode?: RequiredSessionMode | undefined;
  readonly requireModeReport?: boolean | undefined;
  readonly sessionMeta?: SessionMeta | undefined;
}

/**
 * Resolves the session policy of `id`: later override layers win over earlier ones, every
 * missing field falls back to `PROVIDER_SESSION_DEFAULTS[id]`. Throws `config_invalid` when an
 * override weakens the provider default.
 */
export function resolveSessionPolicy(
  id: ProviderId,
  ...layers: readonly (SessionPolicyOverrides | undefined)[]
): SessionPolicy {
  const defaults = PROVIDER_SESSION_DEFAULTS[id];
  let requiredMode = defaults.requiredMode;
  let requireModeReport = defaults.requireModeReport;
  let sessionMeta = defaults.sessionMeta;
  for (const layer of layers) {
    if (!layer) continue;
    if (layer.requiredMode !== undefined) requiredMode = layer.requiredMode;
    if (layer.requireModeReport !== undefined) requireModeReport = layer.requireModeReport;
    if (layer.sessionMeta !== undefined) sessionMeta = layer.sessionMeta;
  }

  const invalid = (message: string): never => {
    throw new AgentBridgeError('config_invalid', `${id}: ${message}`, { providerId: id });
  };
  if (defaults.requiredMode !== null && requiredMode !== defaults.requiredMode) {
    invalid(`requiredMode must stay "${defaults.requiredMode}" (permission policy)`);
  }
  if (defaults.requireModeReport && !requireModeReport) {
    invalid('requireModeReport cannot be disabled (the agent starts outside "default")');
  }
  if (sessionMeta !== undefined && defaults.sessionMeta === undefined) {
    invalid('sessionMeta is not supported by this provider');
  }
  if (defaults.sessionMeta !== undefined && !isDeepStrictEqual(sessionMeta, defaults.sessionMeta)) {
    invalid('sessionMeta must match the provider isolation defaults (CLAUDE_CODE_ISOLATION_META)');
  }

  return {
    id,
    capabilities: defaults.capabilities,
    extractIdentity: TOOL_IDENTITY_EXTRACTORS[id],
    requiredMode,
    requireModeReport,
    sessionMeta,
    effortConfigId: defaults.effortConfigId,
  };
}
