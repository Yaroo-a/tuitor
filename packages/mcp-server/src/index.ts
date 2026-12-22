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
  hostToolErrorResult,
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
  M1_TOOL_NAMES,
  type BoardToolName,
  type M1ToolName,
  type ToolDispatcher,
  type ToolDispatcherOptions,
} from './handlers.js';
export {
  createPendingHostToolBridge,
  DEFAULT_HOST_TOOL_BRIDGE_TIMEOUT_MS,
  HOST_TOOL_ERROR_CODE_RE,
  HOST_TOOL_NAMES,
  HostToolBridgeError,
  isHostToolName,
  isValidHostToolErrorCode,
  MAX_HOST_TOOL_ERROR_CODE_CHARS,
  MAX_HOST_TOOL_ERROR_MESSAGE_CHARS,
  parseHostToolError,
  type HostToolBridge,
  type HostToolBridgeErrorCode,
  type HostToolError,
  type HostToolName,
  type HostToolPushPayload,
  type HostToolRequest,
  type HostToolRequestFor,
  type HostToolResult,
  type HostToolResultFor,
  type HostToolResultResponse,
  type HostToolTransport,
  type PendingHostToolBridge,
  type PendingHostToolBridgeOptions,
} from './host-tools.js';
export {
  createMcpServer,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  type CreateMcpServerOptions,
} from './server.js';
export { startStdioServer, type StartStdioServerOptions } from './stdio.js';
