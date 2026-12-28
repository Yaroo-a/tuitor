// Unit tests for pure FSRS memory functions (LEARN-04).
import {
  CONFIDENCE_LEVELS,
  HINT_LEVELS,
  MemoryStateRow,
  VERDICT_STATUSES,
  type Confidence,
  type FsrsRating,
  type HintLevel,
  type VerdictStatus,
} from '@tutor/contracts';
import { describe, expect, it } from 'vitest';
import {
  isDue,
  isFading,
  ratingForEvidence,
  recallProbability,
  reviewMemory,
  type MemoryState,
} from './index.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const START = new Date('2026-01-01T10:00:00.000Z');
const MemoryStateSchema = MemoryStateRow.omit({ course_id: true, concept_id: true });

const EXPECTED_RATINGS: Record<VerdictStatus, Record<HintLevel, Record<Confidence, FsrsRating>>> = {
  correct: {
    none: { confident: 3, unsure: 3, guessing: 2 },
    hint: { confident: 2, unsure: 2, guessing: 2 },
    direction: { confident: 2, unsure: 2, guessing: 2 },
    solved_step: { confident: 1, unsure: 1, guessing: 1 },
  },
  partial: {
    none: { confident: 2, unsure: 2, guessing: 2 },
    hint: { confident: 2, unsure: 2, guessing: 2 },
    direction: { confident: 2, unsure: 2, guessing: 2 },
    solved_step: { confident: 1, unsure: 1, guessing: 1 },
  },
  wrong: {
    none: { confident: 1, unsure: 1, guessing: 1 },
    hint: { confident: 1, unsure: 1, guessing: 1 },
    direction: { confident: 1, unsure: 1, guessing: 1 },
    solved_step: { confident: 1, unsure: 1, guessing: 1 },
  },
};

function runDueSchedule(
  ratings: readonly FsrsRating[],
  desiredRetention: number,
  start: Date = START,
): readonly MemoryState[] {
  const states: MemoryState[] = [];
  let current: MemoryState | null = null;
  let reviewAt = new Date(start.getTime());

  for (const rating of ratings) {
    current = reviewMemory(current, rating, reviewAt, { desiredRetention });
    states.push(current);
    reviewAt = new Date(current.due);
  }
  return states;
}

function makeNewState(timestamp: Date = START): MemoryState {
  const iso = timestamp.toISOString();
  return {
    due: iso,
    stability: 0,
    difficulty: 0,
    elapsed_days: 0,
    scheduled_days: 0,
    learning_steps: 0,
    reps: 0,
    lapses: 0,
    state: 0,
    last_review: null,
    updated_at: iso,
  };
}

describe('ratingForEvidence', () => {
  it('matches the explicit rating table for every combination and never returns 4', () => {
    let checked = 0;
    for (const verdict of VERDICT_STATUSES) {
      for (const hint_level of HINT_LEVELS) {
        for (const confidence of CONFIDENCE_LEVELS) {
          const evidence = Object.freeze({ verdict, confidence, hint_level });
          const actual = ratingForEvidence(evidence);
          const expected = EXPECTED_RATINGS[verdict][hint_level][confidence];
          expect(actual, `${verdict} / ${hint_level} / ${confidence}`).toBe(expected);
          expect(actual).not.toBe(4);
          expect([1, 2, 3]).toContain(actual);
          checked += 1;
        }
      }
    }
    expect(checked).toBe(VERDICT_STATUSES.length * HINT_LEVELS.length * CONFIDENCE_LEVELS.length);
  });

  it('is monotonic with hint depth: deeper hints never increase rating', () => {
    for (const verdict of VERDICT_STATUSES) {
      for (const confidence of CONFIDENCE_LEVELS) {
        for (let i = 0; i < HINT_LEVELS.length - 1; i++) {
          const shallower = HINT_LEVELS[i];
          const deeper = HINT_LEVELS[i + 1];
          if (shallower === undefined || deeper === undefined) continue;
          const rShallow = ratingForEvidence({ verdict, confidence, hint_level: shallower });
          const rDeep = ratingForEvidence({ verdict, confidence, hint_level: deeper });
          const label = `${verdict} / ${confidence}: ${deeper} <= ${shallower}`;
          expect(rDeep, label).toBeLessThanOrEqual(rShallow);
        }
      }
    }
  });
});

describe('reviewMemory — schedule simulation and retention', () => {
  it('grows on successes, shortens on failure, and grows again (retention 0.9)', () => {
    const states = runDueSchedule([3, 3, 3, 1, 3], 0.9);
    expect(states.map((s) => s.scheduled_days)).toEqual([3, 14, 57, 3, 8]);

    const [s1, s2, s3, s4, s5] = states;
    expect(s1).toBeDefined();
    expect(s2).toBeDefined();
    expect(s3).toBeDefined();
    expect(s4).toBeDefined();
    expect(s5).toBeDefined();
    if (s1 && s2 && s3 && s4 && s5) {
      expect(s1.scheduled_days).toBeLessThan(s2.scheduled_days);
      expect(s2.scheduled_days).toBeLessThan(s3.scheduled_days);
      expect(s4.scheduled_days).toBeLessThan(s3.scheduled_days);
      expect(s5.scheduled_days).toBeGreaterThan(s4.scheduled_days);
    }
  });

  it('grows on successes, shortens on failure, and recovers for retentions 0.8 and 0.95', () => {
    for (const retention of [0.8, 0.95]) {
      const states = runDueSchedule([3, 3, 3, 1, 3], retention);
      const [s1, s2, s3, s4, s5] = states;
      expect(s1).toBeDefined();
      expect(s2).toBeDefined();
      expect(s3).toBeDefined();
      expect(s4).toBeDefined();
      expect(s5).toBeDefined();
      if (s1 && s2 && s3 && s4 && s5) {
        expect(s1.scheduled_days).toBeGreaterThan(0);
        expect(s1.scheduled_days).toBeLessThan(s2.scheduled_days);
        expect(s2.scheduled_days).toBeLessThan(s3.scheduled_days);
        expect(s4.scheduled_days).toBeLessThan(s3.scheduled_days);
        expect(s5.scheduled_days).toBeGreaterThan(s4.scheduled_days);
      }
    }
  });

  it('produces non-longer intervals for higher desiredRetention from the same state', () => {
    const base = reviewMemory(null, 3, START, { desiredRetention: 0.9 });
    const reviewAt = new Date(base.due);

    for (const rating of [1, 2, 3, 4] as const) {
      const at080 = reviewMemory(base, rating, reviewAt, { desiredRetention: 0.8 });
      const at090 = reviewMemory(base, rating, reviewAt, { desiredRetention: 0.9 });
      const at095 = reviewMemory(base, rating, reviewAt, { desiredRetention: 0.95 });

      expect(at095.scheduled_days).toBeLessThanOrEqual(at090.scheduled_days);
      expect(at090.scheduled_days).toBeLessThanOrEqual(at080.scheduled_days);
    }

    const seq080 = runDueSchedule([3, 3, 3], 0.8);
    const seq090 = runDueSchedule([3, 3, 3], 0.9);
    const seq095 = runDueSchedule([3, 3, 3], 0.95);
    for (let i = 0; i < 3; i++) {
      expect(seq095[i]?.scheduled_days).toBeLessThanOrEqual(seq090[i]?.scheduled_days ?? 0);
      expect(seq090[i]?.scheduled_days).toBeLessThanOrEqual(seq080[i]?.scheduled_days ?? 0);
    }
  });
});

describe('reviewMemory — contracts, determinism, immutability, edge cases', () => {
  it('parses with MemoryStateRow and survives JSON round-trip identically', () => {
    const s1 = reviewMemory(null, 3, START, { desiredRetention: 0.9 });
    const row = MemoryStateRow.parse({
      course_id: 'econ-101',
      concept_id: 'supply-demand',
      ...s1,
    });
    expect(row.elapsed_days).toBe(0);
    expect(row.last_review).toBe(START.toISOString());
    expect(row.updated_at).toBe(START.toISOString());

    const rawRoundTripped: unknown = JSON.parse(JSON.stringify(s1));
    const roundTripped = MemoryStateSchema.parse(rawRoundTripped);
    const nextAt = new Date(s1.due);

    const fromOriginal = reviewMemory(s1, 3, nextAt, { desiredRetention: 0.9 });
    const fromRoundTrip = reviewMemory(roundTripped, 3, nextAt, { desiredRetention: 0.9 });
    expect(fromRoundTrip).toEqual(fromOriginal);
  });

  it('is deterministic and does not mutate frozen inputs', () => {
    const config = Object.freeze({ desiredRetention: 0.9 });
    const s1 = Object.freeze(reviewMemory(null, 3, START, config));
    const snapshot = structuredClone(s1);

    const nextAt = new Date(s1.due);
    const a = reviewMemory(s1, 2, nextAt, config);
    const b = reviewMemory(s1, 2, nextAt, config);

    expect(a).toEqual(b);
    expect(s1).toEqual(snapshot);
  });

  it('clamps review time to last_review when clock moves back, keeping updated_at', () => {
    const s1 = reviewMemory(null, 3, START, { desiredRetention: 0.9 });
    const earlierNow = new Date(START.getTime() - 2 * DAY_MS);

    const clamped = reviewMemory(s1, 3, earlierNow, { desiredRetention: 0.9 });
    const atLastReview = reviewMemory(s1, 3, START, { desiredRetention: 0.9 });

    expect(clamped.updated_at).toBe(earlierNow.toISOString());
    expect(clamped.last_review).toBe(atLastReview.last_review);
    expect(clamped.due).toBe(atLastReview.due);
    expect(clamped.stability).toBe(atLastReview.stability);
    expect(clamped.difficulty).toBe(atLastReview.difficulty);
    expect(clamped.scheduled_days).toBe(atLastReview.scheduled_days);
    const parsed = MemoryStateRow.safeParse({ course_id: 'c1', concept_id: 'k1', ...clamped });
    expect(parsed.success).toBe(true);
  });

  it('returns finite values on a very late review (one year later)', () => {
    const s1 = reviewMemory(null, 3, START, { desiredRetention: 0.9 });
    const oneYearLater = new Date(START.getTime() + 365 * DAY_MS);

    const late = reviewMemory(s1, 3, oneYearLater, { desiredRetention: 0.9 });
    expect(Number.isFinite(late.stability)).toBe(true);
    expect(Number.isFinite(late.difficulty)).toBe(true);
    expect(Number.isFinite(late.scheduled_days)).toBe(true);
    expect(late.stability).toBeGreaterThan(0);
    expect(late.scheduled_days).toBeGreaterThan(0);
    const parsed = MemoryStateRow.safeParse({ course_id: 'c1', concept_id: 'k1', ...late });
    expect(parsed.success).toBe(true);
  });

  it('throws RangeError when now is an invalid Date', () => {
    const invalid = new Date(Number.NaN);
    const s1 = reviewMemory(null, 3, START, { desiredRetention: 0.9 });
    const fadeCfg = { desiredRetention: 0.9, fadingThreshold: 0.85 };

    expect(() => reviewMemory(s1, 3, invalid, { desiredRetention: 0.9 })).toThrow(RangeError);
    expect(() => recallProbability(s1, invalid, { desiredRetention: 0.9 })).toThrow(RangeError);
    expect(() => isFading(s1, invalid, fadeCfg)).toThrow(RangeError);
    expect(() => isDue(s1, invalid)).toThrow(RangeError);
  });
});

describe('recallProbability, isFading, isDue', () => {
  it('handles null and New states as 0 probability, not fading, and not due', () => {
    const config = { desiredRetention: 0.9, fadingThreshold: 0.85 };
    const newState = makeNewState(START);

    expect(recallProbability(null, START, config)).toBe(0);
    expect(recallProbability(newState, START, config)).toBe(0);
    expect(isFading(null, START, config)).toBe(false);
    expect(isFading(newState, START, config)).toBe(false);
    expect(isDue(null, START)).toBe(false);
    expect(isDue(newState, START)).toBe(false);
  });

  it('returns 1 before/at last_review and decreases monotonically over elapsed days', () => {
    const config = { desiredRetention: 0.9 };
    const s1 = reviewMemory(null, 3, START, config);

    expect(recallProbability(s1, new Date(START.getTime() - DAY_MS), config)).toBe(1);
    expect(recallProbability(s1, START, config)).toBe(1);

    const pAtDue = recallProbability(s1, new Date(s1.due), config);
    const pAt14d = recallProbability(s1, new Date(START.getTime() + 14 * DAY_MS), config);
    const pAt60d = recallProbability(s1, new Date(START.getTime() + 60 * DAY_MS), config);
    const pAt365d = recallProbability(s1, new Date(START.getTime() + 365 * DAY_MS), config);

    for (const p of [pAtDue, pAt14d, pAt60d, pAt365d]) {
      expect(Number.isFinite(p)).toBe(true);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
    }

    expect(pAtDue).toBeLessThan(1);
    expect(pAt14d).toBeLessThan(pAtDue);
    expect(pAt60d).toBeLessThan(pAt14d);
    expect(pAt365d).toBeLessThan(pAt60d);
  });

  it('evaluates isFading strictly below fadingThreshold on both sides', () => {
    const s1 = reviewMemory(null, 3, START, { desiredRetention: 0.9 });
    const probeAt = new Date(START.getTime() + 10 * DAY_MS);
    const p = recallProbability(s1, probeAt, { desiredRetention: 0.9 });

    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(1);

    expect(isFading(s1, probeAt, { desiredRetention: 0.9, fadingThreshold: p })).toBe(false);
    expect(isFading(s1, probeAt, { desiredRetention: 0.9, fadingThreshold: p - 1e-6 })).toBe(false);
    expect(isFading(s1, probeAt, { desiredRetention: 0.9, fadingThreshold: p + 1e-6 })).toBe(true);

    expect(isFading(s1, START, { desiredRetention: 0.9, fadingThreshold: 0.85 })).toBe(false);
    const longAfter = new Date(START.getTime() + 120 * DAY_MS);
    expect(recallProbability(s1, longAfter, { desiredRetention: 0.9 })).toBeLessThan(0.85);
    expect(isFading(s1, longAfter, { desiredRetention: 0.9, fadingThreshold: 0.85 })).toBe(true);
  });

  it('evaluates isDue at exact due timestamp and one millisecond earlier', () => {
    const s1 = reviewMemory(null, 3, START, { desiredRetention: 0.9 });
    const due = new Date(s1.due);

    expect(isDue(s1, new Date(due.getTime() - 1))).toBe(false);
    expect(isDue(s1, due)).toBe(true);
    expect(isDue(s1, new Date(due.getTime() + 1))).toBe(true);
  });
});
