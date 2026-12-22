// Event bus contract: the 7 pet events (SPEC «Пет і дизайн») and service events.
//
// Rules enforced here (docs/SPEC.md, docs/TASKS.md section 2 & CONTRACT-02):
// - Every event is a `strictObject` discriminated by `type`, with an ISO-8601 UTC `timestamp`.
// - Reuses entity ids and enums from `board.ts`, `learning.ts`, `lesson.ts`, `mcp.ts`, `provider.ts`,
//   and `db/rows.ts`.
// - `moodle_relogin_required` is included alongside the 4 core service events (`sync_done`,
//   `limit_reached`, `lesson_stage_changed`, `plan_updated`) for manual re-login on session expiry
//   (SPEC «Матеріали: синк і зберігання»: «Якщо сесія злітає, користувач перелогінюється вручну»;
//   TASKS INGEST-02).
import { z } from 'zod';
import { MicroTaskId } from './board.js';
import { ConfigLoadErrorReason } from './config.js';
import { IsoTimestamp } from './db/rows.js';
import { ConceptId, Confidence } from './learning.js';
import { HintLevel, HintStepLevel, LessonId, LessonMode, StageId } from './lesson.js';
import { CourseId, IsoDate } from './mcp.js';
import { ProviderId } from './provider.js';

// ---------------------------------------------------------------------------
// Event type catalogues
// ---------------------------------------------------------------------------

/** The 7 pet events defined by SPEC («Пет і дизайн»). */
export const PET_EVENT_TYPES = [
  'task_correct',
  'task_wrong',
  'stuck',
  'hint_used',
  'concept_mastered',
  'concept_fading',
  'lesson_done',
] as const;
export type PetEventType = (typeof PET_EVENT_TYPES)[number];

/** Service events routed through the same event bus. */
export const SERVICE_EVENT_TYPES = [
  'sync_done',
  'limit_reached',
  'lesson_stage_changed',
  'plan_updated',
  'moodle_relogin_required',
  'config_load_failed',
] as const;
export type ServiceEventType = (typeof SERVICE_EVENT_TYPES)[number];

export const APP_EVENT_TYPES = [...PET_EVENT_TYPES, ...SERVICE_EVENT_TYPES] as const;
export type AppEventType = (typeof APP_EVENT_TYPES)[number];

const PET_EVENT_TYPE_SET: ReadonlySet<string> = new Set(PET_EVENT_TYPES);
const SERVICE_EVENT_TYPE_SET: ReadonlySet<string> = new Set(SERVICE_EVENT_TYPES);

// ---------------------------------------------------------------------------
// Shared event atoms
// ---------------------------------------------------------------------------

const eventBase = {
  timestamp: IsoTimestamp.describe('UTC timestamp when the event was emitted.'),
};

const CheckedBy = z.enum(['code', 'model']);

// ---------------------------------------------------------------------------
// Pet events (7)
// ---------------------------------------------------------------------------

/** Emitted when a micro-task or review task is answered correctly. */
export const TaskCorrectEvent = z.strictObject({
  type: z.literal('task_correct'),
  ...eventBase,
  courseId: CourseId,
  lessonId: LessonId.optional().describe('Omitted for standalone daily review sessions.'),
  taskId: MicroTaskId,
  conceptId: ConceptId,
  checkedBy: CheckedBy,
  confidence: Confidence,
  attempt: z.int().min(1),
  hintLevel: HintLevel,
});
export type TaskCorrectEvent = z.infer<typeof TaskCorrectEvent>;

/** Emitted when a micro-task or review task is answered incorrectly. */
export const TaskWrongEvent = z.strictObject({
  type: z.literal('task_wrong'),
  ...eventBase,
  courseId: CourseId,
  lessonId: LessonId.optional().describe('Omitted for standalone daily review sessions.'),
  taskId: MicroTaskId,
  conceptId: ConceptId,
  checkedBy: CheckedBy,
  confidence: Confidence,
  attempt: z.int().min(1),
  hintLevel: HintLevel,
  misconceptionRecorded: z
    .boolean()
    .optional()
    .describe('True when the wrong answer was submitted with confidence "confident".'),
});
export type TaskWrongEvent = z.infer<typeof TaskWrongEvent>;

/** Emitted when a student repeatedly fails or gets stuck on a task/concept. */
export const StuckEvent = z.strictObject({
  type: z.literal('stuck'),
  ...eventBase,
  courseId: CourseId,
  lessonId: LessonId.optional().describe('Omitted for standalone daily review sessions.'),
  taskId: MicroTaskId,
  conceptId: ConceptId,
  consecutiveWrong: z.int().min(1),
  hintLevel: HintLevel,
});
export type StuckEvent = z.infer<typeof StuckEvent>;

/** Emitted when the student requests the next step of the hint ladder. */
export const HintUsedEvent = z.strictObject({
  type: z.literal('hint_used'),
  ...eventBase,
  courseId: CourseId,
  lessonId: LessonId.optional().describe('Omitted for standalone daily review sessions.'),
  taskId: MicroTaskId,
  conceptId: ConceptId,
  level: HintStepLevel.describe('Hint ladder depth used (never "none").'),
});
export type HintUsedEvent = z.infer<typeof HintUsedEvent>;

/** Emitted when a concept transitions to `mastered`. */
export const ConceptMasteredEvent = z.strictObject({
  type: z.literal('concept_mastered'),
  ...eventBase,
  courseId: CourseId,
  conceptId: ConceptId,
  understanding: z.number().min(0).max(100),
  retrievability: z.number().min(0).max(1).optional(),
  lessonId: LessonId.optional(),
});
export type ConceptMasteredEvent = z.infer<typeof ConceptMasteredEvent>;

/** Emitted when a concept drops below the fading recall threshold. */
export const ConceptFadingEvent = z.strictObject({
  type: z.literal('concept_fading'),
  ...eventBase,
  courseId: CourseId,
  conceptId: ConceptId,
  understanding: z.number().min(0).max(100),
  retrievability: z.number().min(0).max(1),
  nextReviewDate: IsoDate.optional(),
});
export type ConceptFadingEvent = z.infer<typeof ConceptFadingEvent>;

/** Emitted when a lesson is completed and saved. */
export const LessonDoneEvent = z
  .strictObject({
    type: z.literal('lesson_done'),
    ...eventBase,
    courseId: CourseId,
    lessonId: LessonId,
    mode: LessonMode,
    tasksCorrect: z.int().min(0),
    tasksTotal: z.int().min(0),
    durationMs: z.int().min(0).optional(),
  })
  .refine((e) => e.tasksCorrect <= e.tasksTotal, 'tasksCorrect must be <= tasksTotal');
export type LessonDoneEvent = z.infer<typeof LessonDoneEvent>;

/** Discriminated union of the 7 pet events. */
export const PetEvent = z.discriminatedUnion('type', [
  TaskCorrectEvent,
  TaskWrongEvent,
  StuckEvent,
  HintUsedEvent,
  ConceptMasteredEvent,
  ConceptFadingEvent,
  LessonDoneEvent,
]);
export type PetEvent = z.infer<typeof PetEvent>;

// ---------------------------------------------------------------------------
// Service events (6)
// ---------------------------------------------------------------------------

/** Emitted after an incremental Moodle/materials sync finishes. */
export const SyncDoneEvent = z.strictObject({
  type: z.literal('sync_done'),
  ...eventBase,
  courseId: CourseId.optional().describe('Omitted when syncing all configured courses.'),
  downloadedCount: z.int().min(0),
  updatedCount: z.int().min(0),
  missingTranscriptsCount: z.int().min(0).default(0),
  deadlinesCount: z.int().min(0).default(0),
  errorCount: z.int().min(0).default(0),
});
export type SyncDoneEvent = z.infer<typeof SyncDoneEvent>;

/** Emitted when a provider hits a rate/quota limit and the session pauses. */
export const LimitReachedEvent = z.strictObject({
  type: z.literal('limit_reached'),
  ...eventBase,
  providerId: ProviderId,
  lessonId: LessonId.optional(),
  sessionId: z.string().min(1).max(128).optional(),
  saved: z.boolean().describe('Whether lesson state and board were saved before stopping.'),
  resetsAt: z.string().trim().min(1).max(100).optional(),
  reason: z.string().trim().min(1).max(1000).optional(),
});
export type LimitReachedEvent = z.infer<typeof LimitReachedEvent>;

/** Emitted when a running lesson advances or switches stages. */
export const LessonStageChangedEvent = z
  .strictObject({
    type: z.literal('lesson_stage_changed'),
    ...eventBase,
    courseId: CourseId,
    lessonId: LessonId,
    stageId: StageId,
    stageIndex: z.int().min(0),
    stageCount: z.int().min(1),
    previousStageId: StageId.optional(),
  })
  .refine((e) => e.stageIndex < e.stageCount, 'stageIndex must be < stageCount');
export type LessonStageChangedEvent = z.infer<typeof LessonStageChangedEvent>;

/** Emitted when a course study plan is created or updated. */
export const PlanUpdatedEvent = z.strictObject({
  type: z.literal('plan_updated'),
  ...eventBase,
  courseId: CourseId,
  version: z.int().min(1),
  source: z.enum(['agent', 'student', 'sync']),
  lockedCount: z.int().min(0),
  changedItemsCount: z.int().min(0).optional(),
});
export type PlanUpdatedEvent = z.infer<typeof PlanUpdatedEvent>;

/**
 * Emitted when the stored Moodle browser session expires and manual re-login is needed
 * (SPEC «Матеріали: синк і зберігання» — manual re-login on expired session; TASKS INGEST-02).
 */
export const MoodleReloginRequiredEvent = z.strictObject({
  type: z.literal('moodle_relogin_required'),
  ...eventBase,
  courseId: CourseId.optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});
export type MoodleReloginRequiredEvent = z.infer<typeof MoodleReloginRequiredEvent>;

/**
 * Emitted when the config file on disk could not be read or failed validation, so defaults are in
 * use. Payload intentionally excludes file paths, raw parser messages, and config content to avoid
 * leaking secrets or the user's home directory.
 */
export const ConfigLoadFailedEvent = z.strictObject({
  type: z.literal('config_load_failed'),
  ...eventBase,
  reason: ConfigLoadErrorReason,
  backupWritten: z
    .boolean()
    .optional()
    .describe('Whether a backup of the invalid config file was written.'),
});
export type ConfigLoadFailedEvent = z.infer<typeof ConfigLoadFailedEvent>;

/** Discriminated union of all service events on the app event bus. */
export const ServiceEvent = z.discriminatedUnion('type', [
  SyncDoneEvent,
  LimitReachedEvent,
  LessonStageChangedEvent,
  PlanUpdatedEvent,
  MoodleReloginRequiredEvent,
  ConfigLoadFailedEvent,
]);
export type ServiceEvent = z.infer<typeof ServiceEvent>;

// ---------------------------------------------------------------------------
// Full event bus union and type guards
// ---------------------------------------------------------------------------

/** Full discriminated union of all events routed through the main event bus. */
export const AppEvent = z.discriminatedUnion('type', [
  TaskCorrectEvent,
  TaskWrongEvent,
  StuckEvent,
  HintUsedEvent,
  ConceptMasteredEvent,
  ConceptFadingEvent,
  LessonDoneEvent,
  SyncDoneEvent,
  LimitReachedEvent,
  LessonStageChangedEvent,
  PlanUpdatedEvent,
  MoodleReloginRequiredEvent,
  ConfigLoadFailedEvent,
]);
export type AppEvent = z.infer<typeof AppEvent>;

export function isPetEvent(event: AppEvent): event is PetEvent {
  return PET_EVENT_TYPE_SET.has(event.type);
}

export function isServiceEvent(event: AppEvent): event is ServiceEvent {
  return SERVICE_EVENT_TYPE_SET.has(event.type);
}
