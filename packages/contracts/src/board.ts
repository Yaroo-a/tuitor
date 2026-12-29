// Board contract: primitives the tutor puts on the board, the answer frame and `BoardApi`.
//
// Wire format follows docs/SPEC.md («Дошка: примітиви і layout-рушій»): every primitive is a
// flat JSON object whose *key* names the primitive (`{"frame": …}`, `{"curve": …}`). The model
// never sends coordinates — there are no position/size fields anywhere in this file; layout is
// the board's job. Objects are strict: unknown keys are rejected, so a coordinate smuggled in as
// `x`/`y` fails validation at the MCP/IPC boundary.
//
// Catalogues (curve ids, series ids, countries) are data owned by their packages
// (QUESTIONS.md п.9), so the contract only fixes the id *format*, not an enum.
import { z } from 'zod';
import { EntityId, LocalId } from './ids.js';
import { MAX_IMAGE_BASE64_CHARS } from './provider.js';

// ---------------------------------------------------------------------------
// Identifiers and shared atoms
// ---------------------------------------------------------------------------

/** Id of an element on the board. Assigned by the board, returned from `add`/`annotate`. */
export const BoardElementId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'expected 1–64 chars: letters, digits, "_" or "-"')
  .describe('Id of a board element, as returned by the board when it was added.');
export type BoardElementId = z.infer<typeof BoardElementId>;

/** Who owns an element. Student eraser/undo never touch `tutor` elements (SPEC). */
export const Author = z.enum(['tutor', 'student']);
export type Author = z.infer<typeof Author>;

/** Catalogue id (curves, series): lowercase slug, e.g. `demand`, `is-lm`, `marginal_cost`. */
const CatalogId = z
  .string()
  .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/, 'expected a lowercase catalogue id like "demand"')
  .max(64);

/** Id of a micro-task. The full `MicroTask` lives in lesson.ts (CONTRACT-05). */
export const MicroTaskId = EntityId.describe('Id of the micro-task this answer frame belongs to.');
export type MicroTaskId = z.infer<typeof MicroTaskId>;

const Label = z.string().trim().min(1).max(200);

// ---------------------------------------------------------------------------
// The 8 primitives (SPEC table)
// ---------------------------------------------------------------------------

/** Frame: a lesson step block, container for the other primitives. `{"frame":"Крок 2: зсув попиту"}` */
export const FramePrimitive = z
  .strictObject({
    frame: Label.describe('Frame title, e.g. "Крок 2: зсув попиту".'),
  })
  .describe('Frame: a block for one lesson step; other primitives are placed inside it.');
export type FramePrimitive = z.infer<typeof FramePrimitive>;

/** Text, optionally KaTeX. `{"text":"Y = C + I + G","latex":true}` */
export const TextPrimitive = z
  .strictObject({
    text: z
      .string()
      .trim()
      .min(1)
      .max(10_000)
      .describe('Plain text, or a KaTeX formula when latex is true.'),
    latex: z.boolean().optional().describe('Render text as a KaTeX formula. Default false.'),
  })
  .describe('Text or a KaTeX formula.');
export type TextPrimitive = z.infer<typeof TextPrimitive>;

/** Animated parameter shift of a curve, in the curve's own units. */
export const CurveShift = z
  .strictObject({
    from: z.number(),
    to: z.number(),
  })
  .describe('Animate the curve shift parameter from → to.');
export type CurveShift = z.infer<typeof CurveShift>;

/** Function curve from the curve catalogue. `{"curve":"demand","shift":{"from":0,"to":20}}` */
export const CurvePrimitive = z
  .strictObject({
    curve: CatalogId.describe('Curve id from the curve catalogue, e.g. "demand", "supply", "ad".'),
    shift: CurveShift.optional(),
  })
  .describe('Function curve from the catalogue with an optional animated shift.');
export type CurvePrimitive = z.infer<typeof CurvePrimitive>;

const Year = z.int().min(1800).max(2100);

/** Real data series fetched by the app, never by the model. `{"series":"inflation","country":"UA","years":[2015,2025]}` */
export const SeriesPrimitive = z
  .strictObject({
    series: CatalogId.describe('Series id from the series catalogue, e.g. "inflation", "gdp".'),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/, 'expected a 2-letter uppercase code like "UA", "US", "EU"')
      .describe('Two-letter region code, e.g. "UA", "US", "EU".'),
    years: z
      .tuple([Year, Year])
      .refine(([from, to]) => from <= to, 'years must be [from, to] with from <= to')
      .describe('Inclusive year range [from, to].'),
  })
  .describe(
    'Real data series; the app fetches the numbers (World Bank, FRED, NBU), not the model.',
  );
export type SeriesPrimitive = z.infer<typeof SeriesPrimitive>;

/** Material reference relative to the course directory (e.g. `slides/lecture5.pdf`): no absolute paths, no `..`. */
export const MaterialRef = z
  .string()
  .min(1)
  .max(260)
  .refine(
    (p) => !/^([/\\]|[A-Za-z]:)/.test(p) && !p.split(/[/\\]/).includes('..'),
    'expected a path relative to the course materials, without ".."',
  )
  .describe(
    'Path relative to the course directory (e.g. "slides/lecture5.pdf"); no absolute paths or "..".',
  );
export type MaterialRef = z.infer<typeof MaterialRef>;

/** Page of a course presentation. `{"slide":"lecture5.pdf","page":12}` */
export const SlidePrimitive = z
  .strictObject({
    slide: MaterialRef.describe(
      'Slide deck path relative to the course directory, e.g. "slides/lecture5.pdf".',
    ),
    page: z.int().min(1).describe('1-based page number.'),
  })
  .describe('A page of a course presentation; annotations can be drawn over it.');
export type SlidePrimitive = z.infer<typeof SlidePrimitive>;

/** Freely licensed image found by the app (Wikimedia Commons). `{"image":"query","license":"free"}` */
export const ImagePrimitive = z
  .strictObject({
    image: z.string().trim().min(1).max(200).describe('Search query for a freely licensed image.'),
    license: z.literal('free').describe('Only freely licensed images are allowed.'),
  })
  .describe('Freely licensed image (Wikimedia Commons) found by the app from a search query.');
export type ImagePrimitive = z.infer<typeof ImagePrimitive>;

/** Mermaid source rendered as one SVG image; annotations target the whole block (QUESTIONS п.13). */
export const MermaidDiagram = z.strictObject({
  diagram: z.literal('mermaid'),
  src: z.string().trim().min(1).max(20_000).describe('Mermaid source.'),
});

/** Blocks and arrows, laid out by the board. */
export const BlocksDiagram = z
  .strictObject({
    diagram: z.literal('blocks'),
    blocks: z
      .array(z.strictObject({ id: LocalId, label: Label }))
      .min(1)
      .max(50),
    arrows: z
      .array(z.strictObject({ from: LocalId, to: LocalId, label: Label.optional() }))
      .max(100)
      .optional(),
  })
  .superRefine((d, ctx) => {
    const ids = new Set<string>();
    for (const [i, b] of d.blocks.entries()) {
      if (ids.has(b.id))
        ctx.addIssue({
          code: 'custom',
          message: `duplicate block id "${b.id}"`,
          path: ['blocks', i, 'id'],
        });
      ids.add(b.id);
    }
    for (const [i, a] of (d.arrows ?? []).entries()) {
      for (const end of ['from', 'to'] as const) {
        if (!ids.has(a[end])) {
          ctx.addIssue({
            code: 'custom',
            message: `unknown block id "${a[end]}"`,
            path: ['arrows', i, end],
          });
        }
      }
    }
  });

/** Diagram: blocks/arrows or Mermaid. `{"diagram":"mermaid","src":"..."}` */
export const DiagramPrimitive = z
  .discriminatedUnion('diagram', [MermaidDiagram, BlocksDiagram])
  .describe('Diagram: blocks and arrows, or Mermaid source.');
export type DiagramPrimitive = z.infer<typeof DiagramPrimitive>;

export const AnnotationKind = z.enum(['arrow', 'highlight']);
export type AnnotationKind = z.infer<typeof AnnotationKind>;

/** Arrow or highlight on any element. `{"annotate":"<id>","kind":"arrow"}`; `annotate` is the target id. */
export const AnnotationPrimitive = z
  .strictObject({
    annotate: BoardElementId.describe('Id of the target element (targetId).'),
    kind: AnnotationKind,
    label: Label.optional().describe('Short note next to the arrow/highlight.'),
  })
  .describe('Arrow or highlight on an existing board element.');
export type AnnotationPrimitive = z.infer<typeof AnnotationPrimitive>;

// ---------------------------------------------------------------------------
// Answer frame (SPEC «Практика і перевірка», QUESTIONS п.2)
// ---------------------------------------------------------------------------

/** How an answer is checked. Shared with `MicroTask` in lesson.ts (CONTRACT-05). */
export const CheckType = z.enum(['number', 'direction', 'choice', 'freehand']);
export type CheckType = z.infer<typeof CheckType>;

/** Direction of a curve shift; `none` = the curve does not move. */
export const ShiftDirection = z.enum(['left', 'right', 'up', 'down', 'none']);
export type ShiftDirection = z.infer<typeof ShiftDirection>;

export const ChoiceOption = z.strictObject({ id: LocalId, label: Label });
export type ChoiceOption = z.infer<typeof ChoiceOption>;

/** Unit label attached to a numeric answer, prompt, or review item (no conversion in contracts). */
export const NumberUnit = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .describe(
    'Unit label (1–32 trimmed chars). Normalization and comparison live in @tutor/checkers.',
  );
export type NumberUnit = z.infer<typeof NumberUnit>;

/** Bounded raw text typed by the student for a numeric answer (parsing lives in @tutor/checkers). */
export const NumberRawInput = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .describe(
    'Exact text the student typed, trimmed (1–64 chars). Parsing lives in @tutor/checkers, not in the contract.',
  );
export type NumberRawInput = z.infer<typeof NumberRawInput>;

/**
 * Allowed absolute tolerance (inclusive, finite, >= 0) for numeric answer checking.
 * Shared by `NumberMicroTask`, `NumberReviewItem`, and `NumberReviewPayload`.
 * When omitted, `@tutor/checkers` applies its documented default fallback.
 */
export const NumberTolerance = z
  .number()
  .min(0)
  .describe(
    'Allowed absolute tolerance for numeric check (inclusive, finite, >= 0). When omitted, @tutor/checkers applies its documented default.',
  );
export type NumberTolerance = z.infer<typeof NumberTolerance>;

const answerBase = { answer: MicroTaskId };

/**
 * «Твоя відповідь» frame next to a tutor frame: a widget by check type plus a free pen area.
 * Holds no correct answer — the board only collects input, checkers decide (QUESTIONS п.2).
 */
export const AnswerFramePrimitive = z
  .discriminatedUnion('check', [
    z.strictObject({
      ...answerBase,
      check: z.literal('number'),
      unit: NumberUnit.optional().describe('Unit shown next to the number field.'),
    }),
    z.strictObject({
      ...answerBase,
      check: z.literal('direction'),
      directions: z
        .array(ShiftDirection)
        .min(2)
        .refine((a) => new Set(a).size === a.length, 'directions must be unique')
        .describe('Direction buttons to offer.'),
    }),
    z.strictObject({
      ...answerBase,
      check: z.literal('choice'),
      options: z
        .array(ChoiceOption)
        .min(2)
        .max(8)
        .refine((a) => new Set(a.map((o) => o.id)).size === a.length, 'option ids must be unique'),
    }),
    z.strictObject({ ...answerBase, check: z.literal('freehand') }),
  ])
  .describe('Answer frame for a micro-task: input widget by check type plus a free pen area.');
export type AnswerFramePrimitive = z.infer<typeof AnswerFramePrimitive>;

/**
 * Structured value the student entered in the answer widget. Freehand answers have none.
 * For `check: "number"`, `value` stays the parsed finite number; optional `raw` preserves the
 * exact trimmed text the student typed and optional `unit` carries the entered unit label.
 * String parsing and unit normalization/comparison live in `@tutor/checkers`, not in the contract.
 */
export const AnswerValue = z.discriminatedUnion('check', [
  z.strictObject({
    check: z.literal('number'),
    value: z.number(),
    raw: NumberRawInput.optional(),
    unit: NumberUnit.optional(),
  }),
  z.strictObject({ check: z.literal('direction'), value: ShiftDirection }),
  z.strictObject({ check: z.literal('choice'), optionId: LocalId }),
]);
export type AnswerValue = z.infer<typeof AnswerValue>;

// ---------------------------------------------------------------------------
// Unions and element model
// ---------------------------------------------------------------------------

/** Content that goes inside a frame via `BoardApi.add`. */
export const FrameContent = z.union([
  TextPrimitive,
  CurvePrimitive,
  SeriesPrimitive,
  SlidePrimitive,
  ImagePrimitive,
  DiagramPrimitive,
]);
export type FrameContent = z.infer<typeof FrameContent>;

/** Anything stored on the board: the 8 SPEC primitives plus the answer frame. */
export const BoardPrimitive = z.union([
  FramePrimitive,
  TextPrimitive,
  CurvePrimitive,
  SeriesPrimitive,
  SlidePrimitive,
  ImagePrimitive,
  DiagramPrimitive,
  AnnotationPrimitive,
  AnswerFramePrimitive,
]);
export type BoardPrimitive = z.infer<typeof BoardPrimitive>;

export const PRIMITIVE_KINDS = [
  'frame',
  'text',
  'curve',
  'series',
  'slide',
  'image',
  'diagram',
  'annotation',
  'answer',
] as const;
export type PrimitiveKind = (typeof PRIMITIVE_KINDS)[number];

/** Kind of a validated primitive, derived from its discriminating key. */
export function primitiveKind(p: BoardPrimitive): PrimitiveKind {
  if ('frame' in p) return 'frame';
  if ('text' in p) return 'text';
  if ('curve' in p) return 'curve';
  if ('series' in p) return 'series';
  if ('slide' in p) return 'slide';
  if ('image' in p) return 'image';
  if ('diagram' in p) return 'diagram';
  if ('annotate' in p) return 'annotation';
  return 'answer';
}

/** A tutor-created element as the board stores it (no geometry: layout is derived). */
export const BoardElement = z
  .strictObject({
    id: BoardElementId,
    author: Author,
    /**
     * Parent tutor `frame` id (`null` for top-level `frame` primitives).
     * For an `answer` frame, `parentId` is the id of the tutor `frame` it belongs to
     * (logical link, not nesting — Excalidraw has no nested frames; SPIKE-05).
     * An `answer` frame can never be a parent.
     */
    parentId: BoardElementId.nullable().describe(
      'Parent tutor frame id; null for top-level frames. For an answer frame, this is the id of the tutor frame it belongs to (logical link, not nesting). An answer frame cannot be a parent.',
    ),
    primitive: BoardPrimitive,
    corrected: z
      .literal(true)
      .optional()
      .describe('The tutor replaced its own mistake here; shown as "corrected".'),
  })
  .superRefine((el, ctx) => {
    const kind = primitiveKind(el.primitive);
    if (el.corrected && (el.author !== 'tutor' || kind === 'answer' || kind === 'annotation')) {
      ctx.addIssue({
        code: 'custom',
        message: 'only a step of the tutor can be corrected',
        path: ['corrected'],
      });
    }
    if (el.parentId === el.id) {
      ctx.addIssue({
        code: 'custom',
        message: 'board element cannot be its own parent',
        path: ['parentId'],
      });
      return;
    }
    if (kind === 'frame' && el.parentId !== null) {
      ctx.addIssue({
        code: 'custom',
        message: 'top-level frame must have parentId: null',
        path: ['parentId'],
      });
    }
    if (kind === 'answer' && el.parentId === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'answer frame must reference the tutor frame it belongs to via parentId',
        path: ['parentId'],
      });
    }
  });
export type BoardElement = z.infer<typeof BoardElement>;

/**
 * Validated list of board elements enforcing cross-element parent rules (SPIKE-05):
 * - Element ids must be unique.
 * - An answer frame's `parentId` must reference an existing tutor `frame` primitive.
 * - An answer frame can never be referenced as another element's `parentId`.
 */
export const BoardElements = z.array(BoardElement).superRefine((elements, ctx) => {
  const byId = new Map<string, BoardElement>();
  for (const [i, el] of elements.entries()) {
    if (byId.has(el.id)) {
      ctx.addIssue({
        code: 'custom',
        message: `duplicate board element id "${el.id}"`,
        path: [i, 'id'],
      });
      continue;
    }
    byId.set(el.id, el);
  }
  for (const [i, el] of elements.entries()) {
    if (el.parentId === null) continue;
    const parent = byId.get(el.parentId);
    if (!parent) {
      ctx.addIssue({
        code: 'custom',
        message: `unknown parentId "${el.parentId}"`,
        path: [i, 'parentId'],
      });
      continue;
    }
    const parentKind = primitiveKind(parent.primitive);
    const kind = primitiveKind(el.primitive);
    if (parentKind === 'answer') {
      ctx.addIssue({
        code: 'custom',
        message: `answer frame "${parent.id}" cannot be a parent`,
        path: [i, 'parentId'],
      });
    } else if (kind === 'answer' && (parentKind !== 'frame' || parent.author !== 'tutor')) {
      ctx.addIssue({
        code: 'custom',
        message: `answer frame "${el.id}" parentId must reference a tutor frame`,
        path: [i, 'parentId'],
      });
    }
  }
});
export type BoardElements = z.infer<typeof BoardElements>;

// ---------------------------------------------------------------------------
// BoardApi
// ---------------------------------------------------------------------------

/**
 * Input of `BoardApi.add`. Frames are top-level; every other element names its frame.
 * An answer frame names the tutor frame it is placed next to.
 */
export const AddElementInput = z.union([
  z.strictObject({ element: FramePrimitive }),
  z.strictObject({
    frameId: BoardElementId,
    element: z.union([FrameContent, AnswerFramePrimitive]),
  }),
]);
export type AddElementInput = z.infer<typeof AddElementInput>;

/** Non-fatal warning codes emitted when an element is rendered with a fallback. */
export const BOARD_WARNING_CODES = ['latex_invalid'] as const;
export const BoardWarningCode = z.enum(BOARD_WARNING_CODES);
export type BoardWarningCode = z.infer<typeof BoardWarningCode>;

/** Maximum length of a non-fatal board element warning message. */
export const MAX_BOARD_WARNING_MESSAGE_CHARS = 500;

/**
 * Non-fatal warning returned alongside an element id by `BoardApi.add` / `BoardApi.update`
 * (and the corresponding MCP board tools) when rendering degraded, e.g. invalid LaTeX was
 * displayed as marked plain text.
 */
export const BoardElementWarning = z
  .strictObject({
    code: BoardWarningCode.describe('Machine-readable warning code, e.g. "latex_invalid".'),
    message: z
      .string()
      .trim()
      .min(1)
      .max(MAX_BOARD_WARNING_MESSAGE_CHARS)
      .describe('Short explanation of the degraded rendering (max 500 chars).'),
  })
  .describe('Non-fatal warning emitted when an element was rendered with a fallback.');
export type BoardElementWarning = z.infer<typeof BoardElementWarning>;

export const AddElementResult = z.strictObject({
  id: BoardElementId,
  warning: BoardElementWarning.optional(),
});
export type AddElementResult = z.infer<typeof AddElementResult>;

/** Replaces the primitive of an existing tutor element; the board rejects a change of kind. */
export const UpdateElementInput = z
  .strictObject({
    id: BoardElementId,
    element: z.union([FramePrimitive, FrameContent, AnswerFramePrimitive]),
    corrected: z
      .literal(true)
      .optional()
      .describe(
        'Mark the element as corrected. The mark stays after later updates; student strokes and the place of every step stay as they are.',
      ),
  })
  .refine((input) => !(input.corrected && 'answer' in input.element), {
    message: 'an answer frame cannot be marked as corrected',
    path: ['corrected'],
  });
export type UpdateElementInput = z.infer<typeof UpdateElementInput>;

export const UpdateElementResult = z.strictObject({
  id: BoardElementId,
  warning: BoardElementWarning.optional(),
});
export type UpdateElementResult = z.infer<typeof UpdateElementResult>;

export const AnnotateInput = AnnotationPrimitive;
export type AnnotateInput = z.infer<typeof AnnotateInput>;

export const AnnotateResult = z.strictObject({ id: BoardElementId });
export type AnnotateResult = z.infer<typeof AnnotateResult>;

export const SnapshotFrameInput = z.strictObject({ frameId: BoardElementId });
export type SnapshotFrameInput = z.infer<typeof SnapshotFrameInput>;

/**
 * PNG of exactly the frame rectangle without padding, plus the widget value.
 * No padding guarantees normalized `[0..1]` verdict comment regions (QUESTIONS п.18) map
 * unambiguously onto the frame rectangle. The image goes to the model only for `freehand`
 * (and explanations); structured answers are checked by code (CLAUDE.md).
 */
export const FrameSnapshot = z
  .strictObject({
    frameId: BoardElementId,
    image: z.strictObject({
      mimeType: z.literal('image/png'),
      data: z
        .base64()
        .min(1)
        .max(MAX_IMAGE_BASE64_CHARS)
        .describe(
          'Base64-encoded PNG of exactly this frame rectangle without padding (max 8 MiB of base64 text).',
        ),
    }),
    answer: AnswerValue.nullable(),
  })
  .describe(
    'Snapshot of exactly the frame rectangle without padding (makes normalized [0..1] verdict regions unambiguous).',
  );
export type FrameSnapshot = z.infer<typeof FrameSnapshot>;

/** Input/output schemas of every `BoardApi` method, for validation on IPC/MCP boundaries. */
export const boardApiSchemas = {
  add: { input: AddElementInput, output: AddElementResult },
  update: { input: UpdateElementInput, output: UpdateElementResult },
  annotate: { input: AnnotateInput, output: AnnotateResult },
  snapshotFrame: { input: SnapshotFrameInput, output: FrameSnapshot },
} as const;

/** Board facade (BOARD-01) used by mcp-server and lesson. All methods validate their input. */
export type BoardApi = {
  [M in keyof typeof boardApiSchemas]: (
    input: z.input<(typeof boardApiSchemas)[M]['input']>,
  ) => Promise<z.output<(typeof boardApiSchemas)[M]['output']>>;
};
