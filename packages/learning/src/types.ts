// Shared error, issue, cycle, and canonical edge types for concept graph core (LEARN-01).
// Contract shapes (`ConceptsFile`, `ConceptNode`, `ConceptEdge`, `ConceptEdgeRelation`)
// live in `@tutor/contracts` and are imported directly from there.
import type { ConceptEdgeRelation } from '@tutor/contracts';

/** Canonical edge stored inside a built `ConceptGraph` (`relation` is always explicit). */
export interface NormalizedConceptEdge {
  readonly from: string;
  readonly to: string;
  readonly relation: ConceptEdgeRelation;
}

/** One step inside a reported prerequisite cycle. */
export interface ConceptCycleStep {
  readonly id: string;
  readonly title: string;
}

/** One schema validation issue with a dotted path (e.g. `edges.0.to`). */
export interface ValidationIssue {
  readonly path: string;
  readonly message: string;
}

export const CONCEPT_GRAPH_ERROR_CODES = [
  'not_found',
  'too_large',
  'read_failed',
  'write_failed',
  'invalid_json',
  'invalid_schema',
  'course_mismatch',
  'cycle',
  'unknown_concept',
] as const;
export type ConceptGraphErrorCode = (typeof CONCEPT_GRAPH_ERROR_CODES)[number];

export interface ConceptGraphErrorOptions {
  readonly cycle?: readonly ConceptCycleStep[] | undefined;
  readonly issues?: readonly ValidationIssue[] | undefined;
  readonly conceptId?: string | undefined;
  readonly expectedCourseId?: string | undefined;
  readonly actualCourseId?: string | undefined;
}

/** Typed error thrown or returned by concept graph operations, file IO, and DB sync. */
export class ConceptGraphError extends Error {
  override readonly name = 'ConceptGraphError';
  readonly code: ConceptGraphErrorCode;
  readonly cycle?: readonly ConceptCycleStep[];
  readonly issues?: readonly ValidationIssue[];
  readonly conceptId?: string;
  readonly expectedCourseId?: string;
  readonly actualCourseId?: string;

  constructor(
    code: ConceptGraphErrorCode,
    message: string,
    options: ConceptGraphErrorOptions = {},
  ) {
    super(message);
    this.code = code;
    if (options.cycle !== undefined) this.cycle = options.cycle;
    if (options.issues !== undefined) this.issues = options.issues;
    if (options.conceptId !== undefined) this.conceptId = options.conceptId;
    if (options.expectedCourseId !== undefined) this.expectedCourseId = options.expectedCourseId;
    if (options.actualCourseId !== undefined) this.actualCourseId = options.actualCourseId;
  }
}

/** Type guard for `ConceptGraphError`. */
export function isConceptGraphError(value: unknown): value is ConceptGraphError {
  return value instanceof ConceptGraphError;
}

/** Formats a concrete cycle as `Title (id) -> Title (id) -> ...`. */
export function formatCycle(cycle: readonly ConceptCycleStep[]): string {
  return cycle.map((step) => `${step.title} (${step.id})`).join(' -> ');
}

/** Formats validation issues into a compact single-line summary. */
export function formatValidationIssues(issues: readonly ValidationIssue[]): string {
  return issues
    .slice(0, 10)
    .map((issue) => `${issue.path.length > 0 ? issue.path : '(root)'}: ${issue.message}`)
    .join('; ');
}
