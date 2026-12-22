// Stdio entry point spawned by the ACP agent (ADR 0002: guaranteed MCP transport).
//
// Integration point for SHELL-02/03 (Electron main IPC):
// The agent spawns this process with stdio connected to JSON-RPC. Because the MCP server runs
// outside Electron main, board commands must be forwarded to main over a local IPC channel
// (Unix domain socket / named pipe passed via env with a per-session token, per ADR 0002 and
// ADR 0010). Replace `createUnconfiguredBoardBridge()` below with `createPendingBoardBridge({
// transport })` where:
//   - `transport.send(payload)` writes the `board:command` `BoardCommandPushPayload` to main;
//   - incoming `board:command-result` messages from main are passed to `bridge.resolve(msg)`;
//   - on process shutdown/disconnect, call `bridge.dispose()`.
//
// IMPORTANT: stdout is reserved exclusively for the MCP JSON-RPC protocol stream. Write any
// diagnostics to stderr only.
import { pathToFileURL } from 'node:url';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createUnconfiguredBoardBridge, type BoardBridge } from './bridge.js';
import { createMcpServer, type CreateMcpServerOptions } from './server.js';

export interface StartStdioServerOptions {
  bridge: BoardBridge;
  tools?: CreateMcpServerOptions['tools'];
  name?: string;
  version?: string;
  onError?: (error: Error) => void;
}

/** Serves the tutor MCP server over stdio using `@modelcontextprotocol/server/stdio`. */
export function startStdioServer(options: StartStdioServerOptions): void {
  const onError =
    options.onError ?? ((error: Error) => process.stderr.write(`[tutor-mcp] ${error.message}\n`));

  serveStdio(
    () =>
      createMcpServer({
        bridge: options.bridge,
        tools: options.tools,
        name: options.name,
        version: options.version,
      }),
    { onerror: onError },
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  startStdioServer({
    bridge: createUnconfiguredBoardBridge(),
  });
}
