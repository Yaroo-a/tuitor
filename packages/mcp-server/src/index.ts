// @tutor/mcp-server — agent-bridge: MCP server skeleton and renderer board bridge (AGENT-03).
export {
  BoardBridgeError,
  createPendingBoardBridge,
  createUnconfiguredBoardBridge,
  DEFAULT_BOARD_BRIDGE_TIMEOUT_MS,
  type BoardBridge,
  type BoardBridgeErrorCode,
  type BoardCommandTransport,
  type PendingBoardBridge,
  type PendingBoardBridgeOptions,
} from './bridge.js';
export {
  formatToolParseError,
  toolErrorResult,
  toolParseErrorResult,
  toolSuccessResult,
  type McpToolErrorCode,
  type ToolCallContent,
  type ToolCallResult,
} from './errors.js';
export {
  BOARD_TOOL_NAMES,
  createToolDispatcher,
  isBoardToolName,
  type BoardToolName,
  type ToolDispatcher,
  type ToolDispatcherOptions,
} from './handlers.js';
export {
  createMcpServer,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  type CreateMcpServerOptions,
} from './server.js';
export { startStdioServer, type StartStdioServerOptions } from './stdio.js';
