// Learning contract: concept graph (`concepts.json`), course study plan (`plan.json`),
// mastery states, confidence, misconceptions, and interactive review items.
//
// Rules enforced here (docs/SPEC.md, docs/QUESTIONS.md п.1, п.2, п.7, п.10, п.11, п.12, ADR 0006/0007/0008):
// - Mastery thresholds and evidence weights live in app config, NOT hardcoded here (QUESTIONS п.1).
// - Concept graph (`concepts.json`) validates unique ids, valid endpoints, no self-loops, and
//   no duplicate (from, to) edges; general multi-node DAG cycle detection is performed
//   by LEARN-01.
// - Study plan (`plan.json`) models topics -> concepts -> lessons with order, skip, status
//   (`pending | done | skipped`), `locked` for completed items, and links to deadlines
//   (`moodle | manual`, Moodle dates take priority in business logic, QUESTIONS п.12).
//   Topic and lesson ids share one namespace (`plan_items.id` PK in SQLite) and must be unique
//   across the entire plan. Deadline dates have a single source of truth (`plan.deadlines` /
//   `deadlines` table) referenced solely by `deadlineId`.
//   The invariant `status === 'done' => locked === true` is enforced by PLAN-01 business logic
//   (matching ADR 0007 convention so intermediate manual states are not blocked at schema level).
// - Review items are discriminated by `check`; code-checked variants (`number`, `direction`,
//   `choice`) require local-checking data, while `freehand` forbids it.
// - All objects are `strictObject` so unknown keys fail validation at boundaries.
import { z } from 'zod';
import {
  ChoiceOption,
  MaterialRef,
  MicroTaskId,
  NumberTolerance,
  NumberUnit,
  ShiftDirection,
} from './board.js';
import { EntityId, LocalId, SlugId } from './ids.js';

// ---------------------------------------------------------------------------
// Shared atoms (kept private to avoid TS2308 duplicates with `mcp.ts`)
// ---------------------------------------------------------------------------

const CalendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected ISO date YYYY-MM-DD')
  .describe('ISO calendar date in YYYY-MM-DD format.');

const CourseSlug = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'expected 1–64 chars: letters, digits, "_" or "-"')
  .describe('Course id from the user configuration.');

const URL_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

const SafeCourseMaterialRef = MaterialRef.refine(
  (p) => !p.includes('\0') && !URL_SCHEME_RE.test(p),
  'material path must not contain NUL bytes or URL schemes',
).describe(
  'Path relative to the course directory (e.g. "slides/lecture5.pdf"), without "..", NUL bytes, or URL schemes.',
);

// ---------------------------------------------------------------------------
// Concepts, mastery states, confidence, misconceptions
// ---------------------------------------------------------------------------

/** Stable slug id of a course concept. */
export const ConceptId = SlugId.describe('Stable id of a course concept.');
export type ConceptId = z.infer<typeof ConceptId>;

/** Learning state shown on the course map (SPEC «Модель засвоєння»). */
export const CONCEPT_STATES = ['new', 'learning', 'mastered', 'fading'] as const;
export const ConceptState = z.enum(CONCEPT_STATES);
export type ConceptState = z.infer<typeof ConceptState>;

/** Student self-reported confidence before checking an answer (SPEC «Практика і перевірка»). */
export const CONFIDENCE_LEVELS = ['confident', 'unsure', 'guessing'] as const;
export const Confidence = z.enum(CONFIDENCE_LEVELS);
export type Confidence = z.infer<typeof Confidence>;

export const ConceptMastery = z.strictObject({
  conceptId: ConceptId,
  title: z.string().trim().min(1).max(200),
  state: ConceptState,
  understanding: z.number().min(0).max(100),
  retrievability: z.number().min(0).max(1).optional(),
  nextReviewDate: CalendarDate.optional(),
});
export type ConceptMastery = z.infer<typeof ConceptMastery>;

export const MisconceptionRecord = z.strictObject({
  id: EntityId,
  conceptId: ConceptId,
  description: z.string().trim().min(1).max(1000),
  taskId: MicroTaskId.optional(),
  confidence: Confidence.optional(),
});
export type MisconceptionRecord = z.infer<typeof MisconceptionRecord>;

export const ConceptNode = z.strictObject({
  id: ConceptId,
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(2000).optional(),
  sources: z.array(SafeCourseMaterialRef).max(50).optional(),
});
export type ConceptNode = z.infer<typeof ConceptNode>;

/** Relationship kind between concepts, matching DB `concept_edges.relation`. */
export const CONCEPT_EDGE_RELATIONS = ['prerequisite', 'related'] as const;
export const ConceptEdgeRelation = z.enum(CONCEPT_EDGE_RELATIONS);
export type ConceptEdgeRelation = z.infer<typeof ConceptEdgeRelation>;

export const ConceptEdge = z.strictObject({
  from: ConceptId.describe('Source concept id (prerequisite when relation is "prerequisite").'),
  to: ConceptId.describe('Target/dependent concept id.'),
  relation: ConceptEdgeRelation.default('prerequisite').describe(
    'Edge relation kind matching DB concept_edges.relation (default "prerequisite").',
  ),
});
export type ConceptEdge = z.infer<typeof ConceptEdge>;

/** On-disk concept graph file: `<library>/<course>/concepts.json`. */
export const ConceptsFile = z
  .strictObject({
    schemaVersion: z.literal(1),
    courseId: CourseSlug,
    version: z.int().min(1),
    concepts: z.array(ConceptNode).min(1).max(500),
    edges: z.array(ConceptEdge).max(2000),
  })
  .superRefine((graph, ctx) => {
    const ids = new Set<string>();
    for (const [i, concept] of graph.concepts.entries()) {
      if (ids.has(concept.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate concept id "${concept.id}"`,
          path: ['concepts', i, 'id'],
        });
      }
      ids.add(concept.id);
    }
    const edgeKeys = new Set<string>();
    for (const [i, edge] of graph.edges.entries()) {
      if (!ids.has(edge.from)) {
        ctx.addIssue({
          code: 'custom',
          message: `unknown concept id "${edge.from}"`,
          path: ['edges', i, 'from'],
        });
      }
      if (!ids.has(edge.to)) {
        ctx.addIssue({
          code: 'custom',
          message: `unknown concept id "${edge.to}"`,
          path: ['edges', i, 'to'],
        });
      }
      if (edge.from === edge.to) {
        ctx.addIssue({
          code: 'custom',
          message: `self-loop on concept id "${edge.from}"`,
          path: ['edges', i, 'to'],
        });
      }
      const edgeKey = `${edge.from}\0${edge.to}`;
      if (edgeKeys.has(edgeKey)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate edge "${edge.from}" -> "${edge.to}"`,
          path: ['edges', i],
        });
      }
      edgeKeys.add(edgeKey);
    }
  });
export type ConceptsFile = z.infer<typeof ConceptsFile>;

// ---------------------------------------------------------------------------
// Study plan (`plan.json`: topics -> concepts -> lessons, deadlines, status, locked)
// ---------------------------------------------------------------------------

export const PLAN_ITEM_STATUSES = ['pending', 'done', 'skipped'] as const;
export const PlanItemStatus = z.enum(PLAN_ITEM_STATUSES);
export type PlanItemStatus = z.infer<typeof PlanItemStatus>;

export const PlanDeadlineSource = z.enum(['moodle', 'manual']);
export type PlanDeadlineSource = z.infer<typeof PlanDeadlineSource>;

export const PlanDeadlineKind = z.enum(['assignment', 'midterm', 'final', 'quiz', 'other']);
export type PlanDeadlineKind = z.infer<typeof PlanDeadlineKind>;

/** Deadline or exam entry referenced by plan topics/lessons (QUESTIONS п.12). */
export const PlanDeadlineLink = z.strictObject({
  id: EntityId,
  title: z.string().trim().min(1).max(200),
  kind: PlanDeadlineKind,
  source: PlanDeadlineSource.describe('Moodle dates take priority over manual entries.'),
  dueDate: CalendarDate,
});
export type PlanDeadlineLink = z.infer<typeof PlanDeadlineLink>;

/** Flat plan item projection used in MCP `plan_save` outputs. */
export const PlanItem = z.strictObject({
  id: EntityId,
  topic: z.string().trim().min(1).max(300),
  conceptIds: z.array(ConceptId).max(100),
  lessonTitle: z.string().trim().min(1).max(300).optional(),
  order: z.int().min(0),
  status: PlanItemStatus,
  locked: z.boolean().describe('Completed items are locked and must not be modified.'),
  deadline: CalendarDate.optional().describe('Optional linked deadline or exam date (YYYY-MM-DD).'),
});
export type PlanItem = z.infer<typeof PlanItem>;

/** Lesson inside a plan topic (`plan.json`). */
export const PlanLesson = z.strictObject({
  id: EntityId,
  title: z.string().trim().min(1).max(300),
  conceptIds: z.array(ConceptId).max(50),
  order: z.int().min(0),
  status: PlanItemStatus,
  locked: z.boolean().describe('Completed lessons are locked and must not be modified.'),
  deadlineId: EntityId.optional().describe('Optional id of a linked entry in plan.deadlines.'),
  materialRefs: z.array(SafeCourseMaterialRef).max(50).optional(),
  lessonId: EntityId.optional().describe('Optional id of a saved/active lesson instance.'),
});
export type PlanLesson = z.infer<typeof PlanLesson>;

/** Topic inside a course study plan (`topics -> concepts -> lessons`). */
export const PlanTopic = z
  .strictObject({
    id: EntityId,
    title: z.string().trim().min(1).max(300),
    conceptIds: z.array(ConceptId).max(100),
    order: z.int().min(0),
    status: PlanItemStatus,
    locked: z.boolean().describe('Completed topics are locked and must not be modified.'),
    skippedReason: z.string().trim().min(1).max(500).optional(),
    deadlineId: EntityId.optional().describe('Optional id of a linked entry in plan.deadlines.'),
    lessons: z.array(PlanLesson).max(50),
  })
  .superRefine((topic, ctx) => {
    const lessonIds = new Set<string>();
    const lessonOrders = new Set<number>();
    for (const [i, lesson] of topic.lessons.entries()) {
      if (lessonIds.has(lesson.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate lesson id "${lesson.id}"`,
          path: ['lessons', i, 'id'],
        });
      }
      lessonIds.add(lesson.id);
      if (lessonOrders.has(lesson.order)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate lesson order ${lesson.order}`,
          path: ['lessons', i, 'order'],
        });
      }
      lessonOrders.add(lesson.order);
    }
    if (topic.skippedReason !== undefined && topic.status !== 'skipped') {
      ctx.addIssue({
        code: 'custom',
        message: 'skippedReason is only allowed when status is "skipped"',
        path: ['skippedReason'],
      });
    }
  });
export type PlanTopic = z.infer<typeof PlanTopic>;

/** On-disk study plan file: `<library>/<course>/plan.json`. */
export const CoursePlanFile = z
  .strictObject({
    schemaVersion: z.literal(1),
    courseId: CourseSlug,
    version: z.int().min(1),
    syllabusPath: SafeCourseMaterialRef.optional().describe(
      'Relative path to the syllabus file (detected from Moodle or chosen manually, QUESTIONS п.10).',
    ),
    deadlines: z.array(PlanDeadlineLink).max(200),
    topics: z.array(PlanTopic).max(200),
  })
  .superRefine((plan, ctx) => {
    const deadlineIds = new Set<string>();
    for (const [i, deadline] of plan.deadlines.entries()) {
      if (deadlineIds.has(deadline.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate deadline id "${deadline.id}"`,
          path: ['deadlines', i, 'id'],
        });
      }
      deadlineIds.add(deadline.id);
    }

    const allPlanItemIds = new Set<string>();
    const topicOrders = new Set<number>();
    for (const [ti, topic] of plan.topics.entries()) {
      if (allPlanItemIds.has(topic.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate plan item id "${topic.id}"`,
          path: ['topics', ti, 'id'],
        });
      }
      allPlanItemIds.add(topic.id);
      if (topicOrders.has(topic.order)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate topic order ${topic.order}`,
          path: ['topics', ti, 'order'],
        });
      }
      topicOrders.add(topic.order);

      if (topic.deadlineId && !deadlineIds.has(topic.deadlineId)) {
        ctx.addIssue({
          code: 'custom',
          message: `unknown deadline id "${topic.deadlineId}"`,
          path: ['topics', ti, 'deadlineId'],
        });
      }

      const currentTopicLessonIds = new Set<string>();
      for (const [li, lesson] of topic.lessons.entries()) {
        if (allPlanItemIds.has(lesson.id) && !currentTopicLessonIds.has(lesson.id)) {
          ctx.addIssue({
            code: 'custom',
            message: `duplicate plan item id "${lesson.id}" across plan items`,
            path: ['topics', ti, 'lessons', li, 'id'],
          });
        }
        currentTopicLessonIds.add(lesson.id);
        allPlanItemIds.add(lesson.id);
        if (lesson.deadlineId && !deadlineIds.has(lesson.deadlineId)) {
          ctx.addIssue({
            code: 'custom',
            message: `unknown deadline id "${lesson.deadlineId}"`,
            path: ['topics', ti, 'lessons', li, 'deadlineId'],
          });
        }
      }
    }
  });
export type CoursePlanFile = z.infer<typeof CoursePlanFile>;

// ---------------------------------------------------------------------------
// Interactive review items (SPEC «Інтерактивне повторення», QUESTIONS п.2 & п.7)
// ---------------------------------------------------------------------------

export const REVIEW_FORMATS = ['draw_from_memory', 'find_error', 'predict', 'quick_calc'] as const;
export const ReviewFormat = z.enum(REVIEW_FORMATS);
export type ReviewFormat = z.infer<typeof ReviewFormat>;

const reviewItemBase = {
  id: EntityId,
  conceptId: ConceptId,
  format: ReviewFormat,
  prompt: z.string().trim().min(1).max(2000),
  estimatedSeconds: z.int().min(10).max(600),
};

export const NumberReviewItem = z.strictObject({
  ...reviewItemBase,
  check: z.literal('number'),
  unit: NumberUnit.optional(),
  /** Optional absolute tolerance; when absent, `@tutor/checkers` applies its documented default. */
  tolerance: NumberTolerance.optional(),
  expectedAnswer: z.strictObject({
    check: z.literal('number'),
    value: z.number(),
  }),
});
export type NumberReviewItem = z.infer<typeof NumberReviewItem>;

export const DirectionReviewItem = z.strictObject({
  ...reviewItemBase,
  check: z.literal('direction'),
  directions: z.array(ShiftDirection).min(2).describe('Direction buttons offered to the student.'),
  expectedAnswer: z.strictObject({
    check: z.literal('direction'),
    value: ShiftDirection,
  }),
});
export type DirectionReviewItem = z.infer<typeof DirectionReviewItem>;

export const ChoiceReviewItem = z.strictObject({
  ...reviewItemBase,
  check: z.literal('choice'),
  options: z.array(ChoiceOption).min(2).max(8).describe('Options offered to the student.'),
  expectedAnswer: z.strictObject({
    check: z.literal('choice'),
    optionId: LocalId,
  }),
});
export type ChoiceReviewItem = z.infer<typeof ChoiceReviewItem>;

export const FreehandReviewItem = z.strictObject({
  ...reviewItemBase,
  check: z.literal('freehand'),
});
export type FreehandReviewItem = z.infer<typeof FreehandReviewItem>;

/**
 * Interactive review item discriminated by `check`. Code-checked variants (`number`,
 * `direction`, `choice`) require the data needed for local checking; `freehand` forbids it.
 */
export const ReviewItem = z
  .discriminatedUnion('check', [
    NumberReviewItem,
    DirectionReviewItem,
    ChoiceReviewItem,
    FreehandReviewItem,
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
          message: `expectedAnswer.value "${item.expectedAnswer.value}" is not in directions`,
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
          message: `expectedAnswer.optionId "${item.expectedAnswer.optionId}" is not in options`,
          path: ['expectedAnswer', 'optionId'],
        });
      }
    }
  });
export type ReviewItem = z.infer<typeof ReviewItem>;
