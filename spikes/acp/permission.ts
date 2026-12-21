// SPIKE-03: permission policy by tool identity.
//
// The agent asks `session/request_permission` with a ToolCallUpdate. We allow a call only
// when its identity is exactly (our MCP server, one of our tools). A substring search over
// the whole JSON is not enough: a foreign tool whose title, input or description merely
// mentions our server name would pass.
//
// Where each agent puts the identity (observed in SPIKE-02/03 wire logs):
//   agy acp                 title  = "mcp(<server>/<tool>)"   (model-side name mcp_<server>_<tool>)
//   claude-agent-acp        _meta.claudeCode.toolName = name = "mcp__<server>__<tool>"
//                           (title is display text "<server>: <tool>", not used)
//   codex-acp               not observed yet (no login); falls back to title forms below
// Anything else is not ours and gets rejected.

export interface ToolIdentity {
  server: string;
  tool: string;
}

/** Exact names under which agents present tool `tool` of MCP server `server`. */
export function identityNames({ server, tool }: ToolIdentity): string[] {
  return [
    `mcp__${server}__${tool}`, // Claude Code
    `mcp_${server}_${tool}`, // agy (model-side)
    `mcp(${server}/${tool})`, // agy (permission title)
    `${server}/${tool}`,
    `${server}.${tool}`,
    `${server}__${tool}`,
  ];
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** Candidate identity strings from the structured fields of a permission ToolCallUpdate. */
export function identityCandidates(toolCall: unknown): string[] {
  if (typeof toolCall !== 'object' || toolCall === null) return [];
  const tc = toolCall as Record<string, unknown>;
  // Structured names first. When an agent gives one, the title is ignored: a title can be
  // derived from model input (Claude titles a Bash call with its command text).
  const structured: string[] = [];
  const meta = tc._meta;
  if (typeof meta === 'object' && meta !== null) {
    const claude = (meta as Record<string, unknown>).claudeCode;
    if (typeof claude === 'object' && claude !== null) {
      const toolName = str((claude as Record<string, unknown>).toolName);
      if (toolName) structured.push(toolName);
    }
  }
  // Claude's adapter also sets a top-level `name` (outside the ACP schema).
  const name = str(tc.name);
  if (name) structured.push(name);
  if (structured.length > 0) return structured;
  const title = str(tc.title);
  return title ? [title.trim()] : [];
}

/** True only if some identity field equals one of our exact tool names. */
export function isOurTool(toolCall: unknown, ours: ToolIdentity[]): boolean {
  const allowed = new Set(ours.flatMap(identityNames));
  return identityCandidates(toolCall).some((c) => allowed.has(c));
}
