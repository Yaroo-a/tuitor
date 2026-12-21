// @tutor/agent-bridge — ACP client for agent CLIs (agy acp, Claude Code, Codex adapters).
// Implements `AgentProvider` / `AgentSession` from `@tutor/contracts` (provider.ts).
export { AgentBridgeError, type AgentBridgeErrorKind } from './errors.js';
export { buildAgentEnv, isAllowedAgentEnvName } from './env.js';
export { mapSessionUpdate, SessionEventHub, sessionEventStream } from './events.js';
export {
  antigravityIdentity,
  claudeCodeIdentity,
  parseClaudeMcpToolName,
  unknownIdentity,
  type ToolIdentityExtractor,
} from './identity.js';
export {
  createToolAllowlistHandler,
  decidePermission,
  type PermissionContext,
  type PermissionOutcome,
} from './permission.js';
export {
  CLAUDE_CODE_ISOLATION_META,
  PROVIDER_PROFILES,
  type ProviderProfile,
  type SessionMeta,
} from './profiles.js';
export { AcpAgentProvider, type AcpProviderOptions, type SessionNewRetry } from './provider.js';
export { AcpAgentSession } from './session.js';
