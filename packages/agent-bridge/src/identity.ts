// Tool identity extraction, one extractor per provider (ADR 0002, «Відмінності провайдерів»).
//
// Permission decisions and `tool_call` events carry a structured `ToolIdentity`
// (`serverName` + `toolName`). Each agent puts the identity in a different field of the ACP
// `ToolCall`/`ToolCallUpdate`:
//
//   agy acp            title = "mcp(<server>/<tool>)"             (no structured name)
//   claude-agent-acp   _meta.claudeCode.toolName = "mcp__<server>__<tool>" (also `name`);
//                      `title` is display text and can echo model input, so it is ignored
//   codex-acp          not observed yet (no login in SPIKE-03): no extractor, always `null`
//
// An extractor parses exact forms only. Anything it cannot parse yields `null`, and a `null`
// identity is always denied. No substring matching over titles or JSON.
import { parseMcpPermissionIdentity, type ToolIdentity } from '@tutor/contracts';

/** Returns the MCP identity of an ACP tool call, or `null` when it is not an MCP tool. */
export type ToolIdentityExtractor = (toolCall: unknown) => ToolIdentity | null;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** `agy acp`: identity only from the exact `mcp(<server>/<tool>)` title. */
export const antigravityIdentity: ToolIdentityExtractor = (toolCall) => {
  const title = str(record(toolCall)?.title);
  return title === undefined ? null : parseMcpPermissionIdentity(title);
};

// Server slug without a double underscore (that is the separator), then the tool name.
const CLAUDE_MCP_NAME_RE =
  /^mcp__([a-z0-9](?:[a-z0-9-]|_(?!_)){0,63})__([a-z0-9][a-z0-9_-]{0,127})$/;

/** Parses Claude Code's `mcp__<server>__<tool>` tool name. */
export function parseClaudeMcpToolName(name: string): ToolIdentity | null {
  const match = CLAUDE_MCP_NAME_RE.exec(name);
  const serverName = match?.[1];
  const toolName = match?.[2];
  if (!serverName || !toolName || serverName.endsWith('_')) return null;
  return { serverName, toolName };
}

/**
 * `claude-agent-acp`: identity from `_meta.claudeCode.toolName`, else the ACP `name` field.
 * If both are present they must agree. The title is never used.
 */
export const claudeCodeIdentity: ToolIdentityExtractor = (toolCall) => {
  const tc = record(toolCall);
  if (!tc) return null;
  const metaName = str(record(record(tc._meta)?.claudeCode)?.toolName);
  const name = str(tc.name);
  if (metaName !== undefined && name !== undefined && metaName !== name) return null;
  const structured = metaName ?? name;
  return structured === undefined ? null : parseClaudeMcpToolName(structured);
};

/** For agents whose identity form is not verified yet: every tool call is denied. */
export const unknownIdentity: ToolIdentityExtractor = () => null;
