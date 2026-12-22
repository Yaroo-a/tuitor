// @tutor/agent-bridge — ACP client for agent CLIs (agy acp, Claude Code adapter).
// Implements `AgentProvider` / `AgentSession` from `@tutor/contracts` (provider.ts).
// Tool identity extractors, the agent env allowlist and ACP error classification come from the
// contract (`TOOL_IDENTITY_EXTRACTORS`, `buildAgentEnv`, `classifyAcpError`).
export {
  detectCli,
  executableCandidates,
  isWindowsShim,
  resolveExecutable,
  type CliDetection,
  type DetectFs,
  type DetectOptions,
} from './detect.js';
export { agentEnv, normalizeParentEnv } from './env.js';
export { AgentBridgeError, type AgentBridgeErrorKind } from './errors.js';
export { mapQuotaStatus, mapSessionUpdate, SessionEventHub, sessionEventStream } from './events.js';
export {
  createToolAllowlistHandler,
  decidePermission,
  type PermissionContext,
  type PermissionOutcome,
} from './permission.js';
export {
  assertSupportedProvider,
  DEFAULT_PROVIDER_ID,
  resolveSessionPolicy,
  SUPPORTED_PROVIDER_IDS,
  type SessionPolicy,
  type SessionPolicyOverrides,
} from './profiles.js';
export { AcpAgentProvider, type AcpProviderOptions, type SessionNewRetry } from './provider.js';
export {
  createAgentProvider,
  selectedProviderId,
  type CreateProviderOptions,
  type ProviderConfigMap,
  type ProviderSelection,
} from './registry.js';
export { AcpAgentSession } from './session.js';
