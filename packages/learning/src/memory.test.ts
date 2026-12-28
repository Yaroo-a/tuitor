// Unit tests for pure FSRS memory functions (LEARN-04).
import {
  CONFIDENCE_LEVELS,
  HINT_LEVELS,
  MemoryStateRow,
  VERDICT_STATUSES,
  type Confidence,
  type FsrsRating,
  type HintLevel,
  type IsoDate,
  type VerdictStatus,
} from '@tutor/contracts';
import { describe, expect, it } from 'vitest';
import {
  isDue,
  isFading,
  memoryFromEvidence,
  ratingForEvidence,
  recallProbability,
  type MemoryEvidence,
  type MemoryState,
} from './index.js';

const START_DAY: IsoDate = '2026-01-01';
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

function utcDay(at: Date): IsoDate {
  return at.toISOString().slice(0, 10);
}

function utcPlus2Day(at: Date): IsoDate {
  return new Date(at.getTime() + 2 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function makeEvidenceForRating(id: number, rating: 1 | 2 | 3, createdAt: string): MemoryEvidence {
  switch (rating) {
    case 1:
      return {
        id,
        verdict: 'wrong',
        confidence: 'confident',
        hint_level: 'none',
        created_at: createdAt,
      };
    case 2:
      return {
        id,
        verdict: 'correct',
        confidence: 'confident',
        hint_level: 'hint',
        created_at: createdAt,
      };
    case 3:
      return {
        id,
        verdict: 'correct',
        confidence: 'confident',
        hint_level: 'none',
        created_at: createdAt,
      };
  }
}

function runDueSchedule(
  ratings: readonly (1 | 2 | 3)[],
  desiredRetention: number,
  initialEvidence: readonly MemoryEvidence[] = [],
  startDay: IsoDate = START_DAY,
): readonly MemoryState[] {
  const states: MemoryState[] = [];
  const history: MemoryEvidence[] = [...initialEvidence];
  let nextId = history.reduce((max, item) => Math.max(max, item.id), 0) + 1;
  let reviewDay = startDay;

  for (const rating of ratings) {
    const reviewMoment = new Date(`${reviewDay}T10:00:00.000Z`);
    history.push(makeEvidenceForRating(nextId++, rating, reviewMoment.toISOString()));
    const state = memoryFromEvidence(history, {
      dayOf: utcDay,
      now: reviewMoment,
      config: { desiredRetention },
    });
    expect(state).not.toBeNull();
    if (state === null) {
      throw new Error('Expected non-null MemoryState during schedule simulation.');
    }
    states.push(state);
    reviewDay = state.due.slice(0, 10);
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

describe('memoryFromEvidence — schedule simulation and retention', () => {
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

  it('uses desiredRetention: 0.8 gives strictly longer 3rd interval than 0.95', () => {
    const seq080 = runDueSchedule([3, 3, 3], 0.8);
    const seq095 = runDueSchedule([3, 3, 3], 0.95);
    const third080 = seq080[2];
    const third095 = seq095[2];
    expect(third080).toBeDefined();
    expect(third095).toBeDefined();
    if (third080 && third095) {
      expect(third080.scheduled_days).toBeGreaterThan(third095.scheduled_days);
    }
  });
});

describe('memoryFromEvidence — per-day collapse, local days, and order independence', () => {
  it('collapses three mistakes in one day into one mistake and identical future schedule', () => {
    const config = { desiredRetention: 0.9 };
    const oneMistake = [makeEvidenceForRating(1, 1, '2026-01-01T10:00:00.000Z')];
    const threeMistakes = [
      makeEvidenceForRating(1, 1, '2026-01-01T10:00:00.000Z'),
      makeEvidenceForRating(2, 1, '2026-01-01T10:02:00.000Z'),
      makeEvidenceForRating(3, 1, '2026-01-01T10:05:00.000Z'),
    ];
    const now = new Date('2026-01-01T10:05:00.000Z');

    const sOne = memoryFromEvidence(oneMistake, { dayOf: utcDay, now, config });
    const sThree = memoryFromEvidence(threeMistakes, { dayOf: utcDay, now, config });
    expect(sThree).toEqual(sOne);
    expect(sOne).not.toBeNull();
    if (sOne === null) return;

    const firstDue = sOne.due.slice(0, 10);
    const followOne = runDueSchedule([3, 3, 3], 0.9, oneMistake, firstDue);
    const followThree = runDueSchedule([3, 3, 3], 0.9, threeMistakes, firstDue);
    expect(followThree).toEqual(followOne);
  });

  it('collapses three hinted answers in one day into one and identical future schedule', () => {
    const config = { desiredRetention: 0.9 };
    const oneHint = [makeEvidenceForRating(1, 2, '2026-01-01T10:00:00.000Z')];
    const threeHints = [
      makeEvidenceForRating(1, 2, '2026-01-01T10:00:00.000Z'),
      makeEvidenceForRating(2, 2, '2026-01-01T10:03:00.000Z'),
      makeEvidenceForRating(3, 2, '2026-01-01T10:06:00.000Z'),
    ];
    const now = new Date('2026-01-01T10:06:00.000Z');

    const sOne = memoryFromEvidence(oneHint, { dayOf: utcDay, now, config });
    const sThree = memoryFromEvidence(threeHints, { dayOf: utcDay, now, config });
    expect(sThree).toEqual(sOne);
    expect(sOne).not.toBeNull();
    if (sOne === null) return;

    const firstDue = sOne.due.slice(0, 10);
    const followOne = runDueSchedule([3, 3, 3], 0.9, oneHint, firstDue);
    const followThree = runDueSchedule([3, 3, 3], 0.9, threeHints, firstDue);
    expect(followThree).toEqual(followOne);
  });

  it('uses the lowest rating of the day regardless of order within the day', () => {
    const config = { desiredRetention: 0.9 };
    const now = new Date('2026-01-01T10:10:00.000Z');
    const onlyMistake = memoryFromEvidence(
      [makeEvidenceForRating(1, 1, '2026-01-01T10:00:00.000Z')],
      { dayOf: utcDay, now, config },
    );
    const onlyCorrect = memoryFromEvidence(
      [makeEvidenceForRating(1, 3, '2026-01-01T10:00:00.000Z')],
      { dayOf: utcDay, now, config },
    );
    const mistakeThenCorrect = memoryFromEvidence(
      [
        makeEvidenceForRating(1, 1, '2026-01-01T10:00:00.000Z'),
        makeEvidenceForRating(2, 3, '2026-01-01T10:05:00.000Z'),
      ],
      { dayOf: utcDay, now, config },
    );
    const correctThenMistake = memoryFromEvidence(
      [
        makeEvidenceForRating(1, 3, '2026-01-01T10:00:00.000Z'),
        makeEvidenceForRating(2, 1, '2026-01-01T10:05:00.000Z'),
      ],
      { dayOf: utcDay, now, config },
    );

    expect(onlyMistake).not.toEqual(onlyCorrect);
    expect(mistakeThenCorrect).toEqual(onlyMistake);
    expect(correctThenMistake).toEqual(onlyMistake);
  });

  it('produces the exact same state regardless of input array order', () => {
    const config = { desiredRetention: 0.9 };
    const now = new Date('2026-01-25T18:00:00.000Z');
    const e1 = makeEvidenceForRating(1, 3, '2026-01-01T09:00:00.000Z');
    const e2 = makeEvidenceForRating(2, 3, '2026-01-04T11:00:00.000Z');
    const e3 = makeEvidenceForRating(3, 1, '2026-01-04T11:02:00.000Z');
    const e4 = makeEvidenceForRating(4, 2, '2026-01-10T14:00:00.000Z');
    const e5 = makeEvidenceForRating(5, 3, '2026-01-10T14:03:00.000Z');
    const e6 = makeEvidenceForRating(6, 3, '2026-01-25T12:00:00.000Z');
    const ordered: readonly MemoryEvidence[] = [e1, e2, e3, e4, e5, e6];
    const shuffled: readonly MemoryEvidence[] = [e5, e2, e6, e1, e3, e4];

    const fromOrdered = memoryFromEvidence(ordered, { dayOf: utcDay, now, config });
    const fromShuffled = memoryFromEvidence(shuffled, { dayOf: utcDay, now, config });
    const fromReversed = memoryFromEvidence([...ordered].reverse(), { dayOf: utcDay, now, config });

    expect(fromShuffled).toEqual(fromOrdered);
    expect(fromReversed).toEqual(fromOrdered);
  });

  it('groups days in the caller local time zone (UTC+2 boundary checks)', () => {
    const config = { desiredRetention: 0.9 };

    // 21:59Z -> 23:59 UTC+2 (Jan 1); 22:01Z -> 00:01 UTC+2 (Jan 2): two distinct local days.
    const twoLocalDays = memoryFromEvidence(
      [
        makeEvidenceForRating(1, 3, '2026-01-01T21:59:00.000Z'),
        makeEvidenceForRating(2, 3, '2026-01-01T22:01:00.000Z'),
      ],
      { dayOf: utcPlus2Day, now: new Date('2026-01-01T22:05:00.000Z'), config },
    );
    expect(twoLocalDays?.reps).toBe(2);
    expect(twoLocalDays?.last_review).toBe('2026-01-02T00:00:00.000Z');

    // 22:01Z on Jan 1 -> 00:01 UTC+2 (Jan 2); 21:59Z on Jan 2 -> 23:59 UTC+2 (Jan 2): one local day.
    const oneLocalDay = memoryFromEvidence(
      [
        makeEvidenceForRating(1, 3, '2026-01-01T22:01:00.000Z'),
        makeEvidenceForRating(2, 3, '2026-01-02T21:59:00.000Z'),
      ],
      { dayOf: utcPlus2Day, now: new Date('2026-01-02T22:05:00.000Z'), config },
    );
    expect(oneLocalDay?.reps).toBe(1);
    expect(oneLocalDay?.last_review).toBe('2026-01-02T00:00:00.000Z');
  });

  it('treats evidence dated after today as today without pushing due into the future', () => {
    const config = { desiredRetention: 0.9 };
    const now = new Date('2026-01-05T10:00:00.000Z');

    const fromFuture = memoryFromEvidence(
      [makeEvidenceForRating(1, 3, '2026-08-20T12:00:00.000Z')],
      { dayOf: utcDay, now, config },
    );
    const fromToday = memoryFromEvidence(
      [makeEvidenceForRating(1, 3, '2026-01-05T10:00:00.000Z')],
      { dayOf: utcDay, now, config },
    );

    expect(fromFuture).toEqual(fromToday);
    expect(fromFuture?.last_review).toBe('2026-01-05T00:00:00.000Z');
    expect(fromFuture?.due).toBe('2026-01-08T00:00:00.000Z');

    const mixedWithFutureMistake = memoryFromEvidence(
      [
        makeEvidenceForRating(1, 3, '2026-01-05T10:00:00.000Z'),
        makeEvidenceForRating(2, 1, '2026-08-20T12:00:00.000Z'),
      ],
      { dayOf: utcDay, now, config },
    );
    const todayMistake = memoryFromEvidence(
      [makeEvidenceForRating(1, 1, '2026-01-05T10:00:00.000Z')],
      { dayOf: utcDay, now, config },
    );
    expect(mixedWithFutureMistake).toEqual(todayMistake);
  });

  it('recomputing with a later now and the same evidence changes only updated_at', () => {
    const config = { desiredRetention: 0.9 };
    const evidence = [makeEvidenceForRating(1, 3, '2026-01-01T10:00:00.000Z')];

    const early = memoryFromEvidence(evidence, {
      dayOf: utcDay,
      now: new Date('2026-01-01T12:00:00.000Z'),
      config,
    });
    const later = memoryFromEvidence(evidence, {
      dayOf: utcDay,
      now: new Date('2026-01-20T15:30:00.000Z'),
      config,
    });

    expect(early).not.toBeNull();
    expect(later).not.toBeNull();
    if (early && later) {
      const { updated_at: u1, ...restEarly } = early;
      const { updated_at: u2, ...restLater } = later;
      expect(restLater).toEqual(restEarly);
      expect(u1).toBe('2026-01-01T12:00:00.000Z');
      expect(u2).toBe('2026-01-20T15:30:00.000Z');
    }
  });
});

describe('memoryFromEvidence — contracts, immutability, edge cases', () => {
  it('returns null for empty evidence', () => {
    expect(
      memoryFromEvidence([], { dayOf: utcDay, now: START, config: { desiredRetention: 0.9 } }),
    ).toBeNull();
  });

  it('parses with MemoryStateRow and stores midnight UTC dates for due and last_review', () => {
    const state = memoryFromEvidence([makeEvidenceForRating(1, 3, START.toISOString())], {
      dayOf: utcDay,
      now: START,
      config: { desiredRetention: 0.9 },
    });
    expect(state).not.toBeNull();
    if (state === null) return;

    const row = MemoryStateRow.parse({
      course_id: 'econ-101',
      concept_id: 'supply-demand',
      ...state,
    });
    expect(row.elapsed_days).toBe(0);
    expect(row.last_review).toBe('2026-01-01T00:00:00.000Z');
    expect(row.due).toBe('2026-01-04T00:00:00.000Z');
    expect(row.updated_at).toBe(START.toISOString());

    const rawRoundTripped: unknown = JSON.parse(JSON.stringify(state));
    const roundTripped = MemoryStateSchema.parse(rawRoundTripped);
    expect(roundTripped).toEqual(state);
  });

  it('does not mutate frozen inputs', () => {
    const config = Object.freeze({ desiredRetention: 0.9 });
    const evidence = Object.freeze([
      Object.freeze(makeEvidenceForRating(1, 3, '2026-01-01T10:00:00.000Z')),
      Object.freeze(makeEvidenceForRating(2, 2, '2026-01-04T10:00:00.000Z')),
    ]);
    const options = Object.freeze({
      dayOf: utcDay,
      now: new Date('2026-01-04T12:00:00.000Z'),
      config,
    });
    const snapshot = structuredClone(evidence);

    const a = memoryFromEvidence(evidence, options);
    const b = memoryFromEvidence(evidence, options);

    expect(a).toEqual(b);
    expect(evidence).toEqual(snapshot);
  });

  it('returns finite values after a year without reviews', () => {
    const oneYearLater = new Date('2027-01-01T10:00:00.000Z');
    const state = memoryFromEvidence(
      [
        makeEvidenceForRating(1, 3, '2026-01-01T10:00:00.000Z'),
        makeEvidenceForRating(2, 3, oneYearLater.toISOString()),
      ],
      { dayOf: utcDay, now: oneYearLater, config: { desiredRetention: 0.9 } },
    );

    expect(state).not.toBeNull();
    if (state === null) return;

    expect(Number.isFinite(state.stability)).toBe(true);
    expect(Number.isFinite(state.difficulty)).toBe(true);
    expect(Number.isFinite(state.scheduled_days)).toBe(true);
    expect(state.stability).toBeGreaterThan(0);
    expect(state.scheduled_days).toBeGreaterThan(0);
    const parsed = MemoryStateRow.safeParse({ course_id: 'c1', concept_id: 'k1', ...state });
    expect(parsed.success).toBe(true);
  });

  it('throws RangeError for invalid Date, created_at, or non-calendar dayOf results', () => {
    const config = { desiredRetention: 0.9 };
    const validEvidence = [makeEvidenceForRating(1, 3, START.toISOString())];

    expect(() =>
      memoryFromEvidence(validEvidence, { dayOf: utcDay, now: new Date(Number.NaN), config }),
    ).toThrow(RangeError);
    expect(() =>
      memoryFromEvidence(validEvidence, { dayOf: () => '2026-02-30', now: START, config }),
    ).toThrow(RangeError);
    expect(() =>
      memoryFromEvidence(validEvidence, { dayOf: () => '2026-02-29', now: START, config }),
    ).toThrow(RangeError);
    expect(() =>
      memoryFromEvidence([makeEvidenceForRating(1, 3, 'not-a-timestamp')], {
        dayOf: utcDay,
        now: START,
        config,
      }),
    ).toThrow(RangeError);
    expect(() =>
      memoryFromEvidence(validEvidence, {
        dayOf: (at) => (at.getTime() === START.getTime() ? '2026-13-01' : utcDay(at)),
        now: new Date('2026-01-02T10:00:00.000Z'),
        config,
      }),
    ).toThrow(RangeError);
  });
});

describe('recallProbability, isFading, isDue', () => {
  it('handles null and New states as 0 probability, not fading, and not due', () => {
    const config = { desiredRetention: 0.9, fadingThreshold: 0.85 };
    const newState = makeNewState(START);

    expect(recallProbability(null, START_DAY, config)).toBe(0);
    expect(recallProbability(newState, START_DAY, config)).toBe(0);
    expect(isFading(null, START_DAY, config)).toBe(false);
    expect(isFading(newState, START_DAY, config)).toBe(false);
    expect(isDue(null, START_DAY)).toBe(false);
    expect(isDue(newState, START_DAY)).toBe(false);
  });

  it('returns 1 before/at last_review and decreases monotonically over days', () => {
    const config = { desiredRetention: 0.9 };
    const state = memoryFromEvidence([makeEvidenceForRating(1, 3, START.toISOString())], {
      dayOf: utcDay,
      now: START,
      config,
    });
    expect(state).not.toBeNull();
    if (state === null) return;

    expect(recallProbability(state, '2025-12-31', config)).toBe(1);
    expect(recallProbability(state, '2026-01-01', config)).toBe(1);

    const pAtDue = recallProbability(state, state.due.slice(0, 10), config);
    const pAt15d = recallProbability(state, '2026-01-16', config);
    const pAt60d = recallProbability(state, '2026-03-02', config);
    const pAt365d = recallProbability(state, '2027-01-01', config);

    for (const p of [pAtDue, pAt15d, pAt60d, pAt365d]) {
      expect(Number.isFinite(p)).toBe(true);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
    }

    expect(pAtDue).toBeLessThan(1);
    expect(pAt15d).toBeLessThan(pAtDue);
    expect(pAt60d).toBeLessThan(pAt15d);
    expect(pAt365d).toBeLessThan(pAt60d);
  });

  it('evaluates isFading strictly below fadingThreshold on both sides', () => {
    const state = memoryFromEvidence([makeEvidenceForRating(1, 3, START.toISOString())], {
      dayOf: utcDay,
      now: START,
      config: { desiredRetention: 0.9 },
    });
    expect(state).not.toBeNull();
    if (state === null) return;

    const probeDay: IsoDate = '2026-01-11';
    const p = recallProbability(state, probeDay, { desiredRetention: 0.9 });

    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(1);

    expect(isFading(state, probeDay, { desiredRetention: 0.9, fadingThreshold: p })).toBe(false);
    expect(isFading(state, probeDay, { desiredRetention: 0.9, fadingThreshold: p - 1e-6 })).toBe(
      false,
    );
    expect(isFading(state, probeDay, { desiredRetention: 0.9, fadingThreshold: p + 1e-6 })).toBe(
      true,
    );

    expect(isFading(state, START_DAY, { desiredRetention: 0.9, fadingThreshold: 0.85 })).toBe(
      false,
    );
    expect(recallProbability(state, '2026-05-01', { desiredRetention: 0.9 })).toBeLessThan(0.85);
    expect(isFading(state, '2026-05-01', { desiredRetention: 0.9, fadingThreshold: 0.85 })).toBe(
      true,
    );
  });

  it('evaluates isDue as false the day before and true on the due day and after', () => {
    const state = memoryFromEvidence([makeEvidenceForRating(1, 3, START.toISOString())], {
      dayOf: utcDay,
      now: START,
      config: { desiredRetention: 0.9 },
    });
    expect(state).not.toBeNull();
    if (state === null) return;

    expect(state.due.slice(0, 10)).toBe('2026-01-04');
    expect(isDue(state, '2026-01-03')).toBe(false);
    expect(isDue(state, '2026-01-04')).toBe(true);
    expect(isDue(state, '2026-01-05')).toBe(true);
  });

  it('throws RangeError when today is not a valid calendar date', () => {
    const state = memoryFromEvidence([makeEvidenceForRating(1, 3, START.toISOString())], {
      dayOf: utcDay,
      now: START,
      config: { desiredRetention: 0.9 },
    });
    const fadeCfg = { desiredRetention: 0.9, fadingThreshold: 0.85 };

    for (const invalidDay of ['2026-02-29', '2026-02-30', '2026-13-01', '2026-1-1', 'bad']) {
      expect(() => recallProbability(state, invalidDay, { desiredRetention: 0.9 })).toThrow(
        RangeError,
      );
      expect(() => recallProbability(null, invalidDay, { desiredRetention: 0.9 })).toThrow(
        RangeError,
      );
      expect(() => isFading(state, invalidDay, fadeCfg)).toThrow(RangeError);
      expect(() => isFading(null, invalidDay, fadeCfg)).toThrow(RangeError);
      expect(() => isDue(state, invalidDay)).toThrow(RangeError);
      expect(() => isDue(null, invalidDay)).toThrow(RangeError);
    }
  });
});
