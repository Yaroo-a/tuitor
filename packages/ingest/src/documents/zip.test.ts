import type * as Zlib from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import type { Budget } from './budget.js';
import { deflatedEntry } from './test-fixtures.js';
import { storedEntry, unpackEntry, verifyZip } from './zip.js';

/** What happens on the main thread, in order: bytes per checksum step, `null` for a pause. */
const steps = vi.hoisted((): (number | null)[] => []);
vi.mock('node:zlib', async (original) => {
  const zlib = await original<typeof Zlib>();
  const crc32: typeof zlib.crc32 = (data, value) => {
    steps.push(Buffer.byteLength(data));
    return zlib.crc32(data, value);
  };
  return { ...zlib, crc32 };
});

const budget = {
  breathe: () => {
    steps.push(null);
    return Promise.resolve();
  },
} as unknown as Budget;

const SIZE = 5 * 1024 * 1024 + 7;
const media = Buffer.alloc(SIZE, 'media');

describe('unpackEntry', () => {
  it.each([
    ['stored', storedEntry('ppt/media/film.mp4', media)],
    ['deflated', deflatedEntry('ppt/media/film.mp4', media)],
  ])('checks a large %s part in small steps with a pause before each', async (_, entry) => {
    steps.length = 0;
    expect((await unpackEntry(entry, SIZE, budget)).equals(media)).toBe(true);
    const sizes = steps.filter((step) => step !== null);
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(SIZE);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(1024 * 1024);
    steps.forEach((step, at) => step !== null && expect(steps[at - 1]).toBeNull());
  });

  it('still finds damage past the first step', async () => {
    const damaged = Buffer.from(media);
    damaged[SIZE - 1]! ^= 1;
    const entry = { ...storedEntry('a', media), body: damaged };
    await expect(unpackEntry(entry, SIZE, budget)).rejects.toMatchObject({ code: 'corrupted' });
  });
});

describe('verifyZip', () => {
  it('counts all parts against one limit', async () => {
    const parts = ['a', 'b'].map((name) => [name, deflatedEntry(name, media)] as const);
    await verifyZip(new Map(parts), 2 * SIZE, budget);
    await expect(verifyZip(new Map(parts), 2 * SIZE - 1, budget)).rejects.toMatchObject({
      code: 'unpacked_too_large',
    });
  });
});
