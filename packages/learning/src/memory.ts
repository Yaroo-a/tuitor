// Pure, deterministic FSRS spaced-repetition memory functions (LEARN-04).
// No database, no filesystem, and no system clock (`now: Date` is always explicit).
import type {
  EvidenceRow,
  FsrsRating,
  FsrsState,
  IsoDate,
  LearningConfig,
  MemoryStateRow,
} from '@tutor/contracts';
import { FSRS, createEmptyCard, type Card } from 'ts-fsrs';

/**
 * FSRS memory state of one concept without storage keys (`course_id`, `concept_id`).
 * `due` and `last_review` store the student's local calendar dates written as midnight UTC
 * (`YYYY-MM-DDT00:00:00.000Z`).
 */
export type MemoryState = Omit<MemoryStateRow, 'course_id' | 'concept_id'>;

/** Minimal practice evidence slice needed to compute a concept's FSRS memory state. */
export type MemoryEvidence = Pick<
  EvidenceRow,
  'id' | 'verdict' | 'confidence' | 'hint_level' | 'created_at'
>;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertValidDate(date: Date, label: string): void {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new RangeError(`Invalid "${label}" Date: expected a valid finite Date.`);
  }
}

function parseIsoTimestamp(iso: string, label: string): Date {
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.getTime())) {
    throw new RangeError(`Invalid "${label}" ISO timestamp: "${iso}".`);
  }
  return parsed;
}

function parseCalendarDate(day: string, label: string): Date {
  if (!ISO_DATE_RE.test(day)) {
    throw new RangeError(`Invalid "${label}" calendar date: "${day}". Expected YYYY-MM-DD.`);
  }
  const parsed = new Date(`${day}T00:00:00.000Z`);
  // Reject non-existent dates (e.g. 2026-02-29, 2026-04-31) that Date.parse rolls forward.
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) {
    throw new RangeError(`Invalid "${label}" calendar date: "${day}". Expected a real date.`);
  }
  return parsed;
}

function createScheduler(desiredRetention: number): FSRS {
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
  const due = parseIsoTimestamp(state.due, 'due');
  const lastReview =
    state.last_review !== null ? parseIsoTimestamp(state.last_review, 'last_review') : null;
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
 * Recomputes a concept's FSRS memory state from its full evidence history, grouping by the
 * student's local calendar day (`dayOf`) so each day counts as at most one review (using the
 * lowest rating of that day). Evidence dated after `dayOf(now)` is clamped to today.
 *
 * In the returned state, `due` and `last_review` are the student's local calendar dates written as
 * midnight UTC (`YYYY-MM-DDT00:00:00.000Z`), `updated_at` is `now`, and `elapsed_days` is `0`.
 * Returns `null` when `evidence` is empty.
 */
export function memoryFromEvidence(
  evidence: readonly MemoryEvidence[],
  options: {
    readonly dayOf: (at: Date) => IsoDate;
    readonly now: Date;
    readonly config: Pick<LearningConfig, 'desiredRetention'>;
  },
): MemoryState | null {
  assertValidDate(options.now, 'now');
  const today = options.dayOf(new Date(options.now.getTime()));
  const todayDate = parseCalendarDate(today, 'dayOf(now)');
  if (evidence.length === 0) {
    return null;
  }

  const byDay = new Map<IsoDate, { readonly date: Date; rating: FsrsRating }>();
  for (const item of evidence) {
    const createdAt = parseIsoTimestamp(item.created_at, 'created_at');
    const rawDay = options.dayOf(createdAt);
    const rawDate = parseCalendarDate(rawDay, 'dayOf(created_at)');
    const effectiveDay = rawDay > today ? today : rawDay;
    const effectiveDate = rawDay > today ? todayDate : rawDate;
    const rating = ratingForEvidence(item);
    const existing = byDay.get(effectiveDay);
    if (existing === undefined) {
      byDay.set(effectiveDay, { date: effectiveDate, rating });
    } else if (rating < existing.rating) {
      existing.rating = rating;
    }
  }

  const days = [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const scheduler = createScheduler(options.config.desiredRetention);
  let card: Card | null = null;
  for (const [, entry] of days) {
    // Use midnight UTC of each local day so ts-fsrs UTC day math matches local days across DST.
    card = scheduler.next(card ?? createEmptyCard(entry.date), entry.date, entry.rating).card;
  }
  if (card === null) {
    return null;
  }

  return {
    due: card.due.toISOString(),
    stability: card.stability,
    difficulty: card.difficulty,
    elapsed_days: 0,
    scheduled_days: card.scheduled_days,
    learning_steps: card.learning_steps,
    reps: card.reps,
    lapses: card.lapses,
    state: toFsrsState(card.state),
    last_review: card.last_review !== undefined ? card.last_review.toISOString() : null,
    updated_at: options.now.toISOString(),
  };
}

/**
 * Computes estimated recall probability in `[0, 1]` on local calendar date `today`.
 * Returns `0` for `null` or `New` (`state === 0`), and `1` when `today` precedes `last_review`.
 */
export function recallProbability(
  state: MemoryState | null,
  today: IsoDate,
  config: Pick<LearningConfig, 'desiredRetention'>,
): number {
  const todayDate = parseCalendarDate(today, 'today');
  if (state === null || state.state === 0) {
    return 0;
  }
  const { card, lastReview } = toCard(state);
  if (lastReview !== null && todayDate.getTime() < lastReview.getTime()) {
    return 1;
  }
  const scheduler = createScheduler(config.desiredRetention);
  const raw = scheduler.retrievability(card, todayDate);
  if (!Number.isFinite(raw)) {
    return 0;
  }
  return Math.min(1, Math.max(0, raw));
}

/**
 * Returns `true` when `state` is non-null, not `New`, and recall probability on `today` is below
 * `config.fadingThreshold`.
 */
export function isFading(
  state: MemoryState | null,
  today: IsoDate,
  config: Pick<LearningConfig, 'desiredRetention' | 'fadingThreshold'>,
): boolean {
  const probability = recallProbability(state, today, config);
  if (state === null || state.state === 0) {
    return false;
  }
  return probability < config.fadingThreshold;
}

/**
 * Returns `true` when `state` is non-null, not `New`, and `today` is on or after the due date.
 */
export function isDue(state: MemoryState | null, today: IsoDate): boolean {
  parseCalendarDate(today, 'today');
  if (state === null || state.state === 0) {
    return false;
  }
  const due = parseIsoTimestamp(state.due, 'due');
  return due.toISOString().slice(0, 10) <= today;
}
