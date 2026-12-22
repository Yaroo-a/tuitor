import { describe, expect, it } from 'vitest';
import { ClientMessage, encodeMessage, LineDecoder, ResultMessage } from './board-ipc-protocol.js';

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
