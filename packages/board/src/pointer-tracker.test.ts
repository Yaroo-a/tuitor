import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPointerTracker, STALE_CONTACT_MS, type TrackedPointer } from './pointer-tracker';

const pen = (over: Partial<TrackedPointer> = {}): TrackedPointer => ({
  pointerId: 7,
  pointerType: 'pen',
  isPrimary: true,
  buttons: 1,
  ...over,
});

describe('createPointerTracker (BOARD-14)', () => {
  let states: boolean[];
  const tracker = () => createPointerTracker((down) => states.push(down));
  beforeEach(() => {
    vi.useFakeTimers();
    states = [];
  });
  afterEach(() => void vi.useRealTimers());

  it('reports the release on the next task, after other pointerup handlers', () => {
    const t = tracker();
    t.down(pen());
    t.end(pen({ buttons: 0 }));
    expect(states).toEqual([true]);
    vi.runAllTimers();
    expect(states).toEqual([true, false]);
  });

  it('does not report a release when a new contact arrives first', () => {
    const t = tracker();
    t.down(pen());
    t.end(pen({ buttons: 0 }));
    t.down(pen({ pointerId: 8 }));
    vi.runAllTimers();
    expect(states).toEqual([true, true]);
  });

  it('recovers from a lost pointerup on a move without buttons, also under a new id', () => {
    for (const id of [7, 9]) {
      states = [];
      const t = tracker();
      t.down(pen());
      t.move(pen({ pointerId: id, buttons: 0 }));
      vi.runAllTimers();
      expect(states).toEqual([true, false]);
    }
  });

  it('recovers from a lost pen pointerup on a mouse move without buttons', () => {
    const t = tracker();
    t.down(pen());
    vi.advanceTimersByTime(STALE_CONTACT_MS);
    t.move(pen({ pointerId: 1, pointerType: 'mouse', buttons: 0 }));
    vi.runAllTimers();
    expect(states).toEqual([true, false]);
  });

  it('keeps a pen that is still erasing or panning while the mouse moves', () => {
    const t = tracker();
    t.down(pen());
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(STALE_CONTACT_MS - 1);
      t.move(pen());
      t.move(pen({ pointerId: 1, pointerType: 'mouse', buttons: 0 }));
    }
    vi.runAllTimers();
    expect(states).toEqual([true]);
  });

  it('keeps the stroke while buttons are held or another pointer loses capture', () => {
    const t = tracker();
    t.down(pen());
    t.move(pen());
    t.lost(pen({ pointerId: 1, buttons: 0 }));
    vi.runAllTimers();
    expect(states).toEqual([true]);
    t.lost(pen({ buttons: 0 }));
    vi.runAllTimers();
    expect(states).toEqual([true, false]);
  });

  it('forgets a lost pen contact when the next one starts', () => {
    const t = tracker();
    t.down(pen());
    t.down(pen({ pointerId: 8 }));
    t.end(pen({ pointerId: 8, buttons: 0 }));
    vi.runAllTimers();
    expect(states.at(-1)).toBe(false);
  });

  it('releases at once on reset and stays silent after dispose', () => {
    const t = tracker();
    t.down(pen());
    t.reset();
    expect(states).toEqual([true, false]);
    t.down(pen());
    t.end(pen());
    t.dispose();
    vi.runAllTimers();
    expect(states).toEqual([true, false, true]);
  });
});
