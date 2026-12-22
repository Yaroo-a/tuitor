import { describe, expect, it } from 'vitest';
import {
  ClientMessage,
  encodeMessage,
  LineDecoder,
  ResultMessage,
  ServerMessage,
} from './board-ipc-protocol.js';

describe('LineDecoder', () => {
  it('splits JSON lines across chunk boundaries and skips blank lines', () => {
    const lines: unknown[] = [];
    const decoder = new LineDecoder(
      1024,
      (l) => lines.push(l),
      () => lines.push('overflow'),
    );
    decoder.push('{"a":1}\n{"b"');
    decoder.push(':2}\n\n');
    decoder.push(Buffer.from('not json\n'));
    expect(lines).toEqual([
      { ok: true, value: { a: 1 } },
      { ok: true, value: { b: 2 } },
      { ok: false, reason: 'invalid_json' },
    ]);
  });

  it('fails closed on a line longer than the limit, with or without a newline', () => {
    let overflows = 0;
    const lines: unknown[] = [];
    const a = new LineDecoder(
      8,
      (l) => lines.push(l),
      () => overflows++,
    );
    a.push('0123456789\n');
    const b = new LineDecoder(
      8,
      (l) => lines.push(l),
      () => overflows++,
    );
    b.push('01234');
    b.push('56789');
    expect(overflows).toBe(2);
    expect(lines).toEqual([]);
  });

  it('preserves multibyte UTF-8 Cyrillic and emoji split at every byte boundary', () => {
    const cases: Array<{ payload: unknown; raw: Buffer }> = [
      { payload: 'попит', raw: Buffer.from(`${JSON.stringify('попит')}\n`, 'utf8') },
      {
        payload: { text: 'попит 🎓🔥' },
        raw: Buffer.from(`${JSON.stringify({ text: 'попит 🎓🔥' })}\n`, 'utf8'),
      },
    ];
    for (const { payload, raw } of cases) {
      // Every two-chunk split boundary (including inside 2-byte Cyrillic and 4-byte emoji chars).
      for (let i = 1; i < raw.length; i++) {
        const lines: unknown[] = [];
        const decoder = new LineDecoder(
          1024,
          (l) => lines.push(l),
          () => lines.push('overflow'),
        );
        decoder.push(raw.subarray(0, i));
        decoder.push(raw.subarray(i));
        expect(lines).toEqual([{ ok: true, value: payload }]);
      }
      // One byte per chunk.
      const byteLines: unknown[] = [];
      const byteDecoder = new LineDecoder(
        1024,
        (l) => byteLines.push(l),
        () => byteLines.push('overflow'),
      );
      for (let i = 0; i < raw.length; i++) {
        byteDecoder.push(raw.subarray(i, i + 1));
      }
      expect(byteLines).toEqual([{ ok: true, value: payload }]);
    }
  });

  it('counts raw UTF-8 bytes for maxBytes across chunk boundaries', () => {
    let overflows = 0;
    const lines: unknown[] = [];
    const emoji = Buffer.from('🎓', 'utf8'); // 4 bytes
    const a = new LineDecoder(
      3,
      (l) => lines.push(l),
      () => overflows++,
    );
    a.push(emoji.subarray(0, 2));
    a.push(emoji.subarray(2));
    expect(overflows).toBe(1);
    expect(lines).toEqual([]);

    const exact = Buffer.from(`${JSON.stringify('п')}\n`, 'utf8'); // 4 bytes before newline
    const b = new LineDecoder(
      4,
      (l) => lines.push(l),
      () => overflows++,
    );
    b.push(exact.subarray(0, 2));
    b.push(exact.subarray(2));
    expect(overflows).toBe(1);
    expect(lines).toEqual([{ ok: true, value: 'п' }]);
  });
});

describe('messages', () => {
  it('validates hello, command and result with the IPC contract', () => {
    const token = 'f'.repeat(64);
    expect(ClientMessage.safeParse({ t: 'hello', token }).success).toBe(true);
    expect(ClientMessage.safeParse({ t: 'hello', token: 'short' }).success).toBe(false);
    expect(
      ClientMessage.safeParse({
        t: 'command',
        requestId: 'r1',
        command: { method: 'add', input: { element: { frame: 'Step 1' } } },
      }).success,
    ).toBe(true);
    // Coordinates are not part of the board contract: rejected at the boundary.
    expect(
      ClientMessage.safeParse({
        t: 'command',
        requestId: 'r1',
        command: { method: 'add', input: { element: { frame: 'Step 1' }, x: 10 } },
      }).success,
    ).toBe(false);
    const result = {
      t: 'result' as const,
      requestId: 'r1',
      result: { ok: true as const, data: { method: 'add' as const, output: { id: 'frame-1' } } },
    };
    expect(ResultMessage.parse(JSON.parse(encodeMessage(result)))).toEqual(result);
    expect(encodeMessage(result).endsWith('\n')).toBe(true);
  });
});

describe('host tool messages', () => {
  it('accepts only the two host tools and a closed result envelope', () => {
    const tool = { t: 'tool', requestId: 'r1', toolName: 'lesson_set_micro_task', input: {} };
    expect(ClientMessage.safeParse(tool).success).toBe(true);
    expect(ClientMessage.safeParse({ ...tool, toolName: 'submit_verdict' }).success).toBe(true);
    expect(ClientMessage.safeParse({ ...tool, toolName: 'board_add_frame' }).success).toBe(false);
    expect(ClientMessage.safeParse({ ...tool, extra: 1 }).success).toBe(false);

    const result = (value: unknown) =>
      ServerMessage.safeParse({ t: 'tool-result', requestId: 'r1', result: value }).success;
    expect(result({ ok: true, output: {} })).toBe(true);
    expect(result({ ok: false, error: { code: 'c', message: 'm' } })).toBe(true);
    expect(result({ ok: false, error: { code: 'c', message: 'm', input: {} } })).toBe(false);
  });
});
