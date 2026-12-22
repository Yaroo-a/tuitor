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
//   client -> main: {"t":"tool","requestId":"…","toolName":"…","input":{…}}     (ADR 0015)
//   main -> client: {"t":"tool-result","requestId":"…","result":{…}}
// `tool` carries the host tools of `@tutor/mcp-server` (`lesson_set_micro_task`,
// `submit_verdict`). Its input holds the reference answer: it is never logged on either side.
// This is an internal protocol of `apps/desktop` (both ends live here), not a package contract.
import { BoardCommand, BoardCommandResult, IpcCorrelationId } from '@tutor/contracts';
import { HOST_TOOL_NAMES } from '@tutor/mcp-server';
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
/** `input` is validated by main against the tool's contract; a bad one is refused, not dropped. */
export const ToolMessage = z.strictObject({
  t: z.literal('tool'),
  requestId: IpcCorrelationId,
  toolName: z.enum(HOST_TOOL_NAMES),
  input: z.unknown(),
});
export const ClientMessage = z.discriminatedUnion('t', [HelloMessage, CommandMessage, ToolMessage]);
export type ClientMessage = z.infer<typeof ClientMessage>;

export const ResultMessage = z.strictObject({
  t: z.literal('result'),
  requestId: IpcCorrelationId,
  result: BoardCommandResult,
});
export type ResultMessage = z.infer<typeof ResultMessage>;

/** Envelope only: the MCP side validates `output` and `error` before the model sees them. */
export const ToolResultMessage = z.strictObject({
  t: z.literal('tool-result'),
  requestId: IpcCorrelationId,
  result: z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), output: z.unknown() }),
    z.strictObject({
      ok: z.literal(false),
      error: z.strictObject({ code: z.string(), message: z.string() }),
    }),
  ]),
});
export type ToolResultMessage = z.infer<typeof ToolResultMessage>;

export const ServerMessage = z.discriminatedUnion('t', [ResultMessage, ToolResultMessage]);
export type ServerMessage = z.infer<typeof ServerMessage>;

export type LineResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: 'invalid_json' };

/**
 * Splits a byte stream into `\n`-terminated JSON lines. Buffers raw bytes until `\n` so
 * multibyte UTF-8 characters split across chunks are decoded intact. Fails closed (`onOverflow`)
 * when a line grows past `maxBytes` — the connection is then dropped by the caller.
 */
export class LineDecoder {
  #chunks: Buffer[] = [];
  #bytes = 0;

  constructor(
    private readonly maxBytes: number,
    private readonly onLine: (line: LineResult) => void,
    private readonly onOverflow: () => void,
  ) {}

  push(chunk: Buffer | string): void {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    let start = 0;
    for (;;) {
      const nl = buf.indexOf(0x0a, start);
      if (nl === -1) break;
      const piece = buf.subarray(start, nl);
      start = nl + 1;
      if (!this.#grow(piece, false)) return;
      const line = this.#takeLine();
      if (line.trim() === '') continue;
      this.onLine(parseLine(line));
    }
    if (start < buf.length) this.#grow(buf.subarray(start), true);
  }

  #grow(piece: Buffer, copy: boolean): boolean {
    if (piece.length === 0) return true;
    this.#bytes += piece.length;
    if (this.#bytes > this.maxBytes) {
      this.#chunks = [];
      this.#bytes = 0;
      this.onOverflow();
      return false;
    }
    // Copy trailing bytes so callers may safely reuse their buffer between push() calls.
    this.#chunks.push(copy ? Buffer.from(piece) : piece);
    return true;
  }

  #takeLine(): string {
    const chunks = this.#chunks;
    const total = this.#bytes;
    this.#chunks = [];
    this.#bytes = 0;
    if (chunks.length === 0) return '';
    const first = chunks[0];
    if (chunks.length === 1 && first !== undefined) return first.toString('utf8');
    return Buffer.concat(chunks, total).toString('utf8');
  }
}

function parseLine(line: string): LineResult {
  try {
    return { ok: true, value: JSON.parse(line) as unknown };
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
}

export function encodeMessage(message: ClientMessage | ServerMessage): string {
  return `${JSON.stringify(message)}\n`;
}
