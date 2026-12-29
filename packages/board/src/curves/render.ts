// Pure curve skeleton builder for Excalidraw (BOARD-05).
// Reads strictly from the injected `CurveCatalog` — zero per-curve logic or hardcoded curve ids.
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform';
import type { Language } from '@tutor/contracts';
import type { Rect, Size } from '../layout';
import {
  axesArrowheads,
  axesPolylinePoints,
  curveElementIds,
  linearElementGeometry,
  plotArea,
  resolveSeriesStyle,
  seriesLabelOffset,
  seriesPointsInPlot,
} from './sample';
import type { CurveDef } from './types';

/** Default intrinsic size returned to the layout engine for a curve element. */
export const DEFAULT_CURVE_SIZE: Size = { w: 480, h: 280 };

export const CURVE_TITLE_FONT_SIZE = 15;
export const CURVE_AXIS_FONT_SIZE = 15;
export const CURVE_LABEL_FONT_SIZE = 13;

export type CurveTutorPart = 'axes' | 'curve' | 'label';

export interface BuildCurveSkeletonsOptions {
  /** Contract element id (e.g. `t2`). */
  readonly id: string;
  /** Validated curve catalogue entry. */
  readonly def: CurveDef;
  /** Language of the title. */
  readonly language: Language;
  /** Layout rectangle assigned by the layout engine (scene px). */
  readonly rect: Rect;
  /** Current shift parameter value. */
  readonly shift: number;
  /** Fixed light stroke color for axes and title text. */
  readonly ink: string;
}

/**
 * Emit locked tutor Excalidraw skeletons for axes, axis labels, title, every series curve line,
 * and series labels inside `rect`. Returns the list of child element ids for the parent frame.
 */
export function buildCurveSkeletons(
  out: ExcalidrawElementSkeleton[],
  opts: BuildCurveSkeletonsOptions,
): string[] {
  const { id, def, language, rect, shift, ink } = opts;
  const childIds: string[] = [];
  const plot = plotArea({ x: 0, y: 0, w: rect.w, h: rect.h });
  const custom = (part: CurveTutorPart) => ({ author: 'tutor' as const, boardId: id, part });
  const base = { locked: true, roughness: 0, opacity: 100 } as const;

  const pushLine = (
    elId: string,
    pts: readonly (readonly [number, number])[],
    strokeColor: string,
    strokeWidth: number,
    strokeStyle: 'solid' | 'dashed' | 'dotted',
    part: CurveTutorPart,
  ) => {
    if (pts.length < 2) return;
    const geom = linearElementGeometry(pts, rect.x, rect.y);
    out.push({
      ...base,
      type: 'line',
      id: elId,
      x: geom.x,
      y: geom.y,
      // Without them Excalidraw assumes 100x0, unlike the same line after its shift animation
      // (for a vertical line it still assumes 100: it takes a zero width for a missing one).
      width: geom.width,
      height: geom.height,
      points: geom.points as never,
      strokeColor,
      strokeWidth,
      strokeStyle,
      customData: custom(part),
    });
    childIds.push(elId);
  };

  // Title at top of the curve box
  const titleId = curveElementIds.title(id);
  out.push({
    ...base,
    type: 'text',
    id: titleId,
    x: rect.x + plot.x,
    y: rect.y + 2,
    text: def.title[language],
    fontSize: CURVE_TITLE_FONT_SIZE,
    strokeColor: ink,
    customData: custom('label'),
  });
  childIds.push(titleId);

  // Axes L-shape + arrowheads
  const axesPts = axesPolylinePoints(plot);
  pushLine(curveElementIds.axes(id), axesPts, ink, 1.5, 'solid', 'axes');
  const heads = axesArrowheads(plot);
  pushLine(curveElementIds.yHead(id), heads.yHead, ink, 1.5, 'solid', 'axes');
  pushLine(curveElementIds.xHead(id), heads.xHead, ink, 1.5, 'solid', 'axes');

  // Axis labels
  const yLabelId = curveElementIds.yLabel(id);
  out.push({
    ...base,
    type: 'text',
    id: yLabelId,
    x: rect.x + 6,
    y: rect.y + plot.y - 4,
    text: def.axes.y,
    fontSize: CURVE_AXIS_FONT_SIZE,
    strokeColor: ink,
    customData: custom('label'),
  });
  childIds.push(yLabelId);

  const xLabelId = curveElementIds.xLabel(id);
  out.push({
    ...base,
    type: 'text',
    id: xLabelId,
    x: rect.x + plot.x + plot.w + 8,
    y: rect.y + plot.y + plot.h - 10,
    text: def.axes.x,
    fontSize: CURVE_AXIS_FONT_SIZE,
    strokeColor: ink,
    customData: custom('label'),
  });
  childIds.push(xLabelId);

  // Curve series lines and labels
  for (let i = 0; i < def.series.length; i++) {
    const series = def.series[i]!;
    const style = resolveSeriesStyle(def, series);
    const pts = seriesPointsInPlot(def, series, shift, plot);
    const lineId = curveElementIds.seriesLine(id, series.id);
    if (pts.length >= 2) {
      pushLine(lineId, pts, style.strokeColor, style.strokeWidth, style.strokeStyle, 'curve');
    }
    if (series.label.trim().length > 0) {
      const labelPos = seriesLabelOffset(pts, plot, i);
      const labelId = curveElementIds.seriesLabel(id, series.id);
      out.push({
        ...base,
        type: 'text',
        id: labelId,
        x: rect.x + labelPos.x,
        y: rect.y + labelPos.y,
        text: series.label,
        fontSize: CURVE_LABEL_FONT_SIZE,
        strokeColor: style.strokeColor,
        customData: custom('label'),
      });
      childIds.push(labelId);
    }
  }

  return childIds;
}
