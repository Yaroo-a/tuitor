// SQLite row schemas (zod 4 strict objects) mirroring the SQL files in `migrations/`.
//
// Column names stay in `snake_case` to match raw rows returned by `better-sqlite3` and
// `node:sqlite`, so repositories in `packages/storage` can parse query results directly.
// Reuses shared enums/atoms from `material.ts`, `board.ts`, `mcp.ts`, `lesson.ts`, and `learning.ts`.
import { z } from 'zod';
import {
  BoardElementId,
  CheckType,
  ChoiceOption,
  MicroTaskId,
  NumberTolerance,
  NumberUnit,
  ShiftDirection,
} from '../board.js';
import { EntityId, LocalId } from '../ids.js';
import {
  ConceptEdgeRelation,
  ConceptId,
  ConceptState,
  Confidence,
  PlanItemStatus,
  ReviewFormat,
  ReviewItem,
} from '../learning.js';
import { HintLevel, LessonId, LessonStatus, StageId, VerdictStatus } from '../lesson.js';
import { MaterialKind } from '../material.js';
import { CourseId, SafeMaterialPath } from '../mcp.js';
import { MaterialPath } from '../source.js';

// ---------------------------------------------------------------------------
// Shared column atoms
// ---------------------------------------------------------------------------

/** Canonical ISO-8601 UTC timestamp with millisecond precision (`YYYY-MM-DDTHH:MM:SS.SSSZ`). */
export const IsoTimestamp = z.iso
  .datetime({ precision: 3 })
  .describe('ISO-8601 UTC timestamp with milliseconds, e.g. "2026-12-21T08:30:00.000Z".');
export type IsoTimestamp = z.infer<typeof IsoTimestamp>;

/** SQLite boolean stored as INTEGER `0` or `1`. */
export const SqliteBool = z.union([z.literal(0), z.literal(1)]);
export type SqliteBool = z.infer<typeof SqliteBool>;

function jsonText(expectedType: 'object' | 'array'): z.ZodString {
  return z.string().refine((raw) => {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (expectedType === 'array') return Array.isArray(parsed);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
    } catch {
      return false;
    }
  }, `expected valid JSON ${expectedType}`);
}

const JsonObjectText = jsonText('object');
const JsonArrayText = jsonText('array');
const SafeMaterialPathArray = z.array(SafeMaterialPath);
const ConceptIdArray = z.array(ConceptId);

const MaterialRefsJsonText = z.string().refine((raw) => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return SafeMaterialPathArray.safeParse(parsed).success;
  } catch {
    return false;
  }
}, 'expected JSON array of safe relative material paths');

const ConceptIdsJsonText = z.string().refine((raw) => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return ConceptIdArray.safeParse(parsed).success;
  } catch {
    return false;
  }
}, 'expected JSON array of concept slug ids');

const CountryCode = z
  .string()
  .regex(/^[A-Z]{2}$/, 'expected a 2-letter uppercase code like "UA", "US", "EU"');

const Year = z.int().min(1800).max(2100);

// ---------------------------------------------------------------------------
// Column enums (aligned with CONTRACT-04 and CONTRACT-05)
// ---------------------------------------------------------------------------

export const TranscriptStatus = z.enum(['manual', 'auto', 'missing', 'reconciled']);
export type TranscriptStatus = z.infer<typeof TranscriptStatus>;

export const ConceptManualOverride = z.enum(['skip', 'deepen']);
export type ConceptManualOverride = z.infer<typeof ConceptManualOverride>;

export const DeadlineKind = z.enum(['assignment', 'midterm', 'final', 'quiz', 'other']);
export type DeadlineKind = z.infer<typeof DeadlineKind>;

export const DeadlineSource = z.enum(['moodle', 'manual']);
export type DeadlineSource = z.infer<typeof DeadlineSource>;

export const PlanItemKind = z.enum(['topic', 'lesson']);
export type PlanItemKind = z.infer<typeof PlanItemKind>;

export const CheckedBy = z.enum(['code', 'model']);
export type CheckedBy = z.infer<typeof CheckedBy>;

/** Matches `ts-fsrs` `State`: 0 = New, 1 = Learning, 2 = Review, 3 = Relearning. */
export const FsrsState = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
export type FsrsState = z.infer<typeof FsrsState>;

/** Matches `ts-fsrs` `Rating`: 1 = Again, 2 = Hard, 3 = Good, 4 = Easy. */
export const FsrsRating = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export type FsrsRating = z.infer<typeof FsrsRating>;

export const MisconceptionStatus = z.enum(['open', 'resolved', 'dismissed']);
export type MisconceptionStatus = z.infer<typeof MisconceptionStatus>;

export const SyncSourceKind = z.enum([
  'moodle_file',
  'moodle_link',
  'moodle_assignment',
  'moodle_deadline',
  'youtube',
  'local_index',
]);
export type SyncSourceKind = z.infer<typeof SyncSourceKind>;

export const SyncStatus = z.enum(['ok', 'pending', 'missing', 'error']);
export type SyncStatus = z.infer<typeof SyncStatus>;

export const DataSourceKind = z.enum(['worldbank', 'fred', 'nbu']);
export type DataSourceKind = z.infer<typeof DataSourceKind>;

// ---------------------------------------------------------------------------
// Review item payload schema (discriminated by `check`, mirroring CONTRACT-04)
// ---------------------------------------------------------------------------

export const NumberReviewPayload = z.strictObject({
  check: z.literal('number'),
  unit: NumberUnit.optional(),
  /** Optional absolute tolerance; when absent, `@tutor/checkers` applies its documented default. */
  tolerance: NumberTolerance.optional(),
  expectedAnswer: z.strictObject({
    check: z.literal('number'),
    value: z.number(),
  }),
});

export const DirectionReviewPayload = z.strictObject({
  check: z.literal('direction'),
  directions: z.array(ShiftDirection).min(2),
  expectedAnswer: z.strictObject({
    check: z.literal('direction'),
    value: ShiftDirection,
  }),
});

export const ChoiceReviewPayload = z.strictObject({
  check: z.literal('choice'),
  options: z.array(ChoiceOption).min(2).max(8),
  expectedAnswer: z.strictObject({
    check: z.literal('choice'),
    optionId: LocalId,
  }),
});

export const FreehandReviewPayload = z.strictObject({
  check: z.literal('freehand'),
});

/**
 * Structured payload for `review_items.payload_json`, discriminated by `check`.
 * Code-checked variants carry the data required for local checking; `freehand` forbids it.
 */
export const ReviewItemPayload = z
  .discriminatedUnion('check', [
    NumberReviewPayload,
    DirectionReviewPayload,
    ChoiceReviewPayload,
    FreehandReviewPayload,
  ])
  .superRefine((item, ctx) => {
    if (item.check === 'direction') {
      if (new Set(item.directions).size !== item.directions.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'directions must be unique',
          path: ['directions'],
        });
      }
      if (!item.directions.includes(item.expectedAnswer.value)) {
        ctx.addIssue({
          code: 'custom',
          message: 'expectedAnswer.value must be one of directions',
          path: ['expectedAnswer', 'value'],
        });
      }
    } else if (item.check === 'choice') {
      const optionIds = item.options.map((o) => o.id);
      if (new Set(optionIds).size !== optionIds.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'option ids must be unique',
          path: ['options'],
        });
      }
      if (!optionIds.includes(item.expectedAnswer.optionId)) {
        ctx.addIssue({
          code: 'custom',
          message: 'expectedAnswer.optionId must be one of options[].id',
          path: ['expectedAnswer', 'optionId'],
        });
      }
    }
  });
export type ReviewItemPayload = z.infer<typeof ReviewItemPayload>;

const REVIEW_ROW_RESERVED_KEYS = [
  'id',
  'conceptId',
  'format',
  'prompt',
  'estimatedSeconds',
] as const;

// ---------------------------------------------------------------------------
// Table row schemas
// ---------------------------------------------------------------------------

export const CourseRow = z.strictObject({
  id: CourseId,
  title: z.string().min(1),
  moodle_course_id: z.string().nullable(),
  syllabus_rel_path: SafeMaterialPath.nullable().describe(
    'Syllabus path relative to the course directory (e.g. "syllabus.pdf" or "slides/syllabus.pdf").',
  ),
  created_at: IsoTimestamp,
  updated_at: IsoTimestamp,
});
export type CourseRow = z.infer<typeof CourseRow>;

export const MaterialRow = z.strictObject({
  id: z.int(),
  course_id: CourseId,
  kind: MaterialKind,
  rel_path: SafeMaterialPath.describe(
    'Material file path relative to the course directory (e.g. "slides/lecture5.pdf").',
  ),
  page_number: z.int().min(1).nullable(),
  title: z.string(),
  content_text: z.string(),
  source_url: z.string().nullable(),
  sha256: z.string().nullable(),
  transcript_status: TranscriptStatus.nullable(),
  metadata_json: JsonObjectText,
  created_at: IsoTimestamp,
  updated_at: IsoTimestamp,
});
export type MaterialRow = z.infer<typeof MaterialRow>;

/** Projection of `materials_fts` virtual table rows. */
export const MaterialFtsRow = z.strictObject({
  rowid: z.int(),
  title: z.string(),
  content_text: z.string(),
});
export type MaterialFtsRow = z.infer<typeof MaterialFtsRow>;

export const ConceptRow = z.strictObject({
  course_id: CourseId,
  id: ConceptId,
  title: z.string().min(1),
  description: z.string(),
  status: ConceptState,
  understanding: z.number().min(0).max(100),
  manual_override: ConceptManualOverride.nullable(),
  sources_json: JsonArrayText,
  created_at: IsoTimestamp,
  updated_at: IsoTimestamp,
});
export type ConceptRow = z.infer<typeof ConceptRow>;

export const ConceptEdgeRow = z
  .strictObject({
    course_id: CourseId,
    concept_id: ConceptId,
    prerequisite_id: ConceptId,
    relation: ConceptEdgeRelation,
    created_at: IsoTimestamp,
  })
  .refine((r) => r.concept_id !== r.prerequisite_id, 'concept cannot depend on itself');
export type ConceptEdgeRow = z.infer<typeof ConceptEdgeRow>;

/**
 * Deadline or exam date row.
 * Mapping with MCP `IsoDate` (`YYYY-MM-DD` in `mcp.ts`):
 * - DB -> MCP: use the UTC calendar prefix `due_at.slice(0, 10)`.
 * - MCP -> DB (date-only input): default to `${date}T23:59:59.000Z` unless preserving an
 *   existing Moodle timestamp for the same deadline.
 */
export const DeadlineRow = z.strictObject({
  id: EntityId,
  course_id: CourseId,
  title: z.string().min(1),
  kind: DeadlineKind,
  source: DeadlineSource,
  external_id: z.string().nullable(),
  due_at: IsoTimestamp,
  notes: z.string().nullable(),
  created_at: IsoTimestamp,
  updated_at: IsoTimestamp,
});
export type DeadlineRow = z.infer<typeof DeadlineRow>;

export const CoursePlanRow = z.strictObject({
  course_id: CourseId,
  version: z.int().min(1),
  plan_rel_path: SafeMaterialPath.nullable().describe(
    'Plan file path relative to the course directory (e.g. "plan.json").',
  ),
  last_synced_at: IsoTimestamp.nullable(),
  updated_at: IsoTimestamp,
});
export type CoursePlanRow = z.infer<typeof CoursePlanRow>;

export const PlanItemRow = z.strictObject({
  id: EntityId,
  course_id: CourseId,
  parent_id: EntityId.nullable(),
  kind: PlanItemKind,
  title: z.string().min(1),
  position: z.int().min(0),
  status: PlanItemStatus,
  locked: SqliteBool,
  deadline_id: EntityId.nullable(),
  concept_ids_json: ConceptIdsJsonText,
  material_refs_json: MaterialRefsJsonText,
  notes: z.string().nullable(),
  created_at: IsoTimestamp,
  updated_at: IsoTimestamp,
});
export type PlanItemRow = z.infer<typeof PlanItemRow>;

export const LessonRow = z.strictObject({
  id: LessonId,
  course_id: CourseId,
  plan_item_id: EntityId.nullable(),
  template_id: z.string().trim().min(1).max(128),
  title: z.string().min(1),
  status: LessonStatus,
  current_stage: StageId.nullable(),
  provider_id: z.string().nullable(),
  lesson_rel_path: SafeMaterialPath.nullable().describe(
    'Saved lesson path relative to the course directory (e.g. "lessons/lesson-1.json").',
  ),
  summary_text: z.string().nullable(),
  started_at: IsoTimestamp,
  ended_at: IsoTimestamp.nullable(),
  updated_at: IsoTimestamp,
});
export type LessonRow = z.infer<typeof LessonRow>;

export const EvidenceRow = z.strictObject({
  id: z.int(),
  course_id: CourseId,
  concept_id: ConceptId,
  lesson_id: LessonId.nullable(),
  micro_task_id: MicroTaskId.nullable(),
  verdict: VerdictStatus,
  confidence: Confidence,
  hint_level: HintLevel,
  checked_by: CheckedBy,
  score_delta: z.number(),
  board_frame_id: BoardElementId.nullable(),
  created_at: IsoTimestamp,
});
export type EvidenceRow = z.infer<typeof EvidenceRow>;

/**
 * FSRS card state stored per concept, compatible with `ts-fsrs` v6:
 * - `learning_steps` is present in `ts-fsrs` v6 (kept).
 * - `elapsed_days` was removed in `ts-fsrs` v6 (kept as a harmless default-0 column).
 */
export const MemoryStateRow = z.strictObject({
  course_id: CourseId,
  concept_id: ConceptId,
  due: IsoTimestamp,
  stability: z.number().min(0),
  difficulty: z.number().min(0),
  elapsed_days: z.number().min(0),
  scheduled_days: z.number().min(0),
  learning_steps: z.int().min(0),
  reps: z.int().min(0),
  lapses: z.int().min(0),
  state: FsrsState,
  last_review: IsoTimestamp.nullable(),
  updated_at: IsoTimestamp,
});
export type MemoryStateRow = z.infer<typeof MemoryStateRow>;

/** Recorded on `confident` + `wrong`. Maps `String(row.id)` to MCP `EntityId`. */
export const MisconceptionRow = z.strictObject({
  id: z.int(),
  course_id: CourseId,
  concept_id: ConceptId,
  evidence_id: z.int().nullable(),
  summary: z.string().min(1),
  status: MisconceptionStatus,
  occurrences: z.int().min(1),
  last_seen_at: IsoTimestamp,
  resolved_at: IsoTimestamp.nullable(),
  created_at: IsoTimestamp,
});
export type MisconceptionRow = z.infer<typeof MisconceptionRow>;

/**
 * Interactive review item row. Validates `payload_json` directly against CONTRACT-05's
 * `ReviewItem` discriminated union so local-checking data stays aligned.
 */
export const ReviewItemRow = z
  .strictObject({
    id: EntityId,
    course_id: CourseId,
    concept_id: ConceptId,
    format: ReviewFormat,
    check_type: CheckType,
    prompt: z.string().trim().min(1).max(2000),
    payload_json: JsonObjectText,
    estimated_seconds: z.int().min(10).max(600),
    source_lesson_id: LessonId.nullable(),
    created_at: IsoTimestamp,
    updated_at: IsoTimestamp,
  })
  .superRefine((row, ctx) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.payload_json);
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return;
    }
    const raw = parsed as Record<string, unknown>;
    let hasInvalidKey = false;
    for (const reserved of REVIEW_ROW_RESERVED_KEYS) {
      if (Object.prototype.hasOwnProperty.call(raw, reserved)) {
        ctx.addIssue({
          code: 'custom',
          message: `payload_json must not repeat row column "${reserved}"`,
          path: ['payload_json', reserved],
        });
        hasInvalidKey = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(raw, 'check') && raw['check'] !== row.check_type) {
      ctx.addIssue({
        code: 'custom',
        message: `payload_json.check must match check_type "${row.check_type}"`,
        path: ['payload_json', 'check'],
      });
      hasInvalidKey = true;
    }
    if (hasInvalidKey) return;

    const candidate = {
      id: row.id,
      conceptId: row.concept_id,
      format: row.format,
      prompt: row.prompt,
      estimatedSeconds: row.estimated_seconds,
      ...raw,
      check: row.check_type,
    };
    const result = ReviewItem.safeParse(candidate);
    if (!result.success) {
      for (const issue of result.error.issues) {
        ctx.addIssue({
          code: 'custom',
          message: issue.message,
          path: ['payload_json', ...issue.path],
        });
      }
    }
  });
export type ReviewItemRow = z.infer<typeof ReviewItemRow>;

export const ReviewLogRow = z.strictObject({
  id: z.int(),
  review_item_id: EntityId.nullable(),
  course_id: CourseId,
  concept_id: ConceptId,
  verdict: VerdictStatus,
  confidence: Confidence.nullable(),
  rating: FsrsRating,
  checked_by: CheckedBy,
  duration_ms: z.int().min(0).nullable(),
  fsrs_state_before_json: JsonObjectText.nullable(),
  fsrs_state_after_json: JsonObjectText.nullable(),
  reviewed_at: IsoTimestamp,
});
export type ReviewLogRow = z.infer<typeof ReviewLogRow>;

export const SyncStateRow = z.strictObject({
  course_id: CourseId,
  source_id: z
    .union([EntityId, z.literal('')])
    .describe('Course source the row belongs to; "" when it belongs to none. Part of the key.'),
  source_kind: SyncSourceKind,
  external_key: z.string().min(1),
  etag_or_hash: z.string().nullable(),
  remote_modified_at: IsoTimestamp.nullable(),
  status: SyncStatus,
  last_error: z.string().nullable(),
  last_synced_at: IsoTimestamp,
});
export type SyncStateRow = z.infer<typeof SyncStateRow>;

export const SeriesCacheRow = z
  .strictObject({
    source: DataSourceKind,
    series_code: z.string().min(1),
    country: CountryCode,
    year_from: Year,
    year_to: Year,
    unit: z.string().nullable(),
    attribution: z.string().min(1),
    points_json: JsonArrayText,
    fetched_at: IsoTimestamp,
    expires_at: IsoTimestamp.nullable(),
  })
  .refine((r) => r.year_to >= r.year_from, 'year_to must be >= year_from');
export type SeriesCacheRow = z.infer<typeof SeriesCacheRow>;

// ---------------------------------------------------------------------------
// Course sources and material files (ADR 0017, migration 0002).
//
// Rules for `materials` rows of one file: `rel_path` is the `toMaterialPath` spelling, and a new
// version of a file replaces ALL rows of (course_id, rel_path), so a shorter version leaves no old
// pages behind. This is not one transaction (INGEST-07): the first one records the new version,
// then the old text goes and the new text comes in several short ones. Until the last of them the
// file is marked as pending and the search leaves it out, so read text through the search of
// `@tutor/storage`, not from this table.
//
// A source file is identified by (course_id, source_id, external_key), not by its library path.
// `rel_path` comes from `placeMaterial`: the same content from two sources shares one path, and
// different content never takes a path that is in use, ignoring case.
// ---------------------------------------------------------------------------

/** One file of a course, whatever sources it came from. Primary key (course_id, rel_path). */
export const MaterialFileRow = z.strictObject({
  course_id: CourseId,
  rel_path: MaterialPath,
  sha256: z.string().min(1).describe('Content hash; the same content is one file.'),
  kind: MaterialKind.describe('Detected kind.'),
  kind_override: MaterialKind.nullable().describe('Kind set by the student; survives resync.'),
  hidden: SqliteBool,
  updated_at: IsoTimestamp,
});
export type MaterialFileRow = z.infer<typeof MaterialFileRow>;

/** Which source brought a file. Primary key (course_id, source_id, external_key). */
export const MaterialSourceRow = z.strictObject({
  course_id: CourseId,
  source_id: EntityId,
  external_key: z
    .string()
    .min(1)
    .refine((key) => !/^([/\\]|[A-Za-z]:[/\\])/.test(key), 'external_key must not be absolute')
    .describe('Name inside the source (relative path or remote id), never an absolute path.'),
  rel_path: MaterialPath,
});
export type MaterialSourceRow = z.infer<typeof MaterialSourceRow>;

/** Last sync of one source. Primary key (course_id, source_id). */
export const SourceStateRow = z.strictObject({
  course_id: CourseId,
  source_id: EntityId,
  status: z.enum(['never', 'syncing', 'ok', 'error']),
  last_synced_at: IsoTimestamp.nullable(),
  error_code: z.enum(['needs_login', 'not_found', 'unreachable', 'failed']).nullable(),
  report_json: JsonObjectText.nullable().describe('`SyncReport` of the last finished sync.'),
});
export type SourceStateRow = z.infer<typeof SourceStateRow>;

/** Registry of all 19 table row schemas keyed by SQL table name. */
export const dbRowSchemas = {
  courses: CourseRow,
  materials: MaterialRow,
  materials_fts: MaterialFtsRow,
  concepts: ConceptRow,
  concept_edges: ConceptEdgeRow,
  deadlines: DeadlineRow,
  course_plan: CoursePlanRow,
  plan_items: PlanItemRow,
  lessons: LessonRow,
  evidence: EvidenceRow,
  memory_state: MemoryStateRow,
  misconceptions: MisconceptionRow,
  review_items: ReviewItemRow,
  review_log: ReviewLogRow,
  sync_state: SyncStateRow,
  material_files: MaterialFileRow,
  material_sources: MaterialSourceRow,
  source_state: SourceStateRow,
  series_cache: SeriesCacheRow,
} as const;

export type DbTableName = keyof typeof dbRowSchemas;
