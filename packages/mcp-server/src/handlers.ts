// Contract-driven MCP tool dispatcher.
//
// Responsibilities:
// 1. `call`: reject unknown or disabled tool names and validate raw input with
//    `@tutor/contracts` `parseToolInput` (zod, including refinements and strict rejection of
//    smuggled coordinates like `x`/`y`); on failure return a readable MCP error
//    (`path: message`) without calling the bridge. The MCP server itself uses `execute`,
//    because the SDK validates the same schema before the handler runs.
// 2. Proxy board tools (`board_add_*`, `board_annotate`) to the injected `BoardBridge`.
// 3. Proxy host tools (`lesson_set_micro_task`, `submit_verdict`) to the optional `HostToolBridge`.
// 4. Validate the returned output with `parseToolOutput` before returning it to the model.
// 5. Return a typed `not_implemented` error for remaining tools handled by later tasks.
//
// Transport, renderer, host and output-schema failures reach the model as fixed generic texts. The
// details go to stderr as codes and schema paths only: no messages that may quote task content.
import {
  MCP_TOOL_NAMES,
  isMcpToolName,
  parseToolInput,
  parseToolOutput,
  type BoardCommand,
  type BoardCommandResult,
  type McpToolInput,
  type McpToolName,
  type McpToolOutput,
} from '@tutor/contracts';
import { BoardBridgeError, type BoardBridge } from './bridge.js';
import {
  hostToolErrorResult,
  toolErrorResult,
  toolParseErrorResult,
  toolSuccessResult,
  type ToolCallResult,
} from './errors.js';
import {
  HostToolBridgeError,
  isHostToolName,
  parseHostToolError,
  type HostToolBridge,
  type HostToolName,
  type HostToolRequest,
  type HostToolResult,
} from './host-tools.js';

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

/** Tools that work in M1. `createMcpServer` shows the model only these by default. */
export const M1_TOOL_NAMES = [
  'board_add_frame',
  'board_add_text',
  'board_add_curve',
  'board_add_answer_frame',
  'lesson_set_micro_task',
  'submit_verdict',
] as const satisfies readonly McpToolName[];

export type M1ToolName = (typeof M1_TOOL_NAMES)[number];

const BOARD_BRIDGE_TIMEOUT_TEXT =
  'The board bridge timed out before answering; the board state is unknown and the element may ' +
  'already be on the board. Do not blindly repeat this call.';
const BOARD_TIMEOUT_TEXT =
  'The board command timed out in the app; the board state is unknown and the element may ' +
  'already be on the board. Do not blindly repeat this call.';
const HOST_BRIDGE_TIMEOUT_TEXT =
  'The host tool bridge timed out before answering; the lesson state is unknown and this call ' +
  'may already have been applied. Do not blindly repeat this call.';
const HOST_TIMEOUT_TEXT =
  'The host tool timed out in the app; the lesson state is unknown and this call may already ' +
  'have been applied. Do not blindly repeat this call.';

const BRIDGE_ERROR_TEXT: Readonly<Record<BoardBridgeError['code'], string>> = {
  bridge_timeout: BOARD_BRIDGE_TIMEOUT_TEXT,
  bridge_error: 'The board is not available.',
  bridge_disposed: 'The board connection was closed.',
};
const HOST_BRIDGE_ERROR_TEXT: Readonly<Record<HostToolBridgeError['code'], string>> = {
  bridge_timeout: HOST_BRIDGE_TIMEOUT_TEXT,
  bridge_error: 'The host tool channel is not available.',
  bridge_disposed: 'The host tool connection was closed.',
};
const BOARD_FAILED_TEXT = 'The board command failed.';
const BAD_OUTPUT_TEXT = 'The board returned an unexpected result.';
const HOST_NOT_AVAILABLE_TEXT = 'This host tool is not available on this server.';
const HOST_FAILED_TEXT = 'The host tool call failed.';
const HOST_BAD_OUTPUT_TEXT = 'The host tool returned an unexpected result.';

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

export const LEARNING_TOOL_NAMES = [
  'concepts_save',
  'plan_save',
  'learner_get_state',
  'learner_record_misconception',
  'review_items_save',
] as const satisfies readonly McpToolName[];

export type LearningToolName = (typeof LEARNING_TOOL_NAMES)[number];

/** The app supplies only the operations authorized for the student-initiated session. */
export type LearningTools = {
  [N in LearningToolName]?: (input: McpToolInput<N>) => Promise<McpToolOutput<N>>;
};

const learningNames: ReadonlySet<string> = new Set(LEARNING_TOOL_NAMES);

export function isLearningToolName(name: string): name is LearningToolName {
  return learningNames.has(name);
}

export interface ToolDispatcherOptions {
  learningTools?: LearningTools;
  bridge: BoardBridge;
  /** Optional bridge executing host tools (`lesson_set_micro_task`, `submit_verdict`). */
  hostToolBridge?: HostToolBridge;
  /** Optional subset of catalog tool names to enable. Defaults to the whole catalog. */
  tools?: readonly McpToolName[];
  /** Diagnostics sink. Defaults to stderr (stdout belongs to JSON-RPC). */
  logError?: (line: string) => void;
}

export interface ToolDispatcher {
  readonly toolNames: readonly McpToolName[];
  /** Validates `rawArgs` against the tool's input schema, then runs the tool. */
  call(name: string, rawArgs: unknown): Promise<ToolCallResult>;
  /** Runs an enabled tool with input already validated against its `inputSchema`. */
  execute(name: McpToolName, input: unknown): Promise<ToolCallResult>;
}

export function createToolDispatcher(options: ToolDispatcherOptions): ToolDispatcher {
  const toolNames = resolveToolNames(options.tools);
  const enabledTools: ReadonlySet<string> = new Set(toolNames);
  const logError =
    options.logError ?? ((line: string) => void process.stderr.write(`[tutor-mcp] ${line}\n`));

  async function runBoardTool(name: BoardToolName, input: unknown): Promise<ToolCallResult> {
    const method = name === 'board_annotate' ? 'annotate' : 'add';
    // The bridge validates the command again at the IPC boundary.
    const command = { method, input } as BoardCommand;

    let result: BoardCommandResult;
    try {
      result = await options.bridge.request(command);
    } catch (error: unknown) {
      if (error instanceof BoardBridgeError) {
        logError(`${name}: ${error.code} (request ${error.requestId ?? 'n/a'})`);
        return toolErrorResult(error.code, name, BRIDGE_ERROR_TEXT[error.code]);
      }
      logError(`${name}: bridge threw ${error instanceof Error ? error.name : typeof error}`);
      return toolErrorResult('bridge_error', name, BRIDGE_ERROR_TEXT.bridge_error);
    }

    if (!result.ok) {
      const { code, message } = result.error;
      logError(`${name}: board answered ${code}`);
      if (code === 'timeout') {
        return toolErrorResult('timeout', name, BOARD_TIMEOUT_TEXT);
      }
      // `internal` may carry exception text; the other codes are feedback about the request.
      return toolErrorResult(code, name, code === 'internal' ? BOARD_FAILED_TEXT : message);
    }

    if (result.data.method !== method) {
      logError(`${name}: invalid_output (method "${result.data.method}", expected "${method}")`);
      return toolErrorResult('invalid_output', name, BAD_OUTPUT_TEXT);
    }

    const parsedOutput = parseToolOutput(name, result.data.output);
    if (!parsedOutput.ok) {
      const paths = parsedOutput.error.issues.map((issue) => issue.path || '(root)').join(', ');
      logError(`${name}: invalid_output at ${paths}`);
      return toolErrorResult('invalid_output', name, BAD_OUTPUT_TEXT);
    }

    return toolSuccessResult(parsedOutput.data);
  }

  async function runHostTool(name: HostToolName, input: unknown): Promise<ToolCallResult> {
    const hostToolBridge = options.hostToolBridge;
    if (!hostToolBridge) {
      logError(`${name}: not_available (no hostToolBridge configured)`);
      return toolErrorResult('not_available', name, HOST_NOT_AVAILABLE_TEXT);
    }

    let request: HostToolRequest;
    if (name === 'lesson_set_micro_task') {
      const parsed = parseToolInput('lesson_set_micro_task', input);
      if (!parsed.ok) return toolParseErrorResult(parsed.error);
      request = { toolName: 'lesson_set_micro_task', input: parsed.data };
    } else {
      const parsed = parseToolInput('submit_verdict', input);
      if (!parsed.ok) return toolParseErrorResult(parsed.error);
      request = { toolName: 'submit_verdict', input: parsed.data };
    }

    let result: HostToolResult;
    try {
      result = await hostToolBridge.request(request);
    } catch (error: unknown) {
      if (error instanceof HostToolBridgeError) {
        logError(`${name}: ${error.code} (request ${error.requestId ?? 'n/a'})`);
        return toolErrorResult(error.code, name, HOST_BRIDGE_ERROR_TEXT[error.code]);
      }
      logError(`${name}: host bridge threw ${error instanceof Error ? error.name : typeof error}`);
      return toolErrorResult('internal', name, HOST_FAILED_TEXT);
    }

    if (typeof result !== 'object' || result === null || typeof result.ok !== 'boolean') {
      logError(`${name}: invalid_output (malformed host result)`);
      return toolErrorResult('invalid_output', name, HOST_BAD_OUTPUT_TEXT);
    }

    if (!result.ok) {
      const hostError = parseHostToolError(result.error);
      if (!hostError) {
        logError(`${name}: invalid_output (invalid host error)`);
        return toolErrorResult('invalid_output', name, HOST_BAD_OUTPUT_TEXT);
      }
      if (hostError.code === 'timeout') {
        logError(`${name}: host answered timeout`);
        return toolErrorResult('timeout', name, HOST_TIMEOUT_TEXT);
      }
      if (hostError.code === 'internal') {
        logError(`${name}: host answered internal`);
        return toolErrorResult('internal', name, HOST_FAILED_TEXT);
      }
      logError(`${name}: host answered ${hostError.code}`);
      return hostToolErrorResult(hostError.code, name, hostError.message);
    }

    const parsedOutput = parseToolOutput(name, result.output);
    if (!parsedOutput.ok) {
      const paths = parsedOutput.error.issues.map((issue) => issue.path || '(root)').join(', ');
      logError(`${name}: invalid_output at ${paths}`);
      return toolErrorResult('invalid_output', name, HOST_BAD_OUTPUT_TEXT);
    }

    return toolSuccessResult(parsedOutput.data);
  }

  async function runLearningTool<N extends LearningToolName>(
    name: N,
    input: unknown,
  ): Promise<ToolCallResult> {
    const parsed = parseToolInput(name, input);
    if (!parsed.ok) return toolParseErrorResult(parsed.error);
    const handler = options.learningTools?.[name];
    if (!handler) {
      return toolErrorResult(
        'not_available',
        name,
        'This learning tool is unavailable in this session.',
      );
    }

    try {
      const result = parseToolOutput(name, await handler(parsed.data));
      if (!result.ok) {
        logError(`${name}: invalid_output`);
        return toolErrorResult(
          'invalid_output',
          name,
          'The learning tool returned an unexpected result.',
        );
      }
      return toolSuccessResult(result.data);
    } catch {
      logError(`${name}: internal`);
      return toolErrorResult('internal', name, 'The learning tool call failed.');
    }
  }

  async function execute(name: McpToolName, input: unknown): Promise<ToolCallResult> {
    if (isBoardToolName(name)) {
      try {
        return await runBoardTool(name, input);
      } catch (error: unknown) {
        // E.g. a bridge that resolves with something that is not a result at all.
        logError(`${name}: failed with ${error instanceof Error ? error.name : typeof error}`);
        return toolErrorResult('bridge_error', name, BOARD_FAILED_TEXT);
      }
    }
    if (isHostToolName(name)) {
      try {
        return await runHostTool(name, input);
      } catch (error: unknown) {
        logError(`${name}: failed with ${error instanceof Error ? error.name : typeof error}`);
        return toolErrorResult('internal', name, HOST_FAILED_TEXT);
      }
    }
    if (isLearningToolName(name)) return runLearningTool(name, input);
    return toolErrorResult('not_implemented', name, notImplementedMessage(name));
  }

  return {
    toolNames,
    execute,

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

      const parsed = parseToolInput(name, rawArgs);
      if (!parsed.ok) return toolParseErrorResult(parsed.error);
      return execute(name, parsed.data);
    },
  };
}
