// Serving the tutor MCP server over stdio. No side effects on import: the executable entry
// points are `bin.ts` (standalone) and the desktop app's MCP process.
//
// stdout is reserved exclusively for the MCP JSON-RPC stream; diagnostics go to stderr only.
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import type { BoardBridge } from './bridge.js';
import type { HostToolBridge } from './host-tools.js';
import { createMcpServer, type CreateMcpServerOptions } from './server.js';

export interface StartStdioServerOptions {
  bridge: BoardBridge;
  hostToolBridge?: HostToolBridge;
  learningTools?: CreateMcpServerOptions['learningTools'];
  tools?: CreateMcpServerOptions['tools'];
  name?: string;
  version?: string;
  onError?: (error: Error) => void;
}

/** Serves the tutor MCP server over stdio using `@modelcontextprotocol/server/stdio`. */
export function startStdioServer(options: StartStdioServerOptions): void {
  // Only the error class by default: a parse error message can quote the offending line, which
  // may hold task content.
  const onError =
    options.onError ??
    ((error: Error) => process.stderr.write(`[tutor-mcp] transport error (${error.name})\n`));

  serveStdio(
    () =>
      createMcpServer({
        bridge: options.bridge,
        hostToolBridge: options.hostToolBridge,
        learningTools: options.learningTools,
        tools: options.tools,
        name: options.name,
        version: options.version,
      }),
    { onerror: onError },
  );
}
