// Wire protocol between the MCP server process and Electron main (SHELL-03, ADR 0012).
//
// The agent CLI spawns our MCP server (`out/main/mcp-server.js`) as a stdio child; its board
// tools must reach the renderer `<Board/>`, which only main can talk to. The MCP process connects
// back to main over a local socket (Unix domain socket in a 0700 temp dir / Windows named pipe)
// whose address and per-session token it gets in its environment.
//
// Framing: one JSON object per line (UTF-8, `\n`). Every message is validated with zod on both
// sides; board payloads reuse the IPC contract (`board:command` / `board:command-result`).
//   client -> main: {"t":"hello","token":"…"}            first line, within AUTH_TIMEOUT_MS
//   client -> main: {"t":"command","requestId":"…","command":{…}}
//   main -> client: {"t":"result","requestId":"…","result":{…}}
// This is an internal protocol of `apps/desktop` (both ends live here), not a package contract.
import { BoardCommand, BoardCommandResult, IpcCorrelationId } from '@tutor/contracts';
import { z } from 'zod';

/** Environment variables the MCP process reads (and deletes) at start. */
export const BOARD_IPC_ADDRESS_ENV = 'TUTOR_BOARD_IPC';
export const BOARD_IPC_TOKEN_ENV = 'TUTOR_BOARD_TOKEN';

/** Unauthenticated connections are dropped after this long. */
export const AUTH_TIMEOUT_MS = 5000;
/** Longest line main accepts from the MCP process (board commands are small). */
export const MAX_CLIENT_LINE_BYTES = 1024 * 1024;
/** Longest line the MCP process accepts from main (results may carry a frame PNG). */
export const MAX_SERVER_LINE_BYTES = 16 * 1024 * 1024;

export const BoardToken = z.string().regex(/^[0-9a-f]{64}$/, 'expected a 32-byte hex token');

export const HelloMessage = z.strictObject({ t: z.literal('hello'), token: BoardToken });
export const CommandMessage = z.strictObject({
  t: z.literal('command'),
  requestId: IpcCorrelationId,
  command: BoardCommand,
});
export const ClientMessage = z.discriminatedUnion('t', [HelloMessage, CommandMessage]);
export type ClientMessage = z.infer<typeof ClientMessage>;

export const ResultMessage = z.strictObject({
  t: z.literal('result'),
  requestId: IpcCorrelationId,
  result: BoardCommandResult,
});
export type ResultMessage = z.infer<typeof ResultMessage>;

export type LineResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: 'invalid_json' };

/**
 * Splits a byte stream into `\n`-terminated JSON lines. Fails closed (`onOverflow`) when a line
 * grows past `maxBytes` — the connection is then dropped by the caller.
 */
export class LineDecoder {
  #buffer = '';
  #bytes = 0;

  constructor(
    private readonly maxBytes: number,
    private readonly onLine: (line: LineResult) => void,
    private readonly onOverflow: () => void,
  ) {}

  push(chunk: Buffer | string): void {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let start = 0;
    for (;;) {
      const nl = text.indexOf('\n', start);
      if (nl === -1) break;
      const piece = text.slice(start, nl);
      start = nl + 1;
      if (!this.#grow(piece)) return;
      const line = this.#buffer;
      this.#buffer = '';
      this.#bytes = 0;
      if (line.trim() === '') continue;
      this.onLine(parseLine(line));
    }
    this.#grow(text.slice(start));
  }

  #grow(piece: string): boolean {
    this.#bytes += Buffer.byteLength(piece);
    if (this.#bytes > this.maxBytes) {
      this.#buffer = '';
      this.#bytes = 0;
      this.onOverflow();
      return false;
    }
    this.#buffer += piece;
    return true;
  }
}

function parseLine(line: string): LineResult {
  try {
    return { ok: true, value: JSON.parse(line) as unknown };
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
}

export function encodeMessage(message: ClientMessage | ResultMessage): string {
  return `${JSON.stringify(message)}\n`;
}
