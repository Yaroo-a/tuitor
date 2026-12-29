// MCP tool catalog contract: every tool exposed by our MCP server to the agent.
//
// Rules enforced here (see docs/adr/0004-board-contract.md and docs/adr/0006-mcp-provider-contract.md):
// - Every tool's `inputSchema` and `outputSchema` is an object schema (`type: "object"` at the
//   top level in JSON Schema) — never a bare union. Board union primitives (`DiagramPrimitive`,
//   `AnswerFramePrimitive`) are wrapped in `{ frameId, element }`.
// - Board primitive schemas (including `MaterialRef`) are reused directly from `board.ts`.
// - No coordinates for board layout: the model sends semantic primitives; the board lays them out.
// - Verdict comment `region` (decision 18) is normalized `[0..1]` on the answer-frame snapshot
//   image the model received — allowed ONLY for verdict comments, never for board placement.
// - App-owned fields (`plan.status`, `plan.locked`, misconception `confidence`) are excluded from
//   model inputs so the model cannot overwrite app state.
// - Binary slide images from `get_slide_image` go as MCP `ImageContent` blocks, not inside
//   `structuredContent`; `outputSchema` carries only metadata.
// - Every MCP/IPC boundary must re-parse with zod via `parseToolInput`/`parseToolOutput` because
//   refinements (year order, unique ids, safe paths, cross-references) cannot be expressed in
//   JSON Schema.
// - Real lesson and learning schemas are imported from `./lesson.js` and `./learning.js`.
import { z } from 'zod';
import {
  AddElementResult,
  AnnotateInput,
  AnnotateResult,
  AnswerFramePrimitive,
  BoardElementId,
  CheckType,
  CurvePrimitive,
  DiagramPrimitive,
  FrameContent,
  FramePrimitive,
  ImagePrimitive,
  MaterialRef,
  MicroTaskId,
  SeriesPrimitive,
  SlidePrimitive,
  TextPrimitive,
  UpdateElementResult,
} from './board.js';
import { EntityId } from './ids.js';
import {
  ConceptEdge,
  ConceptId,
  ConceptMastery,
  ConceptNode,
  Confidence,
  MisconceptionRecord,
  PlanItem,
  ReviewItem,
} from './learning.js';
import {
  HintLevel,
  LessonId,
  LessonStatus,
  MicroTask,
  SkippedStage,
  StageId,
  VerdictComment,
  VerdictStatus,
} from './lesson.js';
import { MaterialKind } from './material.js';
import { MAX_IMAGE_BASE64_CHARS } from './provider.js';

// ---------------------------------------------------------------------------
// Limits and shared atoms (reusing board.ts `MaterialRef`)
// ---------------------------------------------------------------------------

/** Maximum text length returned by `read_material` (truncated flag signals overflow). */
export const MAX_MATERIAL_CONTENT_CHARS = 200_000;

/**
 * Maximum relative tolerance allowed on model-supplied numeric items (25% of |expected|).
 * Enforced ONLY on MCP input schemas (`lesson_set_micro_task`, `review_items_save`), never on
 * stored `NumberMicroTask` / `NumberReviewItem` schemas.
 */
export const MAX_MODEL_RELATIVE_TOLERANCE = 0.25;

/**
 * Maximum absolute tolerance allowed on model-supplied numeric items when `expected === 0`.
 * Enforced ONLY on MCP input schemas (`lesson_set_micro_task`, `review_items_save`), never on
 * stored `NumberMicroTask` / `NumberReviewItem` schemas.
 */
export const MAX_MODEL_ZERO_TOLERANCE = 0.5;

/**
 * Maximum absolute tolerance a model may supply for a numeric expected value:
 * - when `expected === 0`: `MAX_MODEL_ZERO_TOLERANCE` (`0.5`)
 * - otherwise: `MAX_MODEL_RELATIVE_TOLERANCE * Math.abs(expected)` (`0.25 * |expected|`)
 */
export function maxModelTolerance(expected: number): number {
  return expected === 0
    ? MAX_MODEL_ZERO_TOLERANCE
    : MAX_MODEL_RELATIVE_TOLERANCE * Math.abs(expected);
}

const MODEL_TOLERANCE_RULE_MESSAGE = `tolerance must be at most ${MAX_MODEL_RELATIVE_TOLERANCE * 100}% of |expected|, or ${MAX_MODEL_ZERO_TOLERANCE} when expected is 0`;

function checkModelTolerance(
  item: {
    readonly check: 'number';
    readonly tolerance?: number | undefined;
    readonly expectedAnswer: { readonly check: 'number'; readonly value: number };
  },
  ctx: z.RefinementCtx,
  basePath: readonly (string | number)[],
): void {
  if (item.tolerance === undefined) return;
  const expected = item.expectedAnswer.value;
  if (!Number.isFinite(expected)) return;
  if (item.tolerance > maxModelTolerance(expected)) {
    ctx.addIssue({
      code: 'custom',
      message: MODEL_TOLERANCE_RULE_MESSAGE,
      path: [...basePath, 'tolerance'],
    });
  }
}

/** Course id from user configuration (no hardcoded course names). */
export const CourseId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'expected 1–64 chars: letters, digits, "_" or "-"')
  .describe('Course id from the user configuration.');
export type CourseId = z.infer<typeof CourseId>;

const URL_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/**
 * Relative path inside course materials reusing `MaterialRef` from `board.ts`, wrapped with
 * additional guards against NUL bytes and URL schemes (e.g. `file:`, `http:`).
 */
export const SafeMaterialPath = MaterialRef.refine(
  (p) => !p.includes('\0') && !URL_SCHEME_RE.test(p),
  'material path must not contain NUL bytes or URL schemes',
).describe(
  'Path relative to the course directory (e.g. "slides/lecture5.pdf"), without "..", NUL bytes, or URL schemes.',
);
export type SafeMaterialPath = z.infer<typeof SafeMaterialPath>;

/** Calendar date string in ISO `YYYY-MM-DD` format. */
export const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected ISO date YYYY-MM-DD')
  .describe('ISO calendar date in YYYY-MM-DD format.');
export type IsoDate = z.infer<typeof IsoDate>;

/** Bounded PNG payload shape for MCP `ImageContent` blocks (max 8 MiB of base64 text). */
export const PngImage = z.strictObject({
  mimeType: z.literal('image/png'),
  data: z
    .base64()
    .min(1)
    .max(MAX_IMAGE_BASE64_CHARS)
    .describe('Base64-encoded PNG image (max 8 MiB of base64 text).'),
});
export type PngImage = z.infer<typeof PngImage>;

const TargetFrameId = BoardElementId.describe(
  'Id of the target tutor frame, as returned by board_add_frame.',
);

const OptionalCourseId = CourseId.optional().describe(
  'Optional course id from user configuration. Defaults to the current course of the active lesson.',
);

/**
 * Model-proposed study plan item. `status` and `locked` are app-owned and omitted here so the
 * model cannot lock/unlock items or alter the status of locked/done items.
 */
export const PlanItemProposal = z
  .strictObject({
    id: EntityId,
    topic: z.string().trim().min(1).max(300),
    conceptIds: z.array(ConceptId).max(100),
    lessonTitle: z.string().trim().min(1).max(300).optional(),
    order: z.int().min(0),
    deadline: IsoDate.optional().describe('Optional linked deadline or exam date (YYYY-MM-DD).'),
  })
  .describe(
    'Proposed study plan item. Item status and locked state are app-owned and preserved by the app.',
  );
export type PlanItemProposal = z.infer<typeof PlanItemProposal>;

const ConceptNodeInput = z.strictObject({
  ...ConceptNode.shape,
  sources: z.array(SafeMaterialPath).max(50).optional(),
});

// ---------------------------------------------------------------------------
// Tool input / output schemas
// ---------------------------------------------------------------------------

// Board tools (wrapping board.ts primitives so every MCP inputSchema is top-level type: "object")

export const BoardAddFrameInput = z.strictObject({ element: FramePrimitive });
export type BoardAddFrameInput = z.infer<typeof BoardAddFrameInput>;
export const BoardAddTextInput = z.strictObject({
  frameId: TargetFrameId,
  element: TextPrimitive,
});
export type BoardAddTextInput = z.infer<typeof BoardAddTextInput>;
export const BoardAddCurveInput = z.strictObject({
  frameId: TargetFrameId,
  element: CurvePrimitive,
});
export type BoardAddCurveInput = z.infer<typeof BoardAddCurveInput>;
export const BoardAddSeriesInput = z.strictObject({
  frameId: TargetFrameId,
  element: SeriesPrimitive,
});
export type BoardAddSeriesInput = z.infer<typeof BoardAddSeriesInput>;
export const BoardAddSlideInput = z.strictObject({
  frameId: TargetFrameId,
  element: SlidePrimitive,
});
export type BoardAddSlideInput = z.infer<typeof BoardAddSlideInput>;
export const BoardAddImageInput = z.strictObject({
  frameId: TargetFrameId,
  element: ImagePrimitive,
});
export type BoardAddImageInput = z.infer<typeof BoardAddImageInput>;
export const BoardAddDiagramInput = z.strictObject({
  frameId: TargetFrameId,
  element: DiagramPrimitive,
});
export type BoardAddDiagramInput = z.infer<typeof BoardAddDiagramInput>;
export const BoardAnnotateInput = AnnotateInput;
export type BoardAnnotateInput = z.infer<typeof BoardAnnotateInput>;
export const BoardAddAnswerFrameInput = z.strictObject({
  frameId: TargetFrameId,
  element: AnswerFramePrimitive,
});
export type BoardAddAnswerFrameInput = z.infer<typeof BoardAddAnswerFrameInput>;

export const BoardCorrectStepInput = z.strictObject({
  id: BoardElementId.describe('Id of your own element, returned when you added it in this lesson.'),
  element: z
    .union([FramePrimitive, FrameContent])
    .describe('The whole corrected element, of the same kind as the old one.'),
  affectedTaskId: MicroTaskId.optional().describe(
    'The current task, if the mistake could have misled the student in it: wrong answers given so far then cost no attempt.',
  ),
});
export type BoardCorrectStepInput = z.infer<typeof BoardCorrectStepInput>;

// Verdict tool (ONLY for freehand answers; code checks number/direction/choice locally)

export const SubmitVerdictInput = z.strictObject({
  taskId: MicroTaskId,
  frameId: BoardElementId.optional().describe(
    'Answer frame id being graded (as returned by board_add_answer_frame), if present.',
  ),
  status: VerdictStatus,
  summary: z.string().trim().min(1).max(1000).describe('Short feedback shown to the student.'),
  comments: z.array(VerdictComment).max(20).optional(),
});
export type SubmitVerdictInput = z.infer<typeof SubmitVerdictInput>;

export const SubmitVerdictOutput = z.strictObject({
  accepted: z.boolean(),
  taskId: MicroTaskId,
  status: VerdictStatus,
  recordedEvidence: z.boolean(),
});
export type SubmitVerdictOutput = z.infer<typeof SubmitVerdictOutput>;

// Materials tools

export const SearchMaterialsInput = z.strictObject({
  query: z.string().trim().min(1).max(500).describe('Full-text search query.'),
  courseId: OptionalCourseId,
  kinds: z.array(MaterialKind).min(1).max(6).optional().describe('Filter by material kind.'),
  limit: z.int().min(1).max(50).optional().describe('Maximum number of results (default 10).'),
});
export type SearchMaterialsInput = z.infer<typeof SearchMaterialsInput>;

export const SearchMaterialHit = z.strictObject({
  path: SafeMaterialPath,
  kind: MaterialKind,
  page: z.int().min(1).optional().describe('1-based page number, when applicable.'),
  title: z.string().trim().min(1).max(300).optional(),
  snippet: z.string().max(1000),
  score: z.number().optional(),
});
export type SearchMaterialHit = z.infer<typeof SearchMaterialHit>;

export const SearchMaterialsOutput = z.strictObject({
  results: z.array(SearchMaterialHit),
  total: z.int().min(0),
});
export type SearchMaterialsOutput = z.infer<typeof SearchMaterialsOutput>;

export const ReadMaterialInput = z.strictObject({
  path: SafeMaterialPath,
  courseId: OptionalCourseId,
  page: z.int().min(1).optional().describe('1-based page number for multi-page documents.'),
  offset: z.int().min(0).optional().describe('Character offset for pagination.'),
  maxChars: z
    .int()
    .min(1)
    .max(50_000)
    .optional()
    .describe('Maximum characters to return (default app limit).'),
});
export type ReadMaterialInput = z.infer<typeof ReadMaterialInput>;

export const ReadMaterialOutput = z.strictObject({
  path: SafeMaterialPath,
  content: z.string().max(MAX_MATERIAL_CONTENT_CHARS),
  page: z.int().min(1).optional(),
  totalPages: z.int().min(1).optional(),
  truncated: z.boolean(),
  hasTranscript: z.boolean().optional(),
});
export type ReadMaterialOutput = z.infer<typeof ReadMaterialOutput>;

export const GetSlideImageInput = z.strictObject({
  slide: SafeMaterialPath,
  page: z.int().min(1).describe('1-based slide page number.'),
  courseId: OptionalCourseId,
});
export type GetSlideImageInput = z.infer<typeof GetSlideImageInput>;

/**
 * Metadata-only `structuredContent` returned by `get_slide_image`.
 * The actual PNG bytes are returned alongside as an MCP `ImageContent` content block.
 */
export const GetSlideImageOutput = z.strictObject({
  material: SafeMaterialPath,
  page: z.int().min(1),
  width: z.int().min(1),
  height: z.int().min(1),
  mimeType: z.literal('image/png'),
});
export type GetSlideImageOutput = z.infer<typeof GetSlideImageOutput>;

// Lesson tools

export const LessonGetStateInput = z.strictObject({
  lessonId: LessonId.optional().describe('Omit to read the currently active lesson.'),
});
export type LessonGetStateInput = z.infer<typeof LessonGetStateInput>;

export const LessonStageInfo = z.strictObject({
  id: StageId,
  title: z.string().trim().min(1).max(200),
  completed: z.boolean(),
  skipped: z.literal(true).optional().describe('Left out with a reason; do not go back to it.'),
});
export type LessonStageInfo = z.infer<typeof LessonStageInfo>;

export const LessonGetStateOutput = z.strictObject({
  lessonId: LessonId,
  courseId: CourseId,
  templateId: z.string().trim().min(1).max(128),
  status: LessonStatus,
  currentStage: StageId,
  stages: z.array(LessonStageInfo).min(1),
  activeMicroTaskId: MicroTaskId.nullable(),
  currentHintLevel: HintLevel,
  lastConfidence: Confidence.nullable(),
});
export type LessonGetStateOutput = z.infer<typeof LessonGetStateOutput>;

export const LessonSetStageInput = z
  .strictObject({
    lessonId: LessonId,
    skipped: z
      .array(SkippedStage)
      .min(1)
      .max(20)
      .optional()
      .describe(
        'Stages between the current one and stageId that do not fit the topic, with reasons.',
      ),
    stageId: StageId,
    completedStageSummary: z
      .string()
      .trim()
      .min(1)
      .max(4000)
      .optional()
      .describe('Optional compressed summary of the stage being left (context economy).'),
  })
  .superRefine((input, ctx) => {
    const ids = (input.skipped ?? []).map((stage) => stage.stageId);
    if (new Set(ids).size !== ids.length || ids.includes(input.stageId)) {
      ctx.addIssue({
        code: 'custom',
        message: 'skipped stages must be unique and must not include stageId',
        path: ['skipped'],
      });
    }
  });
export type LessonSetStageInput = z.infer<typeof LessonSetStageInput>;

export const LessonSetStageOutput = z.strictObject({
  lessonId: LessonId,
  previousStage: StageId,
  currentStage: StageId,
  status: LessonStatus,
});
export type LessonSetStageOutput = z.infer<typeof LessonSetStageOutput>;

export const LessonSaveSummaryInput = z.strictObject({
  lessonId: LessonId,
  summary: z.string().trim().min(1).max(8000),
  keyTakeaways: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  nextLessonPreview: z.string().trim().min(1).max(2000).optional(),
  coveredConceptIds: z.array(ConceptId).max(50).optional(),
});
export type LessonSaveSummaryInput = z.infer<typeof LessonSaveSummaryInput>;

export const LessonSaveSummaryOutput = z.strictObject({
  lessonId: LessonId,
  saved: z.boolean(),
  status: LessonStatus,
});
export type LessonSaveSummaryOutput = z.infer<typeof LessonSaveSummaryOutput>;

/**
 * Input of `lesson_set_micro_task`. Reuses `MicroTask` directly (no schema duplication) and
 * enforces model tolerance caps (`MAX_MODEL_RELATIVE_TOLERANCE` / `MAX_MODEL_ZERO_TOLERANCE`)
 * at the MCP input boundary only.
 */
export const LessonSetMicroTaskInput = z
  .strictObject({
    lessonId: LessonId.optional().describe(
      'Omit to register the task in the currently active lesson.',
    ),
    task: MicroTask,
  })
  .superRefine((payload, ctx) => {
    if (payload.task.check === 'number') {
      checkModelTolerance(payload.task, ctx, ['task']);
    }
  });
export type LessonSetMicroTaskInput = z.infer<typeof LessonSetMicroTaskInput>;

/**
 * Output of `lesson_set_micro_task`. Intentionally returns ONLY `taskId` and `check` — never
 * `expectedAnswer`, `tolerance`, `hints`, or `rubric`.
 */
export const LessonSetMicroTaskOutput = z.strictObject({
  taskId: MicroTaskId,
  check: CheckType,
});
export type LessonSetMicroTaskOutput = z.infer<typeof LessonSetMicroTaskOutput>;

// Learner tools (aligned with TASKS.md AGENT-09)

export const LearnerGetStateInput = z.strictObject({
  courseId: CourseId,
  conceptIds: z.array(ConceptId).max(200).optional(),
  includeMisconceptions: z.boolean().optional(),
});
export type LearnerGetStateInput = z.infer<typeof LearnerGetStateInput>;

export const LearnerGetStateOutput = z.strictObject({
  courseId: CourseId,
  concepts: z.array(ConceptMastery),
  weakConceptIds: z.array(ConceptId),
  fadingConceptIds: z.array(ConceptId),
  misconceptions: z.array(MisconceptionRecord),
});
export type LearnerGetStateOutput = z.infer<typeof LearnerGetStateOutput>;

export const LearnerRecordMisconceptionInput = z.strictObject({
  courseId: CourseId,
  conceptId: ConceptId,
  description: z.string().trim().min(1).max(1000),
  taskId: MicroTaskId.optional(),
});
export type LearnerRecordMisconceptionInput = z.infer<typeof LearnerRecordMisconceptionInput>;

export const LearnerRecordMisconceptionOutput = z.strictObject({
  id: EntityId,
  conceptId: ConceptId,
  recorded: z.boolean(),
});
export type LearnerRecordMisconceptionOutput = z.infer<typeof LearnerRecordMisconceptionOutput>;

// Learning artifacts persistence tools (explicit student action only)

export const ConceptsSaveInput = z
  .strictObject({
    courseId: CourseId,
    version: z.int().min(1),
    concepts: z.array(ConceptNodeInput).min(1).max(500),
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
export type ConceptsSaveInput = z.infer<typeof ConceptsSaveInput>;

export const ConceptsSaveOutput = z.strictObject({
  saved: z.boolean(),
  courseId: CourseId,
  conceptCount: z.int().min(0),
  edgeCount: z.int().min(0),
});
export type ConceptsSaveOutput = z.infer<typeof ConceptsSaveOutput>;

export const PlanSaveInput = z
  .strictObject({
    courseId: CourseId,
    version: z.int().min(1),
    items: z.array(PlanItemProposal).min(1).max(200),
  })
  .superRefine((plan, ctx) => {
    const ids = new Set<string>();
    const orders = new Set<number>();
    for (const [i, item] of plan.items.entries()) {
      if (ids.has(item.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate plan item id "${item.id}"`,
          path: ['items', i, 'id'],
        });
      }
      ids.add(item.id);
      if (orders.has(item.order)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate plan item order ${item.order}`,
          path: ['items', i, 'order'],
        });
      }
      orders.add(item.order);
    }
  });
export type PlanSaveInput = z.infer<typeof PlanSaveInput>;

export const PlanSaveOutput = z.strictObject({
  saved: z.boolean(),
  courseId: CourseId,
  itemCount: z.int().min(0),
  lockedCount: z.int().min(0),
  items: z.array(PlanItem).optional(),
});
export type PlanSaveOutput = z.infer<typeof PlanSaveOutput>;

export const ReviewItemsSaveInput = z
  .strictObject({
    courseId: CourseId,
    items: z.array(ReviewItem).min(1).max(50),
  })
  .superRefine((payload, ctx) => {
    const ids = new Set<string>();
    for (const [i, item] of payload.items.entries()) {
      if (ids.has(item.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate review item id "${item.id}"`,
          path: ['items', i, 'id'],
        });
      }
      ids.add(item.id);
      if (item.check === 'number') {
        checkModelTolerance(item, ctx, ['items', i]);
      }
    }
  });
export type ReviewItemsSaveInput = z.infer<typeof ReviewItemsSaveInput>;

export const ReviewItemsSaveOutput = z.strictObject({
  saved: z.boolean(),
  courseId: CourseId,
  savedCount: z.int().min(0),
  codeCheckedCount: z.int().min(0),
});
export type ReviewItemsSaveOutput = z.infer<typeof ReviewItemsSaveOutput>;

// ---------------------------------------------------------------------------
// Catalog definition and boundary parsers
// ---------------------------------------------------------------------------

export interface McpToolDefinition {
  readonly description: string;
  readonly inputSchema: z.ZodType;
  readonly outputSchema: z.ZodType;
}

/** Complete catalog of MCP tools exposed by `@tutor/mcp-server`. */
export const mcpTools = {
  board_add_frame: {
    description:
      'Create a new top-level lesson step frame on the board. Call this before adding content elements and reuse the returned id as frameId; the board places frames automatically without coordinates.',
    inputSchema: BoardAddFrameInput,
    outputSchema: AddElementResult,
  },
  board_add_text: {
    description:
      'Add plain text or a KaTeX formula (set latex: true) inside an existing frame (frameId is returned by board_add_frame).',
    inputSchema: BoardAddTextInput,
    outputSchema: AddElementResult,
  },
  board_add_curve: {
    description:
      'Add a catalogue function curve (e.g. demand, supply) with an optional animated shift inside an existing frame (frameId is returned by board_add_frame).',
    inputSchema: BoardAddCurveInput,
    outputSchema: AddElementResult,
  },
  board_add_series: {
    description:
      'Add a real-world data series chart inside an existing frame (frameId is returned by board_add_frame). The app fetches the numbers from configured data sources; never fabricate data points.',
    inputSchema: BoardAddSeriesInput,
    outputSchema: AddElementResult,
  },
  board_add_slide: {
    description:
      'Place a course presentation slide page inside an existing frame (frameId is returned by board_add_frame) so you can explain or annotate it.',
    inputSchema: BoardAddSlideInput,
    outputSchema: AddElementResult,
  },
  board_add_image: {
    description:
      'Search and place a freely licensed image (Wikimedia Commons) inside an existing frame (frameId is returned by board_add_frame). Only license: "free" is permitted.',
    inputSchema: BoardAddImageInput,
    outputSchema: AddElementResult,
  },
  board_add_diagram: {
    description:
      'Add a structured blocks-and-arrows diagram or a Mermaid diagram inside an existing frame (frameId is returned by board_add_frame). Mermaid diagrams are rendered as a single SVG image, so annotations target the whole block.',
    inputSchema: BoardAddDiagramInput,
    outputSchema: AddElementResult,
  },
  board_annotate: {
    description:
      'Attach an arrow or highlight annotation with an optional short label to an existing board element by its id. For Mermaid diagrams, annotations target the whole block.',
    inputSchema: BoardAnnotateInput,
    outputSchema: AnnotateResult,
  },
  board_add_answer_frame: {
    description:
      'Add a student answer frame next to a tutor frame (frameId is the parent tutor frame returned by board_add_frame; an answer frame cannot be a parent) for a micro-task. Call lesson_set_micro_task first and pass its taskId as element.answer. Uses an input widget by check type (number, direction, choice, freehand) plus a free pen area. Do not include the correct answer.',
    inputSchema: BoardAddAnswerFrameInput,
    outputSchema: AddElementResult,
  },
  board_correct_step: {
    description:
      'Correct your own mistake on the board: replaces one of your elements in place and marks it as corrected. Use it whenever something you put on the board is wrong; an apology in chat alone is not enough. The id must be of an element you added in this lesson; answer frames, annotations and student drawings cannot be corrected, and the kind of the element cannot change.',
    inputSchema: BoardCorrectStepInput,
    outputSchema: UpdateElementResult,
  },
  submit_verdict: {
    description:
      'Submit the grading verdict for a student micro-task answer. Use only for freehand answers (explanations or graphs); code checks number, direction, and choice locally without calling you. Optional comment region is a normalized [0..1] rectangle covering the exact answer-frame rectangle without padding on the snapshot image you received (allowed only for verdict comments; never used to place board elements). Omit region to apply the comment to the whole frame.',
    inputSchema: SubmitVerdictInput,
    outputSchema: SubmitVerdictOutput,
  },
  search_materials: {
    description:
      'Search course materials (slides, transcripts, assignments, notes) via local SQLite FTS. Returns relative file paths, optional page numbers, and snippets. Optional courseId defaults to the current course of the active lesson.',
    inputSchema: SearchMaterialsInput,
    outputSchema: SearchMaterialsOutput,
  },
  read_material: {
    description:
      'Read text from a course material file relative to the course directory (e.g. "slides/lecture5.pdf"; max 200k chars; truncated is true if clipped). Prefer this over images for slides to save context. Supports page and offset slicing. Optional courseId defaults to the current course of the active lesson.',
    inputSchema: ReadMaterialInput,
    outputSchema: ReadMaterialOutput,
  },
  get_slide_image: {
    description:
      'Fetch a rendered PNG of a single presentation slide page. The PNG itself is returned as an MCP ImageContent block, while structuredContent contains only metadata (material, page, width, height, mimeType). Use only when visual layout, diagrams, or formulas cannot be understood from read_material text. Optional courseId defaults to the current course of the active lesson.',
    inputSchema: GetSlideImageInput,
    outputSchema: GetSlideImageOutput,
  },
  lesson_get_state: {
    description:
      'Get the current lesson state: template, stages, active stage, active micro-task, hint level used, and last student confidence.',
    inputSchema: LessonGetStateInput,
    outputSchema: LessonGetStateOutput,
  },
  lesson_set_stage: {
    description:
      'Move the active lesson to the given stage. Optionally pass a short compressed summary of the stage you just finished to keep context small. A stage that does not fit the topic is listed in skipped with a short reason for the student.',
    inputSchema: LessonSetStageInput,
    outputSchema: LessonSetStageOutput,
  },
  lesson_save_summary: {
    description:
      'Save the end-of-lesson summary, key takeaways, and preview of the next lesson. Complements numeric mastery scores; does not replace them.',
    inputSchema: LessonSaveSummaryInput,
    outputSchema: LessonSaveSummaryOutput,
  },
  lesson_set_micro_task: {
    description:
      'Register a practice micro-task (prompt, conceptId, check type, options/directions/unit, expectedAnswer for code-checked types, and optional ordered hints) with the app BEFORE placing the answer frame. Order is mandatory: call lesson_set_micro_task first, then call board_add_answer_frame referring to the same task id via element.answer. Never write expectedAnswer (or reveal hints early) on the board or in chat — the app stores them privately and returns only taskId and check. For check: "number", optional tolerance must be <= 25% of |expectedAnswer.value| (when expectedAnswer.value is 0, tolerance must be <= 0.5); this bound is enforced at runtime because it cannot be expressed in JSON Schema. Host behaviour: registering a task id that already has a submitted answer is an error.',
    inputSchema: LessonSetMicroTaskInput,
    outputSchema: LessonSetMicroTaskOutput,
  },
  learner_get_state: {
    description:
      'Get the learner mastery state for a course: concept states, weak and fading concepts, and recorded misconceptions. Use this to plan recap or adapt explanations.',
    inputSchema: LearnerGetStateInput,
    outputSchema: LearnerGetStateOutput,
  },
  learner_record_misconception: {
    description:
      'Record a concrete misconception when the learner is confident but wrong, linked to a concept id, so it can be addressed in later lessons or exam prep. Learner confidence is recorded by the app; do not pass it.',
    inputSchema: LearnerRecordMisconceptionInput,
    outputSchema: LearnerRecordMisconceptionOutput,
  },
  concepts_save: {
    description:
      'Save or update the course concept graph (concepts, prerequisite edges, material sources). Only call when the student explicitly asks to build or update the graph.',
    inputSchema: ConceptsSaveInput,
    outputSchema: ConceptsSaveOutput,
  },
  plan_save: {
    description:
      'Propose or update the course study plan (topics, concepts, order, lessons, optional deadlines). Only call when the student explicitly asks to build or update the plan. Status and locked flags are app-owned and cannot be set by the model; the app preserves locked and completed items.',
    inputSchema: PlanSaveInput,
    outputSchema: PlanSaveOutput,
  },
  review_items_save: {
    description:
      'Save interactive review items to the course review bank (prefer code-checked formats: number, direction, choice). Code-checked items must include the local checking data (expectedAnswer, plus directions or options); freehand items must omit it. For check: "number", optional tolerance must be <= 25% of |expectedAnswer.value| (when expectedAnswer.value is 0, tolerance must be <= 0.5); this bound is enforced at runtime because it cannot be expressed in JSON Schema. Only call during a student-initiated session.',
    inputSchema: ReviewItemsSaveInput,
    outputSchema: ReviewItemsSaveOutput,
  },
} as const satisfies Record<string, McpToolDefinition>;

export type McpToolName = keyof typeof mcpTools;

export const MCP_TOOL_NAMES = Object.keys(mcpTools) as McpToolName[];

export type McpToolInput<N extends McpToolName> = z.output<(typeof mcpTools)[N]['inputSchema']>;
export type McpToolOutput<N extends McpToolName> = z.output<(typeof mcpTools)[N]['outputSchema']>;

export type ToolValidationIssue = {
  path: string;
  message: string;
};

export type ToolParseError = {
  code: 'unknown_tool' | 'invalid_input' | 'invalid_output';
  tool: string;
  message: string;
  issues: ToolValidationIssue[];
};

export type ToolParseResult<T> = { ok: true; data: T } | { ok: false; error: ToolParseError };

/** Type guard checking own-property membership in `mcpTools` (rejects prototype keys). */
export function isMcpToolName(name: string): name is McpToolName {
  return Object.prototype.hasOwnProperty.call(mcpTools, name);
}

function parseToolPayload<T>(
  name: string,
  raw: unknown,
  schemaKey: 'inputSchema' | 'outputSchema',
  errorCode: 'invalid_input' | 'invalid_output',
): ToolParseResult<T> {
  if (!isMcpToolName(name)) {
    return {
      ok: false,
      error: {
        code: 'unknown_tool',
        tool: name,
        message: `Unknown MCP tool "${name}"`,
        issues: [],
      },
    };
  }
  const schema: z.ZodType = mcpTools[name][schemaKey];
  const result = schema.safeParse(raw);
  if (!result.success) {
    const label = errorCode === 'invalid_input' ? 'input' : 'output';
    return {
      ok: false,
      error: {
        code: errorCode,
        tool: name,
        message: `Invalid ${label} for tool "${name}"`,
        issues: result.error.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          message: issue.message,
        })),
      },
    };
  }
  return { ok: true, data: result.data as T };
}

/** Validates raw MCP tool input against the tool's zod schema (including refinements). */
export function parseToolInput<N extends McpToolName>(
  name: N,
  raw: unknown,
): ToolParseResult<McpToolInput<N>>;
export function parseToolInput(
  name: string,
  raw: unknown,
): ToolParseResult<McpToolInput<McpToolName>>;
export function parseToolInput(
  name: string,
  raw: unknown,
): ToolParseResult<McpToolInput<McpToolName>> {
  return parseToolPayload<McpToolInput<McpToolName>>(name, raw, 'inputSchema', 'invalid_input');
}

/** Validates MCP tool output before returning it across the boundary. */
export function parseToolOutput<N extends McpToolName>(
  name: N,
  raw: unknown,
): ToolParseResult<McpToolOutput<N>>;
export function parseToolOutput(
  name: string,
  raw: unknown,
): ToolParseResult<McpToolOutput<McpToolName>>;
export function parseToolOutput(
  name: string,
  raw: unknown,
): ToolParseResult<McpToolOutput<McpToolName>> {
  return parseToolPayload<McpToolOutput<McpToolName>>(name, raw, 'outputSchema', 'invalid_output');
}

// ---------------------------------------------------------------------------
// Trusted tool result report (Electron main -> lesson runner)
// ---------------------------------------------------------------------------

/** Typed `{ toolName, input, output }` report for a single catalog tool `N`. */
export type ToolResultReportFor<N extends McpToolName> = {
  readonly toolName: N;
  readonly input: McpToolInput<N>;
  readonly output: McpToolOutput<N>;
};

/**
 * Discriminated union of `{ toolName, input, output }` across the entire `mcpTools` catalog.
 *
 * TRUST RULE: Composed EXCLUSIVELY by Electron main from a tool call that arrived over the
 * authenticated local channel (ADR 0012) from our own `@tutor/mcp-server` process and was
 * validated with zod (input), together with the result main produced or received from the board.
 * Must NEVER be constructed from ACP `tool_call` events, `tool_call_update` payloads, display
 * titles, or agent text — those are untrusted provider/model outputs and do not carry validated
 * arguments or results. See docs/adr/0015-lesson-host.md.
 */
export type ToolResultReport = {
  [N in McpToolName]: ToolResultReportFor<N>;
}[McpToolName];

const ToolResultReportEnvelope = z.strictObject({
  toolName: z.string(),
  input: z.unknown(),
  output: z.unknown(),
});

/**
 * Parses a raw `{ toolName, input, output }` envelope against the catalog's zod input and
 * output schemas (including all refinements).
 *
 * TRUST RULE: This validates the *shape* of a report, not its *origin*. Accept reports ONLY
 * when composed by Electron main from a zod-validated call arriving over the authenticated local
 * channel from our own `@tutor/mcp-server` process together with the result main produced or
 * received from the board — never from ACP `tool_call` events, display titles, or agent text.
 * See docs/adr/0015-lesson-host.md.
 */
export function parseToolResultReport(raw: unknown): ToolParseResult<ToolResultReport> {
  const envelope = ToolResultReportEnvelope.safeParse(raw);
  if (!envelope.success) {
    return {
      ok: false,
      error: {
        code: 'invalid_input',
        tool: '',
        message: 'Invalid tool result report envelope',
        issues: envelope.error.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          message: issue.message,
        })),
      },
    };
  }

  const { toolName, input, output } = envelope.data;
  if (!isMcpToolName(toolName)) {
    return {
      ok: false,
      error: {
        code: 'unknown_tool',
        tool: toolName,
        message: `Unknown MCP tool "${toolName}"`,
        issues: [],
      },
    };
  }

  const parsedInput = parseToolInput(toolName, input);
  if (!parsedInput.ok) return parsedInput;

  const parsedOutput = parseToolOutput(toolName, output);
  if (!parsedOutput.ok) return parsedOutput;

  return {
    ok: true,
    data: {
      toolName,
      input: parsedInput.data,
      output: parsedOutput.data,
    } as ToolResultReport,
  };
}
