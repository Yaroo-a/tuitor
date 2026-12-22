// requestAnimationFrame-based curve shift animator (ADR 0005, BOARD-05).
// - Zero external dependencies (no Motion).
// - Interpolates `from → to` with ease-in-out and always ends at exactly `to`.
// - Replayable per curve id (`replay(curveId)`).
// - Cancellable on element removal (`cancel` / `forget` / `cancelAll` / `dispose`).
// - Never schedules animation frames while the document is hidden.
import { shiftAt } from './sample';

export const DEFAULT_CURVE_ANIMATION_MS = 600;

export interface AnimationScheduler {
  now(): number;
  requestFrame(callback: (time: number) => void): number;
  cancelFrame(handle: number): void;
  isHidden(): boolean;
}

export interface CurveAnimationSpec {
  readonly from: number;
  readonly to: number;
  readonly durationMs: number;
}

export interface CurveAnimatorCallbacks {
  /** Called for each interpolated shift value and for the exact final `to` value. */
  readonly onFrame: (curveId: string, shift: number) => void;
  /** Called once when an animation reaches `to` (or snaps immediately). */
  readonly onComplete?: ((curveId: string, shift: number) => void) | undefined;
}

interface ActiveAnimation {
  readonly spec: CurveAnimationSpec;
  readonly startTime: number;
  handle: number;
}

export function createBrowserScheduler(): AnimationScheduler {
  return {
    now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
    requestFrame: (cb) => requestAnimationFrame(cb),
    cancelFrame: (handle) => cancelAnimationFrame(handle),
    isHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  };
}

export class CurveAnimator {
  private readonly specs = new Map<string, CurveAnimationSpec>();
  private readonly active = new Map<string, ActiveAnimation>();
  private readonly scheduler: AnimationScheduler;
  private disposed = false;

  constructor(
    private readonly callbacks: CurveAnimatorCallbacks,
    scheduler: AnimationScheduler = createBrowserScheduler(),
  ) {
    this.scheduler = scheduler;
  }

  /** Remember a curve's shift animation without starting it (or start if `autoPlay` is true). */
  register(
    curveId: string,
    from: number,
    to: number,
    durationMs = DEFAULT_CURVE_ANIMATION_MS,
  ): void {
    this.specs.set(curveId, { from, to, durationMs });
  }

  /** Start animating `curveId` from `from` → `to`. Cancels any active animation for `curveId`. */
  play(
    curveId: string,
    from: number,
    to: number,
    durationMs = DEFAULT_CURVE_ANIMATION_MS,
  ): boolean {
    if (this.disposed) return false;
    const spec: CurveAnimationSpec = { from, to, durationMs };
    this.specs.set(curveId, spec);
    return this.start(curveId, spec);
  }

  /** Replay the last registered/played shift animation for `curveId`. */
  replay(curveId: string): boolean {
    if (this.disposed) return false;
    const spec = this.specs.get(curveId);
    if (!spec) return false;
    return this.start(curveId, spec);
  }

  /** Stop an in-flight animation for `curveId` without removing its replay spec. */
  cancel(curveId: string): boolean {
    const entry = this.active.get(curveId);
    if (!entry) return false;
    this.active.delete(curveId);
    this.scheduler.cancelFrame(entry.handle);
    return true;
  }

  /** Stop any in-flight animation and forget the curve (used when a curve element is removed). */
  forget(curveId: string): void {
    this.cancel(curveId);
    this.specs.delete(curveId);
  }

  /** Stop all active animations while keeping specs for replay. */
  cancelAll(): void {
    for (const [id, entry] of this.active) {
      this.scheduler.cancelFrame(entry.handle);
      this.active.delete(id);
    }
  }

  /**
   * Call when visibility changes to hidden: immediately cancel all pending rAF frames
   * and snap active animations to their exact final `to` values.
   */
  pauseIfHidden(): void {
    if (!this.scheduler.isHidden()) return;
    const entries = [...this.active.entries()];
    for (const [id, entry] of entries) {
      this.active.delete(id);
      this.scheduler.cancelFrame(entry.handle);
      this.callbacks.onFrame(id, entry.spec.to);
      this.callbacks.onComplete?.(id, entry.spec.to);
    }
  }

  isAnimating(curveId: string): boolean {
    return this.active.has(curveId);
  }

  hasSpec(curveId: string): boolean {
    return this.specs.has(curveId);
  }

  dispose(): void {
    this.disposed = true;
    this.cancelAll();
    this.specs.clear();
  }

  private start(curveId: string, spec: CurveAnimationSpec): boolean {
    this.cancel(curveId);

    // No animation while hidden, zero duration, or no change: apply exact final value immediately.
    if (this.scheduler.isHidden() || spec.durationMs <= 0 || spec.from === spec.to) {
      this.callbacks.onFrame(curveId, spec.to);
      this.callbacks.onComplete?.(curveId, spec.to);
      return true;
    }

    const startTime = this.scheduler.now();
    const tick = (now: number) => {
      const current = this.active.get(curveId);
      if (!current || this.disposed) return;

      if (this.scheduler.isHidden()) {
        this.active.delete(curveId);
        this.callbacks.onFrame(curveId, current.spec.to);
        this.callbacks.onComplete?.(curveId, current.spec.to);
        return;
      }

      const elapsed = now - current.startTime;
      const t = elapsed / current.spec.durationMs;
      if (t >= 1) {
        this.active.delete(curveId);
        this.callbacks.onFrame(curveId, current.spec.to);
        this.callbacks.onComplete?.(curveId, current.spec.to);
        return;
      }

      const value = shiftAt(current.spec.from, current.spec.to, t);
      this.callbacks.onFrame(curveId, value);

      // Guard against re-entrant cancel/forget/dispose inside onFrame.
      if (this.active.get(curveId) === current && !this.disposed) {
        current.handle = this.scheduler.requestFrame(tick);
      }
    };

    const entry: ActiveAnimation = {
      spec,
      startTime,
      handle: 0,
    };
    this.active.set(curveId, entry);
    entry.handle = this.scheduler.requestFrame(tick);
    return true;
  }
}
