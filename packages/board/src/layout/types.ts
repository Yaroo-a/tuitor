// Pure layout engine types for the tutor board (BOARD-03).
// No DOM, no Excalidraw imports, no coordinates from the model: geometry is derived strictly
// from ordered frames, intrinsic sizes returned by the injected `measure` callback, and options.
import type { BoardElement, PrimitiveKind } from '@tutor/contracts';

/** Axis-aligned rectangle in layout/scene px. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Intrinsic width and height in px. */
export interface Size {
  readonly w: number;
  readonly h: number;
}

/** 2D offset in px. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * Pure measurement callback injected via `LayoutOptions`.
 * Receives the element and the maximum content width available inside its parent frame
 * (so text measurers can wrap to `maxContentWidth`, while fixed-aspect items can return
 * their natural size and let the layout engine scale them down proportionally).
 */
export type MeasureFn = (element: LayoutElement, maxContentWidth: number) => Size;

/** A child element laid out top-to-bottom inside a frame. */
export interface LayoutElement {
  readonly id: string;
  readonly kind: PrimitiveKind;
  /** Optional source contract element so `measure` can inspect primitive data. */
  readonly element?: BoardElement | undefined;
  /** Optional pre-measured intrinsic size used by the default measurer. */
  readonly size?: Size | undefined;
}

/** An answer frame logically linked to a tutor frame via contract `parentId`. */
export interface LayoutAnswerFrameInput {
  readonly id: string;
  readonly element?: BoardElement | undefined;
  /** Optional items rendered inside the answer frame (usually empty for freehand area). */
  readonly items?: readonly LayoutElement[] | undefined;
  /** Optional intrinsic size used when `items` is empty or omitted. */
  readonly size?: Size | undefined;
  /**
   * Least distance from this answer frame to whatever comes next below it, for the verdict card
   * (BOARD-29). Only widens the usual gap.
   */
  readonly spaceBelow?: number | undefined;
}

/** One ordered top-level tutor frame with its children and linked answer frames. */
export interface LayoutFrameInput {
  readonly id: string;
  readonly element?: BoardElement | undefined;
  readonly items: readonly LayoutElement[];
  /** Answer frames associated with this tutor frame via contract `parentId`. */
  readonly answers?: readonly LayoutAnswerFrameInput[] | undefined;
}

/** Where an answer frame was placed relative to its parent tutor frame. */
export type AnswerPlacement = 'side' | 'below';

/**
 * Options controlling layout geometry and measurement.
 * Every numeric option is optional and falls back to `DEFAULT_LAYOUT_OPTIONS`.
 */
export interface LayoutOptions {
  /** Available viewport width in px; decides whether answer frames sit beside or below. */
  readonly viewportWidth?: number | undefined;
  /** Top-left origin offset of the whole layout (e.g. `{ x: 40, y: 40 }` for Excalidraw). */
  readonly origin?: Point | undefined;
  /** Inner padding on all four sides of a frame in px. */
  readonly padding?: number | undefined;
  /** Extra space reserved at the top of a frame for its title label in px. */
  readonly titleGap?: number | undefined;
  /** Vertical gap between consecutive children inside a frame in px. */
  readonly childGap?: number | undefined;
  /** Vertical gap between consecutive top-level frame rows in px. */
  readonly frameGap?: number | undefined;
  /** Horizontal gap between a tutor frame and its side-placed answer frame in px. */
  readonly answerGapX?: number | undefined;
  /** Vertical gap between a tutor frame and a below-placed (or stacked) answer frame in px. */
  readonly answerGapY?: number | undefined;
  /** Minimum width of a tutor frame in px. */
  readonly minFrameWidth?: number | undefined;
  /** Maximum width of a tutor frame in px. */
  readonly maxFrameWidth?: number | undefined;
  /** Minimum height of a tutor frame in px. */
  readonly minFrameHeight?: number | undefined;
  /** Preferred width of an answer frame in px. */
  readonly answerWidth?: number | undefined;
  /** Minimum width an answer frame can shrink to before falling back below its tutor frame. */
  readonly minAnswerWidth?: number | undefined;
  /** Minimum height of an answer frame when stacked or placed below in px. */
  readonly minAnswerHeight?: number | undefined;
  /** Pure callback returning intrinsic size for each element (no DOM inside the engine). */
  readonly measure?: MeasureFn | undefined;
  /** Explicit element id to use for `scrollTarget`; defaults to the last (newest) tutor frame. */
  readonly scrollTargetId?: string | undefined;
}

/** Normalized layout options with all defaults resolved and bounds guaranteed valid. */
export interface ResolvedLayoutOptions {
  readonly viewportWidth: number;
  readonly origin: Point;
  readonly padding: number;
  readonly titleGap: number;
  readonly childGap: number;
  readonly frameGap: number;
  readonly answerGapX: number;
  readonly answerGapY: number;
  readonly minFrameWidth: number;
  readonly maxFrameWidth: number;
  readonly minFrameHeight: number;
  readonly answerWidth: number;
  readonly minAnswerWidth: number;
  readonly minAnswerHeight: number;
}

/** Incremental change accepted by `relayout`. */
export type LayoutChange =
  | {
      readonly kind: 'resize';
      /** Id of a child item (in a tutor or answer frame) or an answer frame. */
      readonly id: string;
      readonly size: Size;
    }
  | {
      readonly kind: 'add-frame';
      readonly frame: LayoutFrameInput;
    }
  | {
      readonly kind: 'add-item';
      readonly frameId: string;
      readonly item: LayoutElement;
    }
  | {
      readonly kind: 'add-answer';
      readonly frameId: string;
      readonly answer: LayoutAnswerFrameInput;
    }
  | {
      readonly kind: 'remove-item';
      /** Id of a child item or an answer frame to remove. */
      readonly id: string;
    }
  | {
      readonly kind: 'set-viewport';
      readonly viewportWidth: number;
    };

/** Internal vertical span of one tutor-frame row (tutor frame + its linked answer frames). */
export interface RowMetrics {
  readonly frameId: string;
  readonly y: number;
  readonly height: number;
}

/** Complete deterministic output of `layout` and `relayout`. */
export interface LayoutResult {
  /** Rect of every element: tutor frames, answer frames, and all children. */
  readonly rects: Readonly<Record<string, Rect>>;
  /** Rect of every frame (tutor frames and answer frames). */
  readonly frames: Readonly<Record<string, Rect>>;
  /** Rect of every child item (inside tutor frames and answer frames). */
  readonly items: Readonly<Record<string, Rect>>;
  /** Placement decision (`'side'` or `'below'`) for each answer frame id. */
  readonly answerPlacements: Readonly<Record<string, AnswerPlacement>>;
  /** Ordered top-level tutor frame ids. */
  readonly order: readonly string[];
  /** Bounding width from `origin.x` to the rightmost frame edge (0 when empty). */
  readonly totalWidth: number;
  /** Bounding height from `origin.y` to the bottommost frame edge (0 when empty). */
  readonly totalHeight: number;
  /** Rect of the newest (or explicitly requested) frame to scroll into view, or `null`. */
  readonly scrollTarget: Rect | null;
  /** Id corresponding to `scrollTarget`, or `null` when the layout is empty. */
  readonly scrollTargetId: string | null;
  /** Resolved numeric options used for this layout. */
  readonly options: ResolvedLayoutOptions;
  /** Immutable snapshot of inputs kept so `relayout` can run incrementally. */
  readonly input: readonly LayoutFrameInput[];
  /** Row vertical spans aligned with `order`. */
  readonly rows: readonly RowMetrics[];
  /** Base measure callback supplied to `layout`. */
  readonly baseMeasure: MeasureFn;
  /** Flat map of size overrides applied by `relayout` `resize` changes. */
  readonly sizeOverrides: ReadonlyMap<string, Size>;
}
