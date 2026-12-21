// Unit tests: the narrow limit-exhaustion recogniser.
import { describe, expect, it } from 'vitest';
import { isLimitError } from '../src/limits.js';

const err = (message: string, data?: unknown) => ({ code: -32603, message, data });

describe('isLimitError', () => {
  it('recognises explicit phrases and structured statuses', () => {
    for (const message of [
      'Quota exceeded for model gemini-pro',
      'quota exhausted',
      'Rate limit exceeded, retry later',
      'usage limit reached until 18:00',
      'upstream: RESOURCE_EXHAUSTED',
    ]) {
      expect(isLimitError(err(message)), message).toBe(true);
    }
    expect(isLimitError(err('Internal error', { status: 'RESOURCE_EXHAUSTED' }))).toBe(true);
    expect(isLimitError(err('Internal error', { error: { status: 'RESOURCE_EXHAUSTED' } }))).toBe(
      true,
    );
    expect(isLimitError(err('Internal error', { httpStatus: 429 }))).toBe(true);
    expect(isLimitError(err('Internal error', { error: { code: 429 } }))).toBe(true);
  });

  it('does not fire on loose mentions', () => {
    for (const message of [
      'quota project not set',
      'invalid quota project',
      'error 4290',
      'item 429 not found',
      'see rate limiting docs',
      'rate limit settings are invalid',
      'resource exhausted parsing fixture',
      'Internal error',
    ]) {
      expect(isLimitError(err(message)), message).toBe(false);
    }
    expect(isLimitError(err('x', { httpStatus: '429' }))).toBe(false);
    expect(isLimitError(err('x', { code: 4290 }))).toBe(false);
  });
});
