import { describe, expect, it } from 'vitest';
import { BoardElementId } from '@tutor/contracts';
import { BoardApiError } from '../errors';
import { contains, overlaps } from '../layout';
import { TutorDocument } from '../tutor/document';
import { buildTutorScene } from '../tutor/scene';
import { createCurveRegistry, defaultCurveCatalog } from './catalog';
import { curveElementIds, linearElementGeometry, plotArea, seriesPointsInPlot } from './sample';
import type { CurveDef } from './types';

describe('curve rendering via buildTutorScene', () => {
  it('renders axes, labels, title, and curve line inside a locked tutor frame', () => {
    const doc = new TutorDocument();
    const frameId = doc.add({ element: { frame: 'Крок 2: зсув попиту' } }).id;
    const curveId = doc.add({
      frameId,
      element: { curve: 'demand', shift: { from: 0, to: 20 } },
    }).id;

    const scene = buildTutorScene(doc.list());
    const byId = new Map(scene.skeletons.map((s) => [s.id, s]));
    const frame = byId.get(frameId)!;
    expect(frame.type).toBe('frame');

    const axes = byId.get(curveElementIds.axes(curveId));
    const yHead = byId.get(curveElementIds.yHead(curveId));
    const xHead = byId.get(curveElementIds.xHead(curveId));
    const title = byId.get(curveElementIds.title(curveId));
    const yLab = byId.get(curveElementIds.yLabel(curveId));
    const xLab = byId.get(curveElementIds.xLabel(curveId));
    const line = byId.get(curveElementIds.seriesLine(curveId, 'd'));
    const seriesLab = byId.get(curveElementIds.seriesLabel(curveId, 'd'));

    expect(axes).toMatchObject({ type: 'line', locked: true, customData: { part: 'axes' } });
    expect(yHead).toMatchObject({ type: 'line', locked: true, customData: { part: 'axes' } });
    expect(xHead).toMatchObject({ type: 'line', locked: true, customData: { part: 'axes' } });
    expect(title).toMatchObject({
      type: 'text',
      text: 'Попит',
      customData: { part: 'label' },
    });
    expect(yLab).toMatchObject({ type: 'text', text: 'P' });
    expect(xLab).toMatchObject({ type: 'text', text: 'Q' });
    expect(line).toMatchObject({ type: 'line', locked: true, customData: { part: 'curve' } });
    expect(seriesLab).toMatchObject({ type: 'text', text: 'D' });
    // The same size as after a shift animation, so a rebuilt layer equals the animated one.
    const { points, width, height } = line as unknown as {
      points: [number, number][];
      width: number;
      height: number;
    };
    expect([width, height]).toEqual(points.at(-1));

    const frameChildren = (frame as unknown as { children: string[] }).children;
    for (const sk of scene.skeletons) {
      expect(BoardElementId.safeParse(sk.id).success).toBe(true);
      expect(sk.locked).toBe(true);
      if (sk.id !== frameId) {
        expect(frameChildren).toContain(sk.id);
        expect(sk.customData).toMatchObject({ author: 'tutor', boardId: curveId });
      }
    }

    // Layout engine places the curve box strictly inside its frame.
    expect(contains(scene.frames[frameId]!, scene.items[curveId]!)).toBe(true);
  });

  it('places curve without overlapping sibling items and respects shift override', () => {
    const doc = new TutorDocument();
    const f = doc.add({ element: { frame: 'F' } }).id;
    const note = doc.add({ frameId: f, element: { text: 'Опис графіка' } }).id;
    const curveId = doc.add({
      frameId: f,
      element: { curve: 'demand', shift: { from: 0, to: 20 } },
    }).id;

    const at0 = buildTutorScene(doc.list(), { shifts: new Map([[curveId, 0]]) });
    const at20 = buildTutorScene(doc.list(), { shifts: new Map([[curveId, 20]]) });

    expect(overlaps(at0.items[note]!, at0.items[curveId]!)).toBe(false);
    expect(contains(at0.frames[f]!, at0.items[curveId]!)).toBe(true);

    const lineId = curveElementIds.seriesLine(curveId, 'd');
    const line0 = at0.skeletons.find((s) => s.id === lineId) as unknown as { y: number };
    const line20 = at20.skeletons.find((s) => s.id === lineId) as unknown as { y: number };
    // Rightward shift of demand raises P at Q = 0, so screen y moves upward (smaller value).
    expect(line20.y).toBeLessThan(line0.y);
  });

  it('renders every built-in catalogue entry without errors', () => {
    for (const def of defaultCurveCatalog.list()) {
      const doc = new TutorDocument();
      const f = doc.add({ element: { frame: def.title.uk } }).id;
      const c = doc.add({ frameId: f, element: { curve: def.id } }).id;
      const scene = buildTutorScene(doc.list());
      for (const series of def.series) {
        const lineId = curveElementIds.seriesLine(c, series.id);
        expect(
          scene.skeletons.some((s) => s.id === lineId && s.type === 'line'),
          `missing line "${lineId}" for curve "${def.id}"`,
        ).toBe(true);
      }
    }
  });

  it('throws typed BoardApiError("unknown_curve") for an unknown curve id', () => {
    const doc = new TutorDocument();
    const f = doc.add({ element: { frame: 'F' } }).id;
    doc.add({ frameId: f, element: { curve: 'does-not-exist' } });

    let caught: unknown = null;
    try {
      buildTutorScene(doc.list());
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(BoardApiError);
    expect((caught as BoardApiError).code).toBe('unknown_curve');
  });

  it('renders a newly registered test-only curve with zero renderer changes', () => {
    const catalog = createCurveRegistry();
    const testCurve: CurveDef = {
      id: 'test-only-cubic',
      title: { uk: 'Тестова кубічна', en: 'Test cubic' },
      axes: { x: 't', y: 'z' },
      shiftMode: 'vertical',
      domain: [0, 10],
      range: [0, 100],
      defaultStyle: { strokeColor: '#7048e8', strokeWidth: 2, strokeStyle: 'dashed' },
      series: [
        {
          id: 'cubic',
          label: 'C(t)',
          formula: { kind: 'polynomial', coeffs: [10, 2, -0.3, 0.08], shiftAxis: 'vertical' },
        },
      ],
    };
    catalog.register(testCurve);

    const doc = new TutorDocument();
    const f = doc.add({ element: { frame: 'Custom' } }).id;
    const c = doc.add({
      frameId: f,
      element: { curve: 'test-only-cubic', shift: { from: 0, to: 15 } },
    }).id;

    const scene = buildTutorScene(doc.list(), { catalog });
    const title = scene.skeletons.find((s) => s.id === curveElementIds.title(c));
    const line = scene.skeletons.find((s) => s.id === curveElementIds.seriesLine(c, 'cubic'));
    const label = scene.skeletons.find((s) => s.id === curveElementIds.seriesLabel(c, 'cubic'));
    expect(title).toMatchObject({ type: 'text', text: 'Тестова кубічна' });
    expect(line).toMatchObject({
      type: 'line',
      strokeColor: '#7048e8',
      strokeStyle: 'dashed',
      locked: true,
    });
    expect(label).toMatchObject({ type: 'text', text: 'C(t)' });
  });

  it('clips line segments at domain and range boundaries instead of dropping points', () => {
    const plot = plotArea({ x: 0, y: 0, w: 480, h: 280 });

    // Demand shifted to 40: P = 115 - 0.75 * Q crosses P = 100 at Q = 20.
    const demand = defaultCurveCatalog.get('demand')!;
    const dPts = seriesPointsInPlot(demand, demand.series[0]!, 40, plot);
    expect(dPts.length).toBeGreaterThanOrEqual(2);
    expect(dPts[0]![0]).toBeCloseTo(114.4, 1);
    expect(dPts[0]![1]).toBeCloseTo(plot.y, 1);
    expect(dPts.at(-1)![0]).toBeCloseTo(plot.x + plot.w, 1);
    expect(dPts.at(-1)![1]).toBeCloseTo(161.6, 1);

    // Budget line shifted to 60: m = 120 crosses top at (20, 100) and right at (100, 20).
    const budget = defaultCurveCatalog.get('budget-constraint')!;
    const bPts = seriesPointsInPlot(budget, budget.series[0]!, 60, plot);
    expect(bPts.length).toBeGreaterThanOrEqual(2);
    expect(bPts[0]![0]).toBeCloseTo(114.4, 1);
    expect(bPts[0]![1]).toBeCloseTo(plot.y, 1);
    expect(bPts.at(-1)![0]).toBeCloseTo(plot.x + plot.w, 1);
    expect(bPts.at(-1)![1]).toBeCloseTo(206.8, 1);

    // Phillips curve shifted up: exits top boundary at y = 14 -> exact plot.y.
    const phillips = defaultCurveCatalog.get('phillips')!;
    const pPts = seriesPointsInPlot(phillips, phillips.series[0]!, 6, plot);
    expect(pPts.length).toBeGreaterThanOrEqual(2);
    expect(pPts[0]![1]).toBeCloseTo(plot.y, 1);

    for (const pts of [dPts, bPts, pPts]) {
      for (const [x, y] of pts) {
        expect(x).toBeGreaterThanOrEqual(plot.x - 0.1);
        expect(x).toBeLessThanOrEqual(plot.x + plot.w + 0.1);
        expect(y).toBeGreaterThanOrEqual(plot.y - 0.1);
        expect(y).toBeLessThanOrEqual(plot.y + plot.h + 0.1);
      }
    }
  });

  it('normalizes linear element geometry with points[0] = [0, 0] and bbox extents', () => {
    const down = linearElementGeometry(
      [
        [10, 20],
        [50, 80],
        [110, 60],
      ],
      100,
      200,
    );
    expect(down).toEqual({
      x: 110,
      y: 220,
      width: 100,
      height: 60,
      points: [
        [0, 0],
        [40, 60],
        [100, 40],
      ],
    });

    const up = linearElementGeometry(
      [
        [10, 80],
        [50, 40],
        [90, 20],
      ],
      100,
      200,
    );
    expect(up).toEqual({
      x: 110,
      y: 280,
      width: 80,
      height: 60,
      points: [
        [0, 0],
        [40, -40],
        [80, -60],
      ],
    });
  });
});
