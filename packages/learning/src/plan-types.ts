// Shared error and normalization types for course plan operations and storage (PLAN-01).
// Contract shapes (`CoursePlanFile`, `PlanTopic`, `PlanLesson`, `PlanDeadlineLink`)
// live in `@tutor/contracts` and are imported directly from there.
import type { ValidationIssue } from './types.js';

export const PLAN_ERROR_CODES = [
  'not_found',
  'too_large',
  'read_failed',
  'write_failed',
  'invalid_json',
  'invalid_schema',
  'course_mismatch',
  'item_not_found',
  'invalid_order',
  'locked_item',
  'unfinished_lessons',
  'id_conflict',
  'conflict',
] as const;
export type PlanErrorCode = (typeof PLAN_ERROR_CODES)[number];

export interface PlanErrorOptions {
  readonly issues?: readonly ValidationIssue[] | undefined;
  readonly expectedCourseId?: string | undefined;
  readonly actualCourseId?: string | undefined;
  readonly itemId?: string | undefined;
  readonly conflictingId?: string | undefined;
  readonly table?: 'plan_items' | 'deadlines' | undefined;
  readonly cause?: unknown;
}

/** Typed error thrown or returned by plan operations, file IO, and DB sync. */
export class PlanError extends Error {
  override readonly name = 'PlanError';
  readonly code: PlanErrorCode;
  readonly issues?: readonly ValidationIssue[];
  readonly expectedCourseId?: string;
  readonly actualCourseId?: string;
  readonly itemId?: string;
  readonly conflictingId?: string;
  readonly table?: 'plan_items' | 'deadlines';

  constructor(code: PlanErrorCode, message: string, options: PlanErrorOptions = {}) {
    if (options.cause !== undefined) {
      super(message, { cause: options.cause });
    } else {
      super(message);
    }
    this.code = code;
    if (options.issues !== undefined) this.issues = options.issues;
    if (options.expectedCourseId !== undefined) this.expectedCourseId = options.expectedCourseId;
    if (options.actualCourseId !== undefined) this.actualCourseId = options.actualCourseId;
    if (options.itemId !== undefined) this.itemId = options.itemId;
    if (options.conflictingId !== undefined) this.conflictingId = options.conflictingId;
    if (options.table !== undefined) this.table = options.table;
  }
}

/** Type guard for `PlanError`. */
export function isPlanError(value: unknown): value is PlanError {
  return value instanceof PlanError;
}

/** Normalization applied when loading or applying a plan (e.g. `done` without `locked`). */
export interface PlanNormalization {
  readonly kind: 'locked_done_item';
  readonly itemKind: 'topic' | 'lesson';
  readonly itemId: string;
}
