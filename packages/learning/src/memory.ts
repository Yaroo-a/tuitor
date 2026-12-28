// Pure, deterministic FSRS spaced-repetition memory functions (LEARN-04).
// No database, no filesystem, and no system clock (`now: Date` is always explicit).
import type {
  EvidenceRow,
  FsrsRating,
  FsrsState,
  LearningConfig,
  MemoryStateRow,
} from '@tutor/contracts';
import { FSRS, createEmptyCard, type Card } from 'ts-fsrs';

/** FSRS memory state of one concept without storage keys (`course_id`, `concept_id`). */
export type MemoryState = Omit<MemoryStateRow, 'course_id' | 'concept_id'>;

function assertValidDate(date: Date, label: string): void {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new RangeError(`Invalid "${label}" Date: expected a valid finite Date.`);
  }
}

function parseIsoDate(iso: string, label: string): Date {
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.getTime())) {
    throw new RangeError(`Invalid "${label}" ISO timestamp in MemoryState: "${iso}".`);
  }
  return parsed;
}

function createScheduler(desiredRetention: number): FSRS {
  if (!Number.isFinite(desiredRetention) || desiredRetention <= 0 || desiredRetention > 1) {
    throw new RangeError(
      `Invalid desiredRetention: ${String(desiredRetention)}. Expected a finite number in (0, 1].`,
    );
  }
  return new FSRS({
    request_retention: desiredRetention,
    enable_fuzz: false,
    enable_short_term: false,
  });
}

function toFsrsState(state: Card['state']): FsrsState {
  // Widen to `number` so `switch` stays free of enum-comparison warnings and type assertions.
  const code: number = state;
  switch (code) {
    case 0:
      return 0;
    case 1:
      return 1;
    case 2:
      return 2;
    case 3:
      return 3;
    default:
      throw new RangeError(`Unexpected FSRS card state: ${String(code)}.`);
  }
}

function toCard(state: MemoryState): { readonly card: Card; readonly lastReview: Date | null } {
  const due = parseIsoDate(state.due, 'due');
  const lastReview =
    state.last_review !== null ? parseIsoDate(state.last_review, 'last_review') : null;
  const card: Card = {
    due,
    stability: state.stability,
    difficulty: state.difficulty,
    scheduled_days: state.scheduled_days,
    learning_steps: state.learning_steps,
    reps: state.reps,
    lapses: state.lapses,
    state: state.state,
    ...(lastReview !== null ? { last_review: lastReview } : {}),
  };
  return { card, lastReview };
}

/**
 * Maps one practice evidence record to an FSRS rating (`1` Again, `2` Hard, `3` Good).
 * First matching rule wins.
 */
export function ratingForEvidence(
  evidence: Pick<EvidenceRow, 'verdict' | 'confidence' | 'hint_level'>,
): FsrsRating {
  if (evidence.verdict === 'wrong') return 1;
  if (evidence.hint_level === 'solved_step') return 1;
  if (evidence.verdict === 'partial') return 2;
  if (evidence.hint_level === 'hint' || evidence.hint_level === 'direction') return 2;
  if (evidence.confidence === 'guessing') return 2;
  // Rating 4 (Easy) is never produced: one answer is not enough evidence for a longer interval.
  return 3;
}

/**
 * Advances FSRS memory state by one review at `now`, returning a fresh `MemoryState`.
 * Never mutates `previous`. If `now` precedes `previous.last_review` (clock moved back),
 * `last_review` is used for FSRS scheduling while `updated_at` still records `now`.
 */
export function reviewMemory(
  previous: MemoryState | null,
  rating: FsrsRating,
  now: Date,
  config: Pick<LearningConfig, 'desiredRetention'>,
): MemoryState {
  assertValidDate(now, 'now');
  const scheduler = createScheduler(config.desiredRetention);

  let card: Card;
  let reviewAt: Date;
  if (previous === null) {
    reviewAt = new Date(now.getTime());
    card = createEmptyCard(reviewAt);
  } else {
    const converted = toCard(previous);
    card = converted.card;
    const { lastReview } = converted;
    reviewAt =
      lastReview !== null && now.getTime() < lastReview.getTime()
        ? new Date(lastReview.getTime())
        : new Date(now.getTime());
  }

  const { card: nextCard } = scheduler.next(card, reviewAt, rating);
  return {
    due: nextCard.due.toISOString(),
    stability: nextCard.stability,
    difficulty: nextCard.difficulty,
    elapsed_days: 0,
    scheduled_days: nextCard.scheduled_days,
    learning_steps: nextCard.learning_steps,
    reps: nextCard.reps,
    lapses: nextCard.lapses,
    state: toFsrsState(nextCard.state),
    last_review: nextCard.last_review !== undefined ? nextCard.last_review.toISOString() : null,
    updated_at: now.toISOString(),
  };
}

/**
 * Computes estimated recall probability in `[0, 1]` at `now`.
 * Returns `0` for `null` or `New` (`state === 0`), and `1` when `now` precedes `last_review`.
 */
export function recallProbability(
  state: MemoryState | null,
  now: Date,
  config: Pick<LearningConfig, 'desiredRetention'>,
): number {
  assertValidDate(now, 'now');
  const scheduler = createScheduler(config.desiredRetention);
  if (state === null || state.state === 0) {
    return 0;
  }
  const { card, lastReview } = toCard(state);
  if (lastReview !== null && now.getTime() < lastReview.getTime()) {
    return 1;
  }
  const raw = scheduler.retrievability(card, new Date(now.getTime()));
  if (!Number.isFinite(raw)) {
    return 0;
  }
  return Math.min(1, Math.max(0, raw));
}

/**
 * Returns `true` when `state` is non-null, not `New`, and recall probability at `now` is below
 * `config.fadingThreshold`.
 */
export function isFading(
  state: MemoryState | null,
  now: Date,
  config: Pick<LearningConfig, 'desiredRetention' | 'fadingThreshold'>,
): boolean {
  assertValidDate(now, 'now');
  if (!Number.isFinite(config.fadingThreshold)) {
    throw new RangeError(
      `Invalid fadingThreshold: ${String(config.fadingThreshold)}. Expected a finite number.`,
    );
  }
  if (state === null || state.state === 0) {
    return false;
  }
  return recallProbability(state, now, config) < config.fadingThreshold;
}

/**
 * Returns `true` when `state` is non-null, not `New`, and `due <= now`.
 */
export function isDue(state: MemoryState | null, now: Date): boolean {
  assertValidDate(now, 'now');
  if (state === null || state.state === 0) {
    return false;
  }
  const due = parseIsoDate(state.due, 'due');
  return due.getTime() <= now.getTime();
}
