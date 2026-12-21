// Per-provider behaviour that is not in the command config: how to read tool identity,
// which ACP session mode the permission policy needs, isolation `_meta` for `session/new`,
// the reasoning-effort config option. Values come from SPIKE-02/03 (ADR 0002).
//
// TODO(CONTRACT-06): `requiredMode` and the typed `sessionMeta` (`_meta.claudeCode.options`)
// move into `packages/contracts/src/provider.ts`; until then they live here behind
// `ProviderProfile`, and the rest of agent-bridge only reads them through this interface.
import type { ProviderCapabilities, ProviderId } from '@tutor/contracts';
import {
  antigravityIdentity,
  claudeCodeIdentity,
  unknownIdentity,
  type ToolIdentityExtractor,
} from './identity.js';

/** JSON object sent as `_meta` of `session/new`. */
export type SessionMeta = Readonly<Record<string, unknown>>;

export interface ProviderProfile {
  readonly id: ProviderId;
  /** Capabilities known before spawning; refined from `initialize` for a live session. */
  readonly capabilities: ProviderCapabilities;
  readonly extractIdentity: ToolIdentityExtractor;
  /**
   * The ACP session mode our permission policy needs (`default`: the agent asks before every
   * tool call). If the agent reports another current mode, the client switches; if it cannot,
   * the session fails closed. `null`: the client leaves modes alone.
   */
  readonly requiredMode: 'default' | null;
  /**
   * If true, the agent must report its modes in `session/new`; a session without a mode report
   * fails closed. Claude's adapter starts in `auto` (its own classifier approves tools).
   */
  readonly requireModeReport: boolean;
  /** `_meta` for `session/new` (isolation from the user's own agent setup). */
  readonly sessionMeta?: SessionMeta;
  /** `session/set_config_option` id that sets reasoning effort, if the agent has one. */
  readonly effortConfigId?: string;
}

/**
 * Claude Code adapter options that keep the user's own Claude Code setup out of the tutor
 * session (ADR 0002): no settings.json/CLAUDE.md/plugins, no MCP servers but ours, no
 * built-in tools (Bash, Read, Edit, ...), no skills, no transcript in `~/.claude/projects`.
 */
export const CLAUDE_CODE_ISOLATION_META: SessionMeta = {
  claudeCode: {
    options: {
      settingSources: [],
      strictMcpConfig: true,
      tools: [],
      skills: [],
      persistSession: false,
    },
  },
};

export const PROVIDER_PROFILES: Readonly<Record<ProviderId, ProviderProfile>> = {
  antigravity: {
    id: 'antigravity',
    capabilities: {
      imagePrompts: true,
      embeddedContext: true,
      mcp: { stdio: true, http: false },
      usageReporting: true,
      quotaStatus: false,
      thoughtLevel: true,
    },
    extractIdentity: antigravityIdentity,
    requiredMode: 'default',
    requireModeReport: false,
    effortConfigId: 'thought_level',
  },
  'claude-code': {
    id: 'claude-code',
    capabilities: {
      imagePrompts: true,
      mcp: { stdio: true, http: true },
      usageReporting: true,
      quotaStatus: true,
      thoughtLevel: true,
    },
    extractIdentity: claudeCodeIdentity,
    requiredMode: 'default',
    requireModeReport: true,
    sessionMeta: CLAUDE_CODE_ISOLATION_META,
    effortConfigId: 'effort',
  },
  codex: {
    // Smoke only in SPIKE-03 (no login): identity form unknown, so every tool call is denied
    // until AGENT-08 verifies it.
    id: 'codex',
    capabilities: {
      imagePrompts: true,
      mcp: { stdio: true, http: true },
      usageReporting: false,
      quotaStatus: false,
      thoughtLevel: false,
    },
    extractIdentity: unknownIdentity,
    // Its modes are not mapped yet; the command preset starts it read-only via env.
    requiredMode: null,
    requireModeReport: false,
  },
};
