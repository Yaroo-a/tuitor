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
  type HostToolBridge,
} from '@tutor/mcp-server';
import { BOARD_IPC_ADDRESS_ENV, BOARD_IPC_TOKEN_ENV, BoardToken } from '../board-ipc-protocol.js';
import { errorSummary } from '../logger.js';
import { connectBoardClient } from './board-client.js';

const logError = (line: string): void => {
  process.stderr.write(`[tutor-mcp] ${line}\n`);
};

function exitSoon(code: number): void {
  // Let pending stderr writes flush.
  setTimeout(() => process.exit(code), 50).unref();
}

export interface HostBoardBridgeHandle {
  readonly bridge: BoardBridge;
  /** Absent without a channel to main: host tools then answer `not_available`. */
  readonly hostToolBridge?: HostToolBridge;
  close(): void;
}

export interface ConnectHostBoardBridgeOptions {
  readonly logError?: (line: string) => void;
  readonly onClosed?: () => void;
}

/**
 * Reads and deletes the board IPC address and token from `env`, connects to main's local socket,
 * and falls back to an unconfigured bridge if missing or unreachable.
 */
export async function connectHostBoardBridge(
  env: Record<string, string | undefined>,
  options: ConnectHostBoardBridgeOptions = {},
): Promise<HostBoardBridgeHandle> {
  const log = options.logError ?? logError;
  const address = env[BOARD_IPC_ADDRESS_ENV];
  const token = env[BOARD_IPC_TOKEN_ENV];
  delete env[BOARD_IPC_ADDRESS_ENV];
  delete env[BOARD_IPC_TOKEN_ENV];

  if (address && token && BoardToken.safeParse(token).success) {
    try {
      const client = await connectBoardClient({ address, token, logError: log });
      void client.closed.then(() => {
        log('board channel closed by the app; exiting');
        options.onClosed?.();
      });
      return {
        bridge: client.bridge,
        hostToolBridge: client.hostToolBridge,
        close: () => client.close(),
      };
    } catch (error) {
      log(`cannot reach the app board channel: ${errorSummary(error)}`);
      return {
        bridge: createUnconfiguredBoardBridge('The tutor app board channel is not available.'),
        close: () => undefined,
      };
    }
  }

  log('board channel is not configured; board tools will fail');
  return {
    bridge: createUnconfiguredBoardBridge('The tutor app board channel is not configured.'),
    close: () => undefined,
  };
}

export interface StartMcpHostOptions extends ConnectHostBoardBridgeOptions {
  readonly beforeStart?: () => void;
}

/** Connects the board bridge and starts the stdio server with its safe default `onError`. */
export async function startMcpHost(
  env: Record<string, string | undefined>,
  options: StartMcpHostOptions = {},
): Promise<HostBoardBridgeHandle> {
  const handle = await connectHostBoardBridge(env, options);
  options.beforeStart?.();
  // Keep `startStdioServer`'s safe default `onError`: SDK/zod parse errors can quote raw input.
  startStdioServer({ bridge: handle.bridge, hostToolBridge: handle.hostToolBridge });
  return handle;
}

export async function main(): Promise<void> {
  await startMcpHost(process.env, {
    logError,
    onClosed: () => exitSoon(0),
    beforeStart: () => {
      process.stdin.once('end', () => exitSoon(0));
      process.stdin.once('close', () => exitSoon(0));
    },
  });
}
