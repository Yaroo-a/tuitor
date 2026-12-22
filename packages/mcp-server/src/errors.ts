// Result shapes and human-readable error formatting for MCP tool calls.
import type { BoardCommandError, ToolParseError } from '@tutor/contracts';

export type McpToolErrorCode =
  | ToolParseError['code']
  | BoardCommandError['code']
  | 'not_implemented'
  | 'not_available'
  | 'bridge_timeout'
  | 'bridge_error'
  | 'bridge_disposed';

/** MCP tool content block supported by `@tutor/mcp-server` (PNG images per ADR 0006). */
export type ToolCallContent =
  { type: 'text'; text: string } | { type: 'image'; mimeType: 'image/png'; data: string };

/** Structural subset of MCP `CallToolResult` returned by tool handlers. */
export type ToolCallResult =
  | {
      content: ToolCallContent[];
      structuredContent?: Record<string, unknown>;
      isError?: false;
    }
  | {
      content: ToolCallContent[];
      isError: true;
    };

/** Formats a contract parse error into a human-readable explanation with `path` + `message`. */
export function formatToolParseError(error: ToolParseError): string {
  const header = `[${error.code}] ${error.message}`;
  if (error.issues.length === 0) return header;
  const lines = error.issues.map((issue) => {
    const location = issue.path.length > 0 ? issue.path : '(root)';
    return `- ${location}: ${issue.message}`;
  });
  return `${header}\n${lines.join('\n')}`;
}

function buildToolErrorResult(code: string, tool: string, message: string): ToolCallResult {
  return {
    isError: true,
    content: [{ type: 'text', text: `[${code}] Tool "${tool}": ${message}` }],
  };
}

export function toolErrorResult(
  code: McpToolErrorCode,
  tool: string,
  message: string,
): ToolCallResult {
  return buildToolErrorResult(code, tool, message);
}

/** Formats a validated open-code host tool refusal as an MCP tool error. */
export function hostToolErrorResult(code: string, tool: string, message: string): ToolCallResult {
  return buildToolErrorResult(code, tool, message);
}

export function toolParseErrorResult(error: ToolParseError): ToolCallResult {
  return {
    isError: true,
    content: [{ type: 'text', text: formatToolParseError(error) }],
  };
}

export function toolSuccessResult(output: Record<string, unknown>): ToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(output) }],
    structuredContent: output,
  };
}
