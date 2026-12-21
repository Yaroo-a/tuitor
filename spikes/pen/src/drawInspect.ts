// Reads what tldraw actually stored for the most recent draw shape: whether it decided the
// stroke came from a pen (`isPen` → realPressureSettings in getPath.ts) and the pressure
// (`z`) of the decoded points. This is the "does pressure reach the draw-shape" check.
import { getPointsFromDrawSegments, type Editor, type TLDrawShape } from 'tldraw';
import { range, type Range } from './metrics';

export interface DrawInfo {
  id: string;
  isPen: boolean;
  isComplete: boolean;
  segments: number;
  points: number;
  /** Range of stored z (tldraw stores pressure × 1.25; 0.5 for non-pressure input). */
  z: Range | null;
  /** First few z values, for eyeballing. */
  zSample: number[];
}

export function inspectLastDraw(editor: Editor): DrawInfo | null {
  const draws = editor
    .getCurrentPageShapes()
    .filter((s): s is TLDrawShape => s.type === 'draw')
    .sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0));
  const shape = draws.at(-1);
  if (!shape) return null;
  const points = getPointsFromDrawSegments(shape.props.segments);
  const zs = points.map((p) => p.z ?? 0.5);
  return {
    id: shape.id,
    isPen: shape.props.isPen,
    isComplete: shape.props.isComplete,
    segments: shape.props.segments.length,
    points: points.length,
    z: range(zs),
    zSample: zs.slice(0, 12).map((z) => Math.round(z * 1000) / 1000),
  };
}
