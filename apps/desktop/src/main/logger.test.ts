import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMemoryLogger, errorSummary, FileLogger, sanitizeLogText } from './logger.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tutor-logger-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const fixedNow = () => new Date('2026-12-22T10:00:00.000Z');

describe('FileLogger', () => {
  it('writes one line per call into <dir>/main.log, private to the user', () => {
    const logs = join(dir, 'logs');
    const logger = new FileLogger({ dir: logs, mirror: null, now: fixedNow });
    logger.info('main', 'start');
    logger.error('ipc', 'boom');
    expect(readFileSync(join(logs, 'main.log'), 'utf8')).toBe(
      '2026-12-22T10:00:00.000Z INFO [main] start\n2026-12-22T10:00:00.000Z ERROR [ipc] boom\n',
    );
    if (process.platform !== 'win32') {
      expect(statSync(join(logs, 'main.log')).mode & 0o777).toBe(0o600);
      expect(statSync(logs).mode & 0o777).toBe(0o700);
    }
  });

  it('rotates by size and keeps at most maxFiles files', () => {
    const logger = new FileLogger({
      dir,
      mirror: null,
      maxBytes: 1024,
      maxFiles: 3,
      now: fixedNow,
    });
    for (let i = 0; i < 100; i++) logger.info('t', `line ${i} ${'x'.repeat(40)}`);
    const files = readdirSync(dir).sort();
    expect(files).toEqual(['main.1.log', 'main.2.log', 'main.log']);
    for (const f of files) expect(statSync(join(dir, f)).size).toBeLessThanOrEqual(1024);
    // Newest line is in main.log, older ones moved down.
    expect(readFileSync(join(dir, 'main.log'), 'utf8')).toContain('line 99 ');
    expect(readFileSync(join(dir, 'main.1.log'), 'utf8')).not.toContain('line 99 ');
  });

  it('redacts registered secrets and cannot be split by control characters', () => {
    const lines: string[] = [];
    const logger = new FileLogger({ dir, mirror: (l) => lines.push(l), now: fixedNow });
    const token = 'a'.repeat(64);
    logger.addSecret(token);
    logger.warn('board', `token=${token}\nFAKE INFO [main] forged`);
    const text = readFileSync(join(dir, 'main.log'), 'utf8');
    expect(text).not.toContain(token);
    expect(text).toContain('[redacted]');
    expect(text.split('\n').filter(Boolean)).toHaveLength(1);
    expect(lines[0]).toContain('\\nFAKE');
    logger.removeSecret(token);
    logger.info('board', token);
    expect(readFileSync(join(dir, 'main.log'), 'utf8')).toContain(token);
  });

  it('never throws when the directory cannot be written', () => {
    const file = join(dir, 'a-file');
    writeFileSync(file, '');
    // The log dir would be below a regular file: mkdir fails with ENOTDIR.
    const blocker = new FileLogger({ dir: join(file, 'logs'), mirror: null });
    expect(() => blocker.info('x', 'y')).not.toThrow();
    expect(() => blocker.info('x', 'again')).not.toThrow();
  });
});

describe('sanitizeLogText / createMemoryLogger', () => {
  it('escapes control characters and caps the length', () => {
    expect(sanitizeLogText('a\u0007b\tc')).toBe('a\\x07b\\tc');
    expect(sanitizeLogText('x'.repeat(10), 4)).toBe('xxxx…');
  });

  it('memory logger redacts like the file logger', () => {
    const logger = createMemoryLogger();
    logger.addSecret('secret-value-123');
    logger.info('s', 'has secret-value-123');
    expect(logger.lines).toEqual(['INFO [s] has [redacted]']);
  });

  it('errorSummary keeps error name and safe system code while dropping messages', () => {
    const withCode = Object.assign(new Error('secret 73.1945'), { code: 'ECONNREFUSED' });
    expect(errorSummary(withCode)).toBe('Error (ECONNREFUSED)');

    const withUnsafeCode = Object.assign(new Error('secret'), { code: 'secret-opt-7f3' });
    expect(errorSummary(withUnsafeCode)).toBe('Error');

    expect(errorSummary(new TypeError('dump with secret'))).toBe('TypeError');
    expect(errorSummary('raw secret string')).toBe('string');
  });

  it('errorSummary with frames adds where it was thrown, never the message or directories', () => {
    const secret = 'secret 73.1945\n    at expectedAnswer (secret-opt-7f3:1:1)';
    const line = errorSummary(new TypeError(secret), { frames: true });
    expect(line).toMatch(/^TypeError < .*logger\.test\.ts:\d+:\d+/);
    expect(line).not.toMatch(/73\.1945|secret-opt/);
    expect(line).not.toMatch(/[\\/]main[\\/]/);

    // The stack keeps the first message: when it cannot be found, no frames at all.
    const changed = new Error('secret one');
    void changed.stack;
    changed.message = 'other text';
    expect(errorSummary(changed, { frames: true })).toBe('Error');
    expect(errorSummary('secret', { frames: true })).toBe('string');
  });
});
