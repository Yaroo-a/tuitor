// MCP-process side of the board channel to Electron main (SHELL-03, ADR 0012).
// Connects to main's local socket, authenticates with the session token and turns the
// `@tutor/mcp-server` board and host-tool bridges into requests over that socket.
import { connect, type Socket } from 'node:net';
import {
  createPendingBoardBridge,
  createPendingHostToolBridge,
  type HostToolBridge,
  type PendingBoardBridge,
} from '@tutor/mcp-server';
import {
  encodeMessage,
  LineDecoder,
  MAX_SERVER_LINE_BYTES,
  ServerMessage,
} from '../board-ipc-protocol.js';
import { errorSummary } from '../logger.js';

/**
 * MCP-side wait for a board or host tool result. Above main's own limit per call
 * (`DEFAULT_BOARD_COMMAND_TIMEOUT_MS`, waiting in `LessonHost` included), so main answers first.
 */
export const MCP_BOARD_TIMEOUT_MS = 20_000;

export interface BoardClient {
  readonly bridge: PendingBoardBridge;
  /** `lesson_set_micro_task` and `submit_verdict`, executed by main (ADR 0015). */
  readonly hostToolBridge: HostToolBridge;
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

      const timeoutMs = options.timeoutMs ?? MCP_BOARD_TIMEOUT_MS;
      const bridge = createPendingBoardBridge({
        timeoutMs,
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

      const hostToolBridge = createPendingHostToolBridge({
        timeoutMs,
        transport: {
          send({ requestId, request }) {
            if (socket.destroyed) throw new Error('board channel is closed');
            socket.write(encodeMessage({ t: 'tool', requestId, ...request }));
          },
        },
      });

      const decoder = new LineDecoder(
        MAX_SERVER_LINE_BYTES,
        (line) => {
          const parsed = line.ok ? ServerMessage.safeParse(line.value) : null;
          if (!parsed?.success) {
            logError('ignored a malformed message from main');
            return;
          }
          const { t, requestId, result } = parsed.data;
          const { accepted } =
            t === 'result'
              ? bridge.resolve({ requestId, result })
              : hostToolBridge.resolve({ requestId, result });
          // Without the content: the call then ends as `bridge_timeout`.
          if (!accepted) logError(`ignored a ${t} from main: late, unknown or invalid`);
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
          hostToolBridge.dispose();
          done();
        });
      });
      resolve({ bridge, hostToolBridge, closed, close: () => socket.destroy() });
    });
  });
}
