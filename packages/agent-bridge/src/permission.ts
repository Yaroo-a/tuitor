// Permission policy: the agent asks `session/request_permission` before every tool call (we
// keep the session in ACP mode `default`). We answer `allow_once` only for an exact tool of
// our own MCP server; everything else gets `reject_once`. `allow_always` is never chosen, so
// the agent keeps asking on every call (ADR 0002).
import {
  decideToolPermission,
  MCP_TOOL_NAMES,
  PermissionRequest,
  type PermissionDecision,
  type PermissionHandler,
  type ToolIdentity,
} from '@tutor/contracts';
import type * as acp from '@agentclientprotocol/sdk/unstable';
import type { ToolIdentityExtractor } from './identity.js';

const MAX_TITLE_CHARS = 500;

/**
 * Host-side handler that allows exactly the tools in `tools` of MCP server `serverName`
 * (by default the whole catalog from `packages/contracts/src/mcp.ts`) and denies the rest.
 */
export function createToolAllowlistHandler(
  serverName: string,
  tools: Iterable<string> = MCP_TOOL_NAMES,
): PermissionHandler {
  const allowed: ReadonlySet<string> = new Set(tools);
  return (request) => Promise.resolve(decideToolPermission(request, serverName, allowed));
}

export interface PermissionContext {
  readonly extractIdentity: ToolIdentityExtractor;
  readonly handler: PermissionHandler;
  /** Names of the MCP servers this session passed in `session/new`. */
  readonly mcpServerNames: ReadonlySet<string>;
  readonly requestId: string;
}

export interface PermissionOutcome {
  readonly response: acp.RequestPermissionResponse;
  readonly decision: PermissionDecision;
  readonly identity: ToolIdentity | null;
}

function cancelled(identity: ToolIdentity | null): PermissionOutcome {
  return { response: { outcome: { outcome: 'cancelled' } }, decision: 'deny', identity };
}

/**
 * Decides an ACP permission request. Allow needs all of: a parsed identity, a server we
 * started in this session, the host handler's `allow`, and an `allow_once` option.
 * A handler that throws counts as `deny`.
 */
export async function decidePermission(
  params: acp.RequestPermissionRequest,
  ctx: PermissionContext,
): Promise<PermissionOutcome> {
  const allowOnce = params.options.find((o) => o.kind === 'allow_once');
  const rejectOnce = params.options.find((o) => o.kind === 'reject_once');
  const identity = ctx.extractIdentity(params.toolCall);

  const deny = (): PermissionOutcome =>
    rejectOnce
      ? {
          response: { outcome: { outcome: 'selected', optionId: rejectOnce.optionId } },
          decision: 'deny',
          identity,
        }
      : cancelled(identity);

  const options: PermissionDecision[] = [];
  if (allowOnce) options.push('allow');
  if (rejectOnce) options.push('deny');
  if (options.length === 0) return cancelled(identity);
  if (!identity || !ctx.mcpServerNames.has(identity.serverName) || !allowOnce) return deny();

  const title = params.toolCall.title ?? undefined;
  const parsed = PermissionRequest.safeParse({
    requestId: ctx.requestId.slice(0, 128),
    identity,
    ...(title === undefined ? {} : { title: title.slice(0, MAX_TITLE_CHARS) }),
    options,
  });
  if (!parsed.success) return deny();

  let decision: PermissionDecision;
  try {
    decision = await ctx.handler(parsed.data);
  } catch {
    return deny();
  }
  if (decision !== 'allow') return deny();
  return {
    response: { outcome: { outcome: 'selected', optionId: allowOnce.optionId } },
    decision: 'allow',
    identity,
  };
}
