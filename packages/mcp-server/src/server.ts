// Factory for the `@tutor/mcp-server` instance backed by `@modelcontextprotocol/server` v2
// (ADR 0002). Registers tools directly from the `@tutor/contracts` catalog so schemas and
// descriptions have a single source of truth.
import { McpServer } from '@modelcontextprotocol/server';
import { mcpTools, type McpToolName } from '@tutor/contracts';
import type { BoardBridge } from './bridge.js';
import {
  createToolDispatcher,
  LEARNING_TOOL_NAMES,
  M1_TOOL_NAMES,
  type LearningTools,
} from './handlers.js';
import type { HostToolBridge } from './host-tools.js';

export const MCP_SERVER_NAME = 'tutor';
export const MCP_SERVER_VERSION = '0.0.0';

export interface CreateMcpServerOptions {
  /** Transport-agnostic bridge proxying board commands to the renderer `<Board/>`. */
  bridge: BoardBridge;
  /** Optional bridge executing host tools (`lesson_set_micro_task`, `submit_verdict`). */
  hostToolBridge?: HostToolBridge;
  learningTools?: LearningTools;
  /** Defaults to M1 plus the learning handlers supplied for this session. */
  tools?: readonly McpToolName[];
  /** MCP server name announced during `initialize`. Defaults to `'tutor'`. */
  name?: string;
  /** MCP server version announced during `initialize`. Defaults to `'0.0.0'`. */
  version?: string;
  /** Diagnostics sink. Defaults to stderr. Never receives task content. */
  logError?: (line: string) => void;
}

/**
 * Builds an `McpServer` registering every selected tool from `@tutor/contracts`'s `mcpTools`
 * catalog with its zod input/output schemas (exported as JSON Schema on `tools/list`) and
 * contract description.
 */
export function createMcpServer(options: CreateMcpServerOptions): McpServer {
  const dispatcher = createToolDispatcher({
    bridge: options.bridge,
    hostToolBridge: options.hostToolBridge,
    learningTools: options.learningTools,
    tools: options.tools ?? [
      ...M1_TOOL_NAMES,
      ...LEARNING_TOOL_NAMES.filter((name) => options.learningTools?.[name]),
    ],
    logError: options.logError,
  });

  const server = new McpServer({
    name: options.name ?? MCP_SERVER_NAME,
    version: options.version ?? MCP_SERVER_VERSION,
  });

  for (const name of dispatcher.toolNames) {
    const def = mcpTools[name];
    server.registerTool(
      name,
      {
        description: def.description,
        inputSchema: def.inputSchema,
        outputSchema: def.outputSchema,
      },
      // The SDK has already validated `input` against `def.inputSchema`.
      (input: unknown) => dispatcher.execute(name, input),
    );
  }

  return server;
}
