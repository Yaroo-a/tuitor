import { describe, expect, it } from 'vitest';
import {
  BUILTIN_CURVES,
  CURVE_COLORS,
  createCurveRegistry,
  defaultCurveCatalog,
  validateCurveDef,
} from './catalog';
import { formulaShifts, plotArea, sampleSeriesDataPoints, seriesPointsInPlot } from './sample';
import type { CurveDef } from './types';

const REQUIRED_IDS = [
  'demand',
  'supply',
  'ad-as',
  'is-lm',
  'phillips',
  'ppf',
  'labor-market',
  'budget-constraint',
  'indifference',
  'cost-curves',
] as const;

describe('curve catalog', () => {
  it('contains all curves required by QUESTIONS.md item 9 with unique ids', () => {
    const ids = BUILTIN_CURVES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of REQUIRED_IDS) {
      expect(defaultCurveCatalog.has(id), `missing required curve "${id}"`).toBe(true);
    }
  });

  it('has only well-formed entries that sample finite points across default and shifted values', () => {
    const plot = plotArea({ x: 0, y: 0, w: 480, h: 280 });
    for (const def of BUILTIN_CURVES) {
      expect(validateCurveDef(def), `invalid entry "${def.id}"`).toEqual([]);
      expect(def.title.uk).toMatch(/[а-яіїєґ]/i);
      // Nothing on an English plot is Ukrainian, axes and labels included (BOARD-30).
      const english = [def.title.en, def.axes.x, def.axes.y, ...def.series.map((s) => s.label)];
      expect(english.join(' ')).not.toMatch(/\p{Script=Cyrillic}/u);
      expect(def.title.en.trim().length).toBeGreaterThan(0);
      expect(def.axes.x.trim().length).toBeGreaterThan(0);
      expect(def.axes.y.trim().length).toBeGreaterThan(0);
      expect(def.domain[0]).toBeLessThan(def.domain[1]);
      expect(def.range[0]).toBeLessThan(def.range[1]);

      // Every entry must have at least one series that responds to `shift`.
      expect(
        def.series.some((s) => formulaShifts(s.formula)),
        `curve "${def.id}" has no shiftable series`,
      ).toBe(true);

      for (const series of def.series) {
        const pts0 = sampleSeriesDataPoints(def, series, 0);
        expect(
          pts0.length,
          `${def.id}/${series.id} should sample points at shift=0`,
        ).toBeGreaterThan(2);
        for (const [x, y] of pts0) {
          expect(Number.isFinite(x), `${def.id}/${series.id} x must be finite`).toBe(true);
          expect(Number.isFinite(y), `${def.id}/${series.id} y must be finite`).toBe(true);
        }

        const plotPts0 = seriesPointsInPlot(def, series, 0, plot);
        expect(
          plotPts0.length,
          `${def.id}/${series.id} should have visible points in plot at shift=0`,
        ).toBeGreaterThanOrEqual(2);

        // Shifting by a small amount stays finite too.
        const delta = def.id === 'phillips' ? 2 : 15;
        const ptsShifted = sampleSeriesDataPoints(def, series, delta);
        expect(ptsShifted.length).toBeGreaterThan(2);
        for (const [x, y] of ptsShifted) {
          expect(Number.isFinite(x)).toBe(true);
          expect(Number.isFinite(y)).toBe(true);
        }
      }
    }
  });

  it('demand shifts rightward when shift increases from 0 to 20', () => {
    const demand = defaultCurveCatalog.get('demand')!;
    const s = demand.series[0]!;
    const at0 = sampleSeriesDataPoints(demand, s, 0, 10);
    const at20 = sampleSeriesDataPoints(demand, s, 20, 10);
    // At the same Q, higher demand means higher P (P = 85 - 0.75 * (Q - shift)).
    expect(at20[0]![1]).toBeCloseTo(at0[0]![1] + 15, 5);
    expect(at20[5]![1]).toBeCloseTo(at0[5]![1] + 15, 5);
  });

  it('rejects malformed curve definitions in register()', () => {
    const reg = createCurveRegistry([]);
    const bad: CurveDef = {
      id: 'Bad Id With Spaces',
      title: { uk: '', en: '' },
      axes: { x: '', y: 'P' },
      shiftMode: 'horizontal',
      domain: [10, 0],
      range: [0, 100],
      defaultStyle: { strokeColor: '', strokeWidth: 0, strokeStyle: 'solid' },
      series: [],
    };
    expect(validateCurveDef(bad).length).toBeGreaterThanOrEqual(6);
    expect(() => reg.register(bad)).toThrow(/Invalid curve definition/);
  });

  it('allows registering and unregistering a custom curve without modifying built-ins', () => {
    const reg = createCurveRegistry();
    const custom: CurveDef = {
      id: 'test-parabola',
      title: { uk: 'Тестова парабола', en: 'Test parabola' },
      axes: { x: 'x', y: 'y' },
      shiftMode: 'vertical',
      domain: [0, 10],
      range: [0, 100],
      defaultStyle: { strokeColor: '#5f3dc4', strokeWidth: 2, strokeStyle: 'solid' },
      series: [
        {
          id: 'p',
          label: 'f(x)',
          formula: { kind: 'polynomial', coeffs: [10, 0, 0.5], shiftAxis: 'vertical' },
        },
      ],
    };
    reg.register(custom);
    expect(reg.has('test-parabola')).toBe(true);
    expect(defaultCurveCatalog.has('test-parabola')).toBe(false);
    expect(reg.unregister('test-parabola')).toBe(true);
    expect(reg.has('test-parabola')).toBe(false);
  });

  it('uses BOARD-15 curve colours with >= 4.5:1 contrast on white and no blue in tutor colours', () => {
    const hexToRgb = (hex: string): [number, number, number] => {
      const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
      if (!m) throw new Error(`Invalid hex colour: ${hex}`);
      return [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)];
    };
    const relLuminance = (hex: string): number => {
      const [r, g, b] = hexToRgb(hex).map((v) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrastVsWhite = (hex: string): number => (1 + 0.05) / (relLuminance(hex) + 0.05);
    const hsl = (hex: string): { h: number; s: number } => {
      const [r, g, b] = hexToRgb(hex).map((v) => v / 255) as [number, number, number];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const d = max - min;
      if (d === 0) return { h: 0, s: 0 };
      const l = (max + min) / 2;
      const s = d / (1 - Math.abs(2 * l - 1));
      let h: number;
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
      return { h, s };
    };

    expect(CURVE_COLORS).toEqual({
      primary: '#8F6200',
      secondary: '#2D6B52',
      tertiary: '#7A3E6B',
      reference: '#495057',
    });

    for (const [name, hex] of Object.entries(CURVE_COLORS)) {
      expect(contrastVsWhite(hex), `${name} (${hex}) contrast vs white`).toBeGreaterThanOrEqual(
        4.5,
      );
      const { h, s } = hsl(hex);
      const isBlue = s > 0.2 && h >= 190 && h <= 260;
      expect(
        isBlue,
        `${name} (${hex}, h=${Math.round(h)}, s=${s.toFixed(2)}) must not be blue`,
      ).toBe(false);
    }
  });
});
