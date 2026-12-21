// Default numeric parameters and option normalization for the layout engine.
// Values align with `packages/board/src/tutor/layout.ts` so integration stays seamless.
import type { LayoutOptions, ResolvedLayoutOptions } from './types';

export const DEFAULT_LAYOUT_OPTIONS: ResolvedLayoutOptions = {
  viewportWidth: 1280,
  origin: { x: 0, y: 0 },
  padding: 24,
  titleGap: 8,
  childGap: 24,
  frameGap: 72,
  answerGapX: 48,
  answerGapY: 24,
  minFrameWidth: 320,
  maxFrameWidth: 560,
  minFrameHeight: 320,
  answerWidth: 480,
  minAnswerWidth: 280,
  minAnswerHeight: 320,
};

function nonNeg(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return value < 0 ? 0 : value;
}

function finite(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

/** Resolve partial options into a valid, immutable `ResolvedLayoutOptions`. */
export function resolveLayoutOptions(options?: LayoutOptions): ResolvedLayoutOptions {
  const d = DEFAULT_LAYOUT_OPTIONS;
  const minFrameWidth = nonNeg(options?.minFrameWidth, d.minFrameWidth);
  const maxFrameWidth = Math.max(minFrameWidth, nonNeg(options?.maxFrameWidth, d.maxFrameWidth));
  const minAnswerWidth = nonNeg(options?.minAnswerWidth, d.minAnswerWidth);
  const answerWidth = Math.max(minAnswerWidth, nonNeg(options?.answerWidth, d.answerWidth));

  return {
    viewportWidth: nonNeg(options?.viewportWidth, d.viewportWidth),
    origin: {
      x: finite(options?.origin?.x, d.origin.x),
      y: finite(options?.origin?.y, d.origin.y),
    },
    padding: nonNeg(options?.padding, d.padding),
    titleGap: nonNeg(options?.titleGap, d.titleGap),
    childGap: nonNeg(options?.childGap, d.childGap),
    frameGap: nonNeg(options?.frameGap, d.frameGap),
    answerGapX: nonNeg(options?.answerGapX, d.answerGapX),
    answerGapY: nonNeg(options?.answerGapY, d.answerGapY),
    minFrameWidth,
    maxFrameWidth,
    minFrameHeight: nonNeg(options?.minFrameHeight, d.minFrameHeight),
    answerWidth,
    minAnswerWidth,
    minAnswerHeight: nonNeg(options?.minAnswerHeight, d.minAnswerHeight),
  };
}
