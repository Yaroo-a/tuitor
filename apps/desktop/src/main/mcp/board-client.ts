// MCP-process side of the board channel to Electron main (SHELL-03, ADR 0012).
// Connects to main's local socket, authenticates with the session token and turns the
// `@tutor/mcp-server` `PendingBoardBridge` into requests over that socket.
import { connect, type Socket } from 'node:net';
import { createPendingBoardBridge, type PendingBoardBridge } from '@tutor/mcp-server';
import {
  encodeMessage,
  LineDecoder,
  MAX_SERVER_LINE_BYTES,
  ResultMessage,
} from '../board-ipc-protocol.js';
import { errorSummary } from '../logger.js';

/** MCP-side wait for a board result: above main's broker timeout, so main answers first. */
export const MCP_BOARD_TIMEOUT_MS = 20_000;

export interface BoardClient {
  readonly bridge: PendingBoardBridge;
  /** Resolves once the socket is closed (main gone, session revoked, or `close()`). */
  readonly closed: Promise<void>;
  close(): void;
}

export interface ConnectBoardClientOptions {
  readonly address: string;
  readonly token: string;
  readonly timeoutMs?: number;
  /** Diagnostics go to stderr: stdout belongs to the MCP JSON-RPC stream. */
  readonly logError?: (line: string) => void;
}

export function connectBoardClient(options: ConnectBoardClientOptions): Promise<BoardClient> {
  const logError =
    options.logError ?? ((line: string) => process.stderr.write(`[tutor-mcp] ${line}\n`));
  return new Promise((resolve, reject) => {
    const socket: Socket = connect(options.address);
    const onConnectError = (error: Error): void => reject(error);
    socket.once('error', onConnectError);
    socket.once('connect', () => {
      socket.off('error', onConnectError);
      socket.on('error', (error) => logError(`board channel error: ${errorSummary(error)}`));
      socket.write(encodeMessage({ t: 'hello', token: options.token }));

      const bridge = createPendingBoardBridge({
        timeoutMs: options.timeoutMs ?? MCP_BOARD_TIMEOUT_MS,
        transport: {
          send(payload) {
            if (socket.destroyed) throw new Error('board channel is closed');
            socket.write(
              encodeMessage({
                t: 'command',
                requestId: payload.requestId,
                command: payload.command,
              }),
            );
          },
        },
      });

      const decoder = new LineDecoder(
        MAX_SERVER_LINE_BYTES,
        (line) => {
          const parsed = line.ok ? ResultMessage.safeParse(line.value) : null;
          if (!parsed?.success) {
            logError('ignored a malformed message from main');
            return;
          }
          bridge.resolve({ requestId: parsed.data.requestId, result: parsed.data.result });
        },
        () => {
          logError('board channel dropped: message too long');
          socket.destroy();
        },
      );
      socket.on('data', (chunk) => decoder.push(chunk));

      const closed = new Promise<void>((done) => {
        socket.once('close', () => {
          bridge.dispose();
          done();
        });
      });
      resolve({ bridge, closed, close: () => socket.destroy() });
    });
  });
}
