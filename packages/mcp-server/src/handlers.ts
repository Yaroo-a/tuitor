// Contract-driven MCP tool dispatcher.
//
// Responsibilities:
// 1. Reject unknown or disabled tool names without touching the bridge.
// 2. Validate raw input with `@tutor/contracts` `parseToolInput` (zod, including refinements and
//    strict rejection of smuggled coordinates like `x`/`y`); on failure return a readable MCP
//    error (`path: message`) without calling the bridge.
// 3. Proxy board tools (`board_add_*`, `board_annotate`) to the injected `BoardBridge`.
// 4. Validate the returned output with `parseToolOutput` before returning it to the model.
// 5. Return a typed `not_implemented` error for non-board tools handled by later tasks.
import {
  MCP_TOOL_NAMES,
  isMcpToolName,
  parseToolInput,
  parseToolOutput,
  type BoardCommand,
  type BoardCommandResult,
  type McpToolName,
  type ToolParseError,
} from '@tutor/contracts';
import { BoardBridgeError, type BoardBridge } from './bridge.js';
import {
  toolErrorResult,
  toolParseErrorResult,
  toolSuccessResult,
  type ToolCallResult,
} from './errors.js';

export const BOARD_TOOL_NAMES = [
  'board_add_frame',
  'board_add_text',
  'board_add_curve',
  'board_add_series',
  'board_add_slide',
  'board_add_image',
  'board_add_diagram',
  'board_annotate',
  'board_add_answer_frame',
] as const satisfies readonly McpToolName[];

export type BoardToolName = (typeof BOARD_TOOL_NAMES)[number];

const BOARD_TOOL_SET: ReadonlySet<string> = new Set(BOARD_TOOL_NAMES);

export function isBoardToolName(name: string): name is BoardToolName {
  return BOARD_TOOL_SET.has(name);
}

type PreparedBoardCommand =
  | {
      ok: true;
      command: BoardCommand;
      expectedMethod: 'add' | 'annotate';
    }
  | { ok: false; error: ToolParseError };

function prepareBoardCommand(name: BoardToolName, rawArgs: unknown): PreparedBoardCommand {
  switch (name) {
    case 'board_add_frame': {
      const parsed = parseToolInput(name, rawArgs);
      if (!parsed.ok) return parsed;
      return { ok: true, command: { method: 'add', input: parsed.data }, expectedMethod: 'add' };
    }
    case 'board_add_text': {
      const parsed = parseToolInput(name, rawArgs);
      if (!parsed.ok) return parsed;
      return { ok: true, command: { method: 'add', input: parsed.data }, expectedMethod: 'add' };
    }
    case 'board_add_curve': {
      const parsed = parseToolInput(name, rawArgs);
      if (!parsed.ok) return parsed;
      return { ok: true, command: { method: 'add', input: parsed.data }, expectedMethod: 'add' };
    }
    case 'board_add_series': {
      const parsed = parseToolInput(name, rawArgs);
      if (!parsed.ok) return parsed;
      return { ok: true, command: { method: 'add', input: parsed.data }, expectedMethod: 'add' };
    }
    case 'board_add_slide': {
      const parsed = parseToolInput(name, rawArgs);
      if (!parsed.ok) return parsed;
      return { ok: true, command: { method: 'add', input: parsed.data }, expectedMethod: 'add' };
    }
    case 'board_add_image': {
      const parsed = parseToolInput(name, rawArgs);
      if (!parsed.ok) return parsed;
      return { ok: true, command: { method: 'add', input: parsed.data }, expectedMethod: 'add' };
    }
    case 'board_add_diagram': {
      const parsed = parseToolInput(name, rawArgs);
      if (!parsed.ok) return parsed;
      return { ok: true, command: { method: 'add', input: parsed.data }, expectedMethod: 'add' };
    }
    case 'board_add_answer_frame': {
      const parsed = parseToolInput(name, rawArgs);
      if (!parsed.ok) return parsed;
      return { ok: true, command: { method: 'add', input: parsed.data }, expectedMethod: 'add' };
    }
    case 'board_annotate': {
      const parsed = parseToolInput(name, rawArgs);
      if (!parsed.ok) return parsed;
      return {
        ok: true,
        command: { method: 'annotate', input: parsed.data },
        expectedMethod: 'annotate',
      };
    }
  }
}

function notImplementedMessage(name: McpToolName): string {
  if (name === 'get_slide_image') {
    // Per ADR 0006, when implemented this tool must return the PNG bytes in an MCP ImageContent
    // block (`{ type: 'image', mimeType: 'image/png', data }`) and only metadata in
    // `structuredContent` validated against `GetSlideImageOutput`.
    return (
      'Tool "get_slide_image" is not implemented yet. ' +
      'When implemented (ADR 0006), it will return the PNG as an MCP ImageContent block and metadata in structuredContent.'
    );
  }
  return `Tool "${name}" is not implemented yet.`;
}

function resolveToolNames(tools: readonly McpToolName[] | undefined): readonly McpToolName[] {
  if (tools === undefined) return MCP_TOOL_NAMES;
  const seen = new Set<McpToolName>();
  for (const name of tools) {
    if (!isMcpToolName(name)) {
      throw new TypeError(`Unknown MCP tool in configuration: "${String(name)}"`);
    }
    seen.add(name);
  }
  return [...seen];
}

export interface ToolDispatcherOptions {
  bridge: BoardBridge;
  /** Optional subset of catalog tool names to enable. Defaults to all `MCP_TOOL_NAMES`. */
  tools?: readonly McpToolName[];
}

export interface ToolDispatcher {
  readonly toolNames: readonly McpToolName[];
  call(name: string, rawArgs: unknown): Promise<ToolCallResult>;
}

export function createToolDispatcher(options: ToolDispatcherOptions): ToolDispatcher {
  const toolNames = resolveToolNames(options.tools);
  const enabledTools: ReadonlySet<string> = new Set(toolNames);

  return {
    toolNames,

    async call(name: string, rawArgs: unknown): Promise<ToolCallResult> {
      if (!isMcpToolName(name)) {
        const unknown = parseToolInput(name, rawArgs);
        if (!unknown.ok) return toolParseErrorResult(unknown.error);
        return toolErrorResult('unknown_tool', name, `Unknown MCP tool "${name}".`);
      }

      if (!enabledTools.has(name)) {
        return toolErrorResult(
          'unknown_tool',
          name,
          `Tool "${name}" is not enabled on this server.`,
        );
      }

      if (!isBoardToolName(name)) {
        const parsed = parseToolInput(name, rawArgs);
        if (!parsed.ok) return toolParseErrorResult(parsed.error);
        return toolErrorResult('not_implemented', name, notImplementedMessage(name));
      }

      const prepared = prepareBoardCommand(name, rawArgs);
      if (!prepared.ok) {
        return toolParseErrorResult(prepared.error);
      }

      let result: BoardCommandResult;
      try {
        result = await options.bridge.request(prepared.command);
      } catch (error: unknown) {
        if (error instanceof BoardBridgeError) {
          return toolErrorResult(error.code, name, error.message);
        }
        const detail = error instanceof Error ? error.message : String(error);
        return toolErrorResult('bridge_error', name, detail);
      }

      if (!result.ok) {
        return toolErrorResult(result.error.code, name, result.error.message);
      }

      if (result.data.method !== prepared.expectedMethod) {
        return toolErrorResult(
          'invalid_output',
          name,
          `Expected board command output method "${prepared.expectedMethod}", got "${result.data.method}".`,
        );
      }

      const parsedOutput = parseToolOutput(name, result.data.output);
      if (!parsedOutput.ok) {
        return toolParseErrorResult(parsedOutput.error);
      }

      return toolSuccessResult(parsedOutput.data);
    },
  };
}
