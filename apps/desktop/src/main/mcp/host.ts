// Body of the MCP server process (SHELL-03, ADR 0012). Loaded by `entry.ts` as a separate chunk.
//
// The agent CLI spawns `<electron> out/main/mcp-server.js` with `ELECTRON_RUN_AS_NODE=1`; main
// passes the board socket address and session token in the environment. They are removed from
// `process.env` right away so nothing this process starts can inherit them.
//
// stdout is the MCP JSON-RPC stream: nothing here writes to it. Diagnostics go to stderr.
// Lifetime: the process exits when the agent closes our stdin or when main closes the board
// channel, so it cannot outlive either of them.
import {
  createUnconfiguredBoardBridge,
  startStdioServer,
  type BoardBridge,
} from '@tutor/mcp-server';
import { BOARD_IPC_ADDRESS_ENV, BOARD_IPC_TOKEN_ENV, BoardToken } from '../board-ipc-protocol.js';
import { connectBoardClient } from './board-client.js';

const logError = (line: string): void => {
  process.stderr.write(`[tutor-mcp] ${line}\n`);
};

function exitSoon(code: number): void {
  // Let pending stderr writes flush.
  setTimeout(() => process.exit(code), 50).unref();
}

export async function main(): Promise<void> {
  const address = process.env[BOARD_IPC_ADDRESS_ENV];
  const token = process.env[BOARD_IPC_TOKEN_ENV];
  delete process.env[BOARD_IPC_ADDRESS_ENV];
  delete process.env[BOARD_IPC_TOKEN_ENV];

  let bridge: BoardBridge;
  if (address && token && BoardToken.safeParse(token).success) {
    try {
      const client = await connectBoardClient({ address, token, logError });
      bridge = client.bridge;
      void client.closed.then(() => {
        logError('board channel closed by the app; exiting');
        exitSoon(0);
      });
    } catch (error) {
      logError(
        `cannot reach the app board channel: ${error instanceof Error ? error.message : String(error)}`,
      );
      bridge = createUnconfiguredBoardBridge('The tutor app board channel is not available.');
    }
  } else {
    logError('board channel is not configured; board tools will fail');
    bridge = createUnconfiguredBoardBridge('The tutor app board channel is not configured.');
  }

  process.stdin.once('end', () => exitSoon(0));
  process.stdin.once('close', () => exitSoon(0));
  startStdioServer({ bridge, onError: (error) => logError(error.message) });
}
