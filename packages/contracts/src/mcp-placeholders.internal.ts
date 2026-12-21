// Internal temporary placeholders owned and replaced by CONTRACT-05 (lesson.ts, learning.ts).
// Intentionally NOT re-exported from `index.ts`; imported by `mcp.ts` and tests only.
import { z } from 'zod';
import { BoardElementId, ChoiceOption, MaterialRef, MicroTaskId, ShiftDirection } from './board.js';

const SlugId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_.:-]{0,127}$/, 'expected 1–128 lowercase slug chars');

const EntityId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'expected 1–128 chars: letters, digits, "_.:-"');

const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected ISO date YYYY-MM-DD')
  .describe('ISO calendar date in YYYY-MM-DD format.');

const LocalId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,32}$/, 'expected 1–32 chars: letters, digits, "_" or "-"');

const reviewItemBase = {
  id: EntityId,
  conceptId: SlugId.describe('Stable id of a course concept.'),
  format: z.enum(['draw_from_memory', 'find_error', 'predict', 'quick_calc']),
  prompt: z.string().trim().min(1).max(2000),
  estimatedSeconds: z.int().min(10).max(600),
};

/** @internal Placeholder owned by CONTRACT-05 (`lesson.ts`). */
export const LessonIdPlaceholder = EntityId.describe('Id of a lesson instance.');
export type LessonIdPlaceholder = z.infer<typeof LessonIdPlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`lesson.ts`). */
export const StageIdPlaceholder = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'expected a lowercase stage id slug')
  .describe('Stage id from the active lesson template, e.g. "recap", "overview", "case".');
export type StageIdPlaceholder = z.infer<typeof StageIdPlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`lesson.ts`). */
export const LessonStatusPlaceholder = z.enum(['active', 'paused', 'completed']);
export type LessonStatusPlaceholder = z.infer<typeof LessonStatusPlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`lesson.ts`). */
export const HintLevelPlaceholder = z.enum(['none', 'hint', 'direction', 'solved_step']);
export type HintLevelPlaceholder = z.infer<typeof HintLevelPlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`learning.ts`). */
export const ConfidencePlaceholder = z.enum(['confident', 'unsure', 'guessing']);
export type ConfidencePlaceholder = z.infer<typeof ConfidencePlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`lesson.ts`). */
export const VerdictStatusPlaceholder = z.enum(['correct', 'partial', 'wrong']);
export type VerdictStatusPlaceholder = z.infer<typeof VerdictStatusPlaceholder>;

/**
 * Normalized `[0..1]` rectangle inside the answer-frame snapshot image the model received
 * (decision 18). Allowed ONLY for verdict comments; never used to place board elements.
 * @internal Placeholder owned by CONTRACT-05 (`lesson.ts`).
 */
export const VerdictRegionPlaceholder = z
  .strictObject({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().gt(0).max(1),
    height: z.number().gt(0).max(1),
  })
  .refine(
    (r) => r.x + r.width <= 1.0001 && r.y + r.height <= 1.0001,
    'region must fit within [0,1]',
  )
  .describe(
    'Normalized [0..1] rectangle inside the answer-frame snapshot image the model received. Allowed only for verdict comments; never used to place board elements.',
  );
export type VerdictRegionPlaceholder = z.infer<typeof VerdictRegionPlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`lesson.ts`). */
export const VerdictCommentPlaceholder = z.strictObject({
  text: z.string().trim().min(1).max(1000).describe('Short feedback comment.'),
  targetId: BoardElementId.optional().describe('Optional element id inside the answer frame.'),
  region: VerdictRegionPlaceholder.optional().describe(
    'Optional normalized [0..1] rectangle on the answer-frame snapshot image the model received (allowed only for verdict comments; never used to place board elements). If omitted, the comment applies to the whole frame.',
  ),
});
export type VerdictCommentPlaceholder = z.infer<typeof VerdictCommentPlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`learning.ts`). */
export const ConceptIdPlaceholder = SlugId.describe('Stable id of a course concept.');
export type ConceptIdPlaceholder = z.infer<typeof ConceptIdPlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`learning.ts`). */
export const ConceptStatePlaceholder = z.enum(['new', 'learning', 'mastered', 'fading']);
export type ConceptStatePlaceholder = z.infer<typeof ConceptStatePlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`learning.ts`). */
export const ConceptMasteryPlaceholder = z.strictObject({
  conceptId: ConceptIdPlaceholder,
  title: z.string().trim().min(1).max(200),
  state: ConceptStatePlaceholder,
  understanding: z.number().min(0).max(100),
  retrievability: z.number().min(0).max(1).optional(),
  nextReviewDate: IsoDate.optional(),
});
export type ConceptMasteryPlaceholder = z.infer<typeof ConceptMasteryPlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`learning.ts`). */
export const MisconceptionRecordPlaceholder = z.strictObject({
  id: EntityId,
  conceptId: ConceptIdPlaceholder,
  description: z.string().trim().min(1).max(1000),
  taskId: MicroTaskId.optional(),
  confidence: ConfidencePlaceholder.optional(),
});
export type MisconceptionRecordPlaceholder = z.infer<typeof MisconceptionRecordPlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`learning.ts`). */
export const ConceptNodePlaceholder = z.strictObject({
  id: ConceptIdPlaceholder,
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(2000).optional(),
  sources: z.array(MaterialRef).max(50).optional(),
});
export type ConceptNodePlaceholder = z.infer<typeof ConceptNodePlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`learning.ts`). */
export const ConceptEdgePlaceholder = z.strictObject({
  from: ConceptIdPlaceholder.describe('Prerequisite concept id.'),
  to: ConceptIdPlaceholder.describe('Dependent concept id.'),
});
export type ConceptEdgePlaceholder = z.infer<typeof ConceptEdgePlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`learning.ts`). */
export const PlanItemStatusPlaceholder = z.enum(['pending', 'done', 'skipped']);
export type PlanItemStatusPlaceholder = z.infer<typeof PlanItemStatusPlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`learning.ts`). */
export const PlanItemPlaceholder = z.strictObject({
  id: EntityId,
  topic: z.string().trim().min(1).max(300),
  conceptIds: z.array(ConceptIdPlaceholder).max(100),
  lessonTitle: z.string().trim().min(1).max(300).optional(),
  order: z.int().min(0),
  status: PlanItemStatusPlaceholder,
  locked: z.boolean().describe('Completed items are locked and must not be modified.'),
  deadline: IsoDate.optional().describe('Optional linked deadline or exam date (YYYY-MM-DD).'),
});
export type PlanItemPlaceholder = z.infer<typeof PlanItemPlaceholder>;

/** @internal Placeholder owned by CONTRACT-05 (`learning.ts`). */
export const ReviewFormatPlaceholder = z.enum([
  'draw_from_memory',
  'find_error',
  'predict',
  'quick_calc',
]);
export type ReviewFormatPlaceholder = z.infer<typeof ReviewFormatPlaceholder>;

const NumberReviewItem = z.strictObject({
  ...reviewItemBase,
  check: z.literal('number'),
  unit: z.string().trim().min(1).max(32).optional(),
  expectedAnswer: z.strictObject({
    check: z.literal('number'),
    value: z.number(),
  }),
});

const DirectionReviewItem = z.strictObject({
  ...reviewItemBase,
  check: z.literal('direction'),
  directions: z.array(ShiftDirection).min(2).describe('Direction buttons offered to the student.'),
  expectedAnswer: z.strictObject({
    check: z.literal('direction'),
    value: ShiftDirection,
  }),
});

const ChoiceReviewItem = z.strictObject({
  ...reviewItemBase,
  check: z.literal('choice'),
  options: z.array(ChoiceOption).min(2).max(8).describe('Options offered to the student.'),
  expectedAnswer: z.strictObject({
    check: z.literal('choice'),
    optionId: LocalId,
  }),
});

const FreehandReviewItem = z.strictObject({
  ...reviewItemBase,
  check: z.literal('freehand'),
});

/**
 * Interactive review item discriminated by `check`. Code-checked variants (`number`,
 * `direction`, `choice`) require the data needed for local checking; `freehand` forbids it.
 * @internal Placeholder owned by CONTRACT-05 (`learning.ts`).
 */
export const ReviewItemPlaceholder = z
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
      if (new Set(item.options.map((o) => o.id)).size !== item.options.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'option ids must be unique',
          path: ['options'],
        });
      }
      const validIds = new Set(item.options.map((o) => o.id));
      if (!validIds.has(item.expectedAnswer.optionId)) {
        ctx.addIssue({
          code: 'custom',
          message: `expectedAnswer.optionId "${item.expectedAnswer.optionId}" is not in options`,
          path: ['expectedAnswer', 'optionId'],
        });
      }
    }
  });
export type ReviewItemPlaceholder = z.infer<typeof ReviewItemPlaceholder>;
