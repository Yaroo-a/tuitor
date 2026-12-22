import { describe, expect, it, vi } from 'vitest';
import { CurveAnimator, type AnimationScheduler } from './animator';

class FakeClock {
  time = 0;
  hidden = false;
  nextHandle = 1;
  private queue = new Map<number, (time: number) => void>();

  readonly scheduler: AnimationScheduler = {
    now: () => this.time,
    requestFrame: (cb) => {
      const id = this.nextHandle++;
      this.queue.set(id, cb);
      return id;
    },
    cancelFrame: (handle) => {
      this.queue.delete(handle);
    },
    isHidden: () => this.hidden,
  };

  pendingCount(): number {
    return this.queue.size;
  }

  /** Advance clock by `dt` ms and run every frame scheduled before this step. */
  step(dt: number): void {
    this.time += dt;
    const callbacks = [...this.queue.entries()];
    this.queue.clear();
    for (const [, cb] of callbacks) {
      cb(this.time);
    }
  }
}

describe('CurveAnimator', () => {
  it('interpolates shift from → to via requestAnimationFrame and ends exactly at `to`', () => {
    const clock = new FakeClock();
    const frames: number[] = [];
    const onComplete = vi.fn();
    const animator = new CurveAnimator(
      {
        onFrame: (_id, shift) => frames.push(shift),
        onComplete,
      },
      clock.scheduler,
    );

    expect(animator.play('t2', 0, 20, 400)).toBe(true);
    expect(animator.isAnimating('t2')).toBe(true);
    expect(clock.pendingCount()).toBe(1);

    clock.step(100);
    clock.step(100);
    clock.step(100);
    // Overshoot past durationMs to verify clamping to exact `to`.
    clock.step(150);

    expect(frames.length).toBe(4);
    expect(frames[0]!).toBeGreaterThan(0);
    expect(frames[0]!).toBeLessThan(20);
    // Monotonically increasing for 0 → 20 ease-in-out.
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i]!).toBeGreaterThanOrEqual(frames[i - 1]!);
    }
    expect(frames[frames.length - 1]).toBe(20);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith('t2', 20);
    expect(animator.isAnimating('t2')).toBe(false);
    expect(clock.pendingCount()).toBe(0);
  });

  it('replays a completed animation from `from` to `to`', () => {
    const clock = new FakeClock();
    const frames: number[] = [];
    const animator = new CurveAnimator(
      { onFrame: (_id, shift) => frames.push(shift) },
      clock.scheduler,
    );

    animator.play('t2', 0, 20, 200);
    clock.step(100);
    clock.step(100);
    expect(frames.at(-1)).toBe(20);

    const firstRunCount = frames.length;
    expect(animator.replay('t2')).toBe(true);
    expect(animator.isAnimating('t2')).toBe(true);

    clock.step(50);
    expect(frames[firstRunCount]!).toBeGreaterThan(0);
    expect(frames[firstRunCount]!).toBeLessThan(20);

    clock.step(200);
    expect(frames.at(-1)).toBe(20);
    expect(animator.isAnimating('t2')).toBe(false);
  });

  it('returns false when replaying an unknown or forgotten curve', () => {
    const clock = new FakeClock();
    const animator = new CurveAnimator({ onFrame: () => undefined }, clock.scheduler);

    expect(animator.replay('missing')).toBe(false);
    animator.play('t2', 0, 20, 200);
    expect(clock.pendingCount()).toBe(1);

    animator.forget('t2');
    expect(clock.pendingCount()).toBe(0);
    expect(animator.isAnimating('t2')).toBe(false);
    expect(animator.replay('t2')).toBe(false);
  });

  it('cancels an active animation without losing the ability to replay it', () => {
    const clock = new FakeClock();
    const frames: number[] = [];
    const animator = new CurveAnimator(
      { onFrame: (_id, shift) => frames.push(shift) },
      clock.scheduler,
    );

    animator.play('t2', 0, 20, 300);
    clock.step(100);
    expect(frames).toHaveLength(1);
    expect(animator.cancel('t2')).toBe(true);
    expect(clock.pendingCount()).toBe(0);

    // Advancing clock after cancel emits no more frames.
    clock.step(500);
    expect(frames).toHaveLength(1);

    // Spec is still stored so replay works.
    expect(animator.replay('t2')).toBe(true);
    clock.step(300);
    expect(frames.at(-1)).toBe(20);
  });

  it('does not schedule animation frames while hidden and snaps to exact `to`', () => {
    const clock = new FakeClock();
    clock.hidden = true;
    const frames: number[] = [];
    const onComplete = vi.fn();
    const animator = new CurveAnimator(
      {
        onFrame: (_id, shift) => frames.push(shift),
        onComplete,
      },
      clock.scheduler,
    );

    expect(animator.play('t2', 0, 20, 500)).toBe(true);
    expect(clock.pendingCount()).toBe(0);
    expect(frames).toEqual([20]);
    expect(onComplete).toHaveBeenCalledWith('t2', 20);
  });

  it('stops scheduling frames if the document becomes hidden mid-animation', () => {
    const clock = new FakeClock();
    const frames: number[] = [];
    const onComplete = vi.fn();
    const animator = new CurveAnimator(
      {
        onFrame: (_id, shift) => frames.push(shift),
        onComplete,
      },
      clock.scheduler,
    );

    animator.play('t2', 0, 20, 500);
    clock.step(100);
    expect(frames).toHaveLength(1);
    expect(clock.pendingCount()).toBe(1);

    clock.hidden = true;
    animator.pauseIfHidden();
    expect(clock.pendingCount()).toBe(0);
    expect(animator.isAnimating('t2')).toBe(false);
    expect(frames.at(-1)).toBe(20);
    expect(onComplete).toHaveBeenCalledWith('t2', 20);
  });

  it('snaps immediately when durationMs <= 0 or from === to', () => {
    const clock = new FakeClock();
    const frames: number[] = [];
    const animator = new CurveAnimator(
      { onFrame: (_id, shift) => frames.push(shift) },
      clock.scheduler,
    );

    animator.play('t2', 5, 5, 400);
    animator.play('t3', 0, 12, 0);
    expect(clock.pendingCount()).toBe(0);
    expect(frames).toEqual([5, 12]);
  });
});
