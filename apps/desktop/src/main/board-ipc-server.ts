// Main side of the MCP-process <-> main board channel (SHELL-03, ADR 0012).
//
// - Listens on a local socket only: a Unix domain socket inside a fresh 0700 temp directory
//   (POSIX) or a randomly named pipe (Windows). Never TCP, never 0.0.0.0.
// - Each agent session gets a fresh 32-byte token (`openSession`); a connection must send it in
//   its first line within AUTH_TIMEOUT_MS (constant-time compare), otherwise it is dropped.
//   `revokeSession` drops every connection of the session and forgets the token.
// - Authenticated `command` lines are validated against the IPC contract and handed to
//   `handleCommand` (in production: the `BoardCommandBroker` -> renderer); the answer goes back
//   as a `result` line with the client's `requestId`. Only `add` and `annotate` are accepted:
//   those are the methods our MCP tools use. `snapshotFrame` belongs to main alone (ADR 0015).
// - `tool` lines (host tools) go to `handleTool` and come back as `tool-result`.
// No `electron` import: unit-tested on plain Node with a real socket.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BoardCommand, BoardCommandResult } from '@tutor/contracts';
import { parseHostToolError, type HostToolName, type HostToolResult } from '@tutor/mcp-server';
import { BoardCommandError, type BoardCommandBroker } from './board-command-broker.js';
import {
  AUTH_TIMEOUT_MS,
  ClientMessage,
  encodeMessage,
  LineDecoder,
  MAX_CLIENT_LINE_BYTES,
} from './board-ipc-protocol.js';
import type { PushTarget } from './ipc.js';
import { errorSummary, type Logger } from './logger.js';

export type BoardCommandHandler = (
  command: BoardCommand,
  options?: { readonly timeoutMs?: number },
) => Promise<BoardCommandResult>;

/** Runs a host tool in main. `input` comes straight from the socket: not validated yet. */
export type HostToolHandler = (toolName: HostToolName, input: unknown) => Promise<HostToolResult>;

export interface BoardIpcServerOptions {
  readonly handleCommand: BoardCommandHandler;
  /** Without it every host tool is refused. */
  readonly handleTool?: HostToolHandler;
  readonly logger: Logger;
  readonly platform?: NodeJS.Platform;
  /** Parent of the private socket directory (POSIX). Default `os.tmpdir()`. */
  readonly tmpDir?: string;
  readonly authTimeoutMs?: number;
}

interface Connection {
  readonly socket: Socket;
  token: Buffer | null;
}

const LOG = 'board-ipc';
const SOCKET_BOARD_METHODS: ReadonlySet<BoardCommand['method']> = new Set(['add', 'annotate']);

/** Shown to the model: a timed-out command may still have been drawn. */
export const BOARD_TIMEOUT_TEXT =
  'The board did not answer in time. Its state is unknown: the element may have appeared. Do not blindly repeat the command.';

function toolError(code: string, message: string): HostToolResult {
  return { ok: false, error: { code, message } };
}

function boardError(message: string): BoardCommandResult {
  return { ok: false, error: { code: 'internal', message } };
}

/**
 * `handleCommand` for production: forwards to the renderer through the SHELL-02 broker and turns
 * every failure (no window, timeout, window closed) into a tool-level error result, so a pending
 * MCP call never ends in an unhandled rejection.
 */
export function createBrokerCommandHandler(
  broker: BoardCommandBroker,
  getTarget: () => PushTarget | null,
  logger: Logger,
): BoardCommandHandler {
  return async (command, options) => {
    const target = getTarget();
    if (target === null || target.isDestroyed()) {
      return boardError('the board window is not open');
    }
    try {
      return await broker.send(target, command, options);
    } catch (error) {
      if (error instanceof BoardCommandError) {
        return error.code === 'timeout'
          ? { ok: false, error: { code: 'timeout', message: BOARD_TIMEOUT_TEXT } }
          : boardError('the board was closed');
      }
      logger.error(LOG, `board command failed: ${errorSummary(error)}`);
      return boardError('the board command failed');
    }
  };
}

export class BoardIpcServer {
  readonly #handleCommand: BoardCommandHandler;
  readonly #handleTool: HostToolHandler | null;
  readonly #logger: Logger;
  readonly #platform: NodeJS.Platform;
  readonly #tmpDir: string;
  readonly #authTimeoutMs: number;
  readonly #connections = new Set<Connection>();
  #server: Server | null = null;
  #address: string | null = null;
  #socketDir: string | null = null;
  #token: Buffer | null = null;
  #closed = false;

  constructor(options: BoardIpcServerOptions) {
    this.#handleCommand = options.handleCommand;
    this.#handleTool = options.handleTool ?? null;
    this.#logger = options.logger;
    this.#platform = options.platform ?? process.platform;
    this.#tmpDir = options.tmpDir ?? tmpdir();
    this.#authTimeoutMs = options.authTimeoutMs ?? AUTH_TIMEOUT_MS;
  }

  /** Local address the MCP process connects to (socket path or pipe name). */
  get address(): string | null {
    return this.#address;
  }

  get connectionCount(): number {
    return this.#connections.size;
  }

  async listen(): Promise<string> {
    if (this.#closed) throw new Error('board IPC server is closed');
    if (this.#address !== null) return this.#address;
    let address: string;
    if (this.#platform === 'win32') {
      address = `\\\\.\\pipe\\tutor-board-${randomBytes(16).toString('hex')}`;
    } else {
      // mkdtemp creates the directory with mode 0700: only this user can reach the socket.
      this.#socketDir = mkdtempSync(join(this.#tmpDir, 'tutor-'));
      address = join(this.#socketDir, 'board.sock');
    }
    const server = createServer((socket) => this.#accept(socket));
    server.maxConnections = 8;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(address, () => {
        server.off('error', reject);
        resolve();
      });
    });
    server.on('error', (error) => this.#logger.error(LOG, `server error: ${errorSummary(error)}`));
    this.#server = server;
    this.#address = address;
    return address;
  }

  /** New token for the next agent session; connections of the previous one are dropped. */
  openSession(): string {
    this.revokeSession();
    const token = randomBytes(32);
    this.#token = token;
    const hex = token.toString('hex');
    this.#logger.addSecret(hex);
    return hex;
  }

  revokeSession(): void {
    if (this.#token !== null) this.#logger.removeSecret(this.#token.toString('hex'));
    this.#token = null;
    for (const connection of this.#connections) connection.socket.destroy();
    this.#connections.clear();
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.revokeSession();
    const server = this.#server;
    this.#server = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (this.#socketDir !== null) {
      rmSync(this.#socketDir, { recursive: true, force: true });
      this.#socketDir = null;
    }
    this.#address = null;
  }

  #accept(socket: Socket): void {
    if (this.#token === null) {
      socket.destroy();
      return;
    }
    const connection: Connection = { socket, token: null };
    this.#connections.add(connection);
    const authTimer = setTimeout(() => {
      if (connection.token === null) {
        this.#logger.warn(LOG, 'connection dropped: no hello in time');
        socket.destroy();
      }
    }, this.#authTimeoutMs);
    const decoder = new LineDecoder(
      MAX_CLIENT_LINE_BYTES,
      (line) => {
        if (!line.ok) {
          this.#logger.warn(LOG, 'connection dropped: malformed line');
          socket.destroy();
          return;
        }
        this.#onMessage(connection, line.value);
      },
      () => {
        this.#logger.warn(LOG, 'connection dropped: line too long');
        socket.destroy();
      },
    );
    socket.on('data', (chunk) => decoder.push(chunk));
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      clearTimeout(authTimer);
      this.#connections.delete(connection);
    });
  }

  #onMessage(connection: Connection, raw: unknown): void {
    const { socket } = connection;
    const parsed = ClientMessage.safeParse(raw);
    if (!parsed.success) {
      const where = parsed.error.issues.map((i) => i.path.join('.') || '(root)').join(', ');
      this.#logger.warn(LOG, `connection dropped: invalid message at ${where}`);
      socket.destroy();
      return;
    }
    const message = parsed.data;
    if (connection.token === null) {
      if (message.t !== 'hello' || !this.#tokenMatches(message.token)) {
        this.#logger.warn(LOG, 'connection dropped: authentication failed');
        socket.destroy();
        return;
      }
      connection.token = this.#token;
      return;
    }
    // A revoked/rotated session cannot keep using an old connection.
    if (connection.token !== this.#token) {
      socket.destroy();
      return;
    }
    if (message.t === 'hello') {
      socket.destroy();
      return;
    }
    const { requestId } = message;
    switch (message.t) {
      case 'command':
        void this.#runCommand(message.command).then((result) => {
          if (!socket.destroyed) socket.write(encodeMessage({ t: 'result', requestId, result }));
        });
        return;
      case 'tool':
        void this.#runTool(message.toolName, message.input).then((result) => {
          if (socket.destroyed) return;
          socket.write(encodeMessage({ t: 'tool-result', requestId, result }));
        });
    }
  }

  async #runCommand(command: BoardCommand): Promise<BoardCommandResult> {
    if (!SOCKET_BOARD_METHODS.has(command.method)) {
      this.#logger.warn(LOG, `refused board method "${command.method}" from the MCP process`);
      return {
        ok: false,
        error: { code: 'forbidden', message: 'this board method is not available to tools' },
      };
    }
    try {
      return await this.#handleCommand(command);
    } catch (error) {
      this.#logger.error(LOG, `command handler failed: ${errorSummary(error, { frames: true })}`);
      return boardError('the board command failed');
    }
  }

  async #runTool(toolName: HostToolName, input: unknown): Promise<HostToolResult> {
    if (!this.#handleTool) return toolError('not_available', 'This tool is not available.');
    try {
      const result = await this.#handleTool(toolName, input);
      if (result.ok || parseHostToolError(result.error)) return result;
      // The MCP side would ignore it and the model would wait for a timeout.
      this.#logger.error(LOG, `${toolName}: the refusal does not fit the host tool format`);
    } catch (error) {
      this.#logger.error(
        LOG,
        `${toolName} handler failed: ${errorSummary(error, { frames: true })}`,
      );
    }
    return toolError('internal', 'The host tool call failed.');
  }

  #tokenMatches(candidate: string): boolean {
    const expected = this.#token;
    if (expected === null) return false;
    const given = Buffer.from(candidate, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}
