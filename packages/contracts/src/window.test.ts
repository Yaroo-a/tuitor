import { describe, expect, it } from 'vitest';
import { parseIpcRequest, parseIpcResponse } from './ipc.js';

describe('window:text-scale', () => {
  it('lets only a plausible scale through', () => {
    const ok = (systemTextScale: unknown) =>
      parseIpcResponse('window:text-scale', { systemTextScale }).ok;
    expect([1, 1.359, 0.5, 4].map(ok)).toEqual([true, true, true, true]);
    expect([0, -1, NaN, Infinity, 5, '1', null].some(ok)).toBe(false);
    expect(parseIpcRequest('window:text-scale', {}).ok).toBe(true);
    expect(parseIpcRequest('window:text-scale', { systemTextScale: 2 }).ok).toBe(false);
  });
});
