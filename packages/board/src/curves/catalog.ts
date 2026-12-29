// Curve catalogue as pure data (QUESTIONS.md п.9, BOARD-05).
// Macro: demand, supply, ad, as, ad-as, is-lm, phillips, ppf, labor-market.
// Micro (ECON201 Micro II): budget-constraint, indifference, cost-curves (TC/MC/AC).
// Adding a new curve type = adding/registering a `CurveDef` entry; the renderer has no per-curve logic.
import { LANGUAGES } from '@tutor/contracts';
import type {
  CatalogValidationIssue,
  CurveCatalog,
  CurveDef,
  CurveFormula,
  CurveSeriesDef,
  CurveStyle,
} from './types';

/**
 * Fixed light palette (BOARD-15): blue is reserved for the student. Excalidraw's dark theme
 * inverts canvas colors automatically; PNG snapshots stay light.
 */
export const CURVE_COLORS = {
  primary: '#8F6200',
  secondary: '#2D6B52',
  tertiary: '#7A3E6B',
  reference: '#495057',
} as const;

const PRIMARY_STYLE: CurveStyle = {
  strokeColor: CURVE_COLORS.primary,
  strokeWidth: 3,
  strokeStyle: 'solid',
};

const SECONDARY_STYLE: CurveStyle = {
  strokeColor: CURVE_COLORS.secondary,
  strokeWidth: 2.5,
  strokeStyle: 'solid',
};

const REFERENCE_DASHED_STYLE: CurveStyle = {
  strokeColor: CURVE_COLORS.reference,
  strokeWidth: 2,
  strokeStyle: 'dashed',
};

const SLUG_RE = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const VALID_SHIFT_MODES = new Set(['horizontal', 'vertical', 'parameter']);
const VALID_STROKE_STYLES = new Set(['solid', 'dashed', 'dotted']);
const DEFAULT_SAMPLE_COUNT = 48;

/**
 * Built-in curve catalogue data (all entries from QUESTIONS.md п.9).
 *
 * Naming convention:
 * - `title` has every language of the application (BOARD-30).
 * - `axes` are the same in every language: they use standard single-letter economic symbols that fit plot margins:
 *   `Q` — обсяг/кількість, `P` — ціна / рівень цін, `Y` — випуск (або товар Y),
 *   `i` — ставка відсотка, `u` — рівень безробіття, `π` — інфляція,
 *   `X` — товар X, `L` — праця, `w` — реальна зарплата, `C` — витрати.
 * - `series[].label` uses standard economic curve abbreviations (`D`, `S`, `AD`, `SRAS`, etc.).
 */
export const BUILTIN_CURVES: readonly CurveDef[] = [
  {
    id: 'demand',
    title: { uk: 'Попит', en: 'Demand' },
    axes: { x: 'Q', y: 'P' },
    shiftMode: 'horizontal',
    domain: [0, 100],
    range: [0, 100],
    defaultStyle: PRIMARY_STYLE,
    series: [
      {
        id: 'd',
        label: 'D',
        formula: { kind: 'linear', intercept: 85, slope: -0.75, shiftAxis: 'horizontal' },
      },
    ],
  },
  {
    id: 'supply',
    title: { uk: 'Пропозиція', en: 'Supply' },
    axes: { x: 'Q', y: 'P' },
    shiftMode: 'horizontal',
    domain: [0, 100],
    range: [0, 100],
    defaultStyle: { ...PRIMARY_STYLE, strokeColor: CURVE_COLORS.secondary },
    series: [
      {
        id: 's',
        label: 'S',
        formula: { kind: 'linear', intercept: 10, slope: 0.75, shiftAxis: 'horizontal' },
      },
    ],
  },
  {
    id: 'ad',
    title: { uk: 'Сукупний попит (AD)', en: 'Aggregate demand (AD)' },
    axes: { x: 'Y', y: 'P' },
    shiftMode: 'horizontal',
    domain: [0, 100],
    range: [0, 100],
    defaultStyle: PRIMARY_STYLE,
    series: [
      {
        id: 'ad',
        label: 'AD',
        formula: { kind: 'linear', intercept: 88, slope: -0.75, shiftAxis: 'horizontal' },
      },
    ],
  },
  {
    id: 'as',
    title: { uk: 'Сукупна пропозиція (AS)', en: 'Aggregate supply (AS)' },
    axes: { x: 'Y', y: 'P' },
    shiftMode: 'horizontal',
    domain: [0, 100],
    range: [0, 100],
    defaultStyle: { ...PRIMARY_STYLE, strokeColor: CURVE_COLORS.secondary },
    series: [
      {
        id: 'sras',
        label: 'SRAS',
        formula: { kind: 'linear', intercept: 12, slope: 0.75, shiftAxis: 'horizontal' },
      },
    ],
  },
  {
    id: 'ad-as',
    title: { uk: 'Модель AD–AS', en: 'AD–AS model' },
    axes: { x: 'Y', y: 'P' },
    shiftMode: 'horizontal',
    domain: [0, 100],
    range: [0, 100],
    defaultStyle: PRIMARY_STYLE,
    series: [
      {
        id: 'lras',
        label: 'LRAS',
        formula: { kind: 'vertical', at: 50, shiftAxis: 'none' },
        style: REFERENCE_DASHED_STYLE,
      },
      {
        id: 'sras',
        label: 'SRAS',
        formula: { kind: 'linear', intercept: 15, slope: 0.7, shiftAxis: 'none' },
        style: SECONDARY_STYLE,
      },
      {
        id: 'ad',
        label: 'AD',
        formula: { kind: 'linear', intercept: 85, slope: -0.7, shiftAxis: 'horizontal' },
      },
    ],
  },
  {
    id: 'is-lm',
    title: { uk: 'Модель IS–LM', en: 'IS–LM model' },
    axes: { x: 'Y', y: 'i' },
    shiftMode: 'horizontal',
    domain: [0, 100],
    range: [0, 100],
    defaultStyle: PRIMARY_STYLE,
    series: [
      {
        id: 'lm',
        label: 'LM',
        formula: { kind: 'linear', intercept: 15, slope: 0.7, shiftAxis: 'none' },
        style: SECONDARY_STYLE,
      },
      {
        id: 'is',
        label: 'IS',
        formula: { kind: 'linear', intercept: 85, slope: -0.7, shiftAxis: 'horizontal' },
      },
    ],
  },
  {
    id: 'phillips',
    title: { uk: 'Крива Філліпса', en: 'Phillips curve' },
    axes: { x: 'u', y: 'π' },
    shiftMode: 'vertical',
    domain: [1.5, 12],
    range: [0, 14],
    defaultStyle: PRIMARY_STYLE,
    series: [
      {
        id: 'pc',
        label: 'PC',
        formula: { kind: 'hyperbola', numerator: 18, offset: -1.5, shiftAxis: 'vertical' },
      },
    ],
  },
  {
    id: 'ppf',
    title: {
      uk: 'Межа виробничих можливостей (PPF)',
      en: 'Production possibilities frontier (PPF)',
    },
    axes: { x: 'X', y: 'Y' },
    shiftMode: 'parameter',
    domain: [0, 100],
    range: [0, 100],
    defaultStyle: PRIMARY_STYLE,
    series: [
      {
        id: 'ppf',
        label: 'PPF',
        formula: { kind: 'frontier', rx: 70, ry: 70, shiftScale: 1 },
      },
    ],
  },
  {
    id: 'labor-market',
    title: { uk: 'Ринок праці', en: 'Labour market' },
    axes: { x: 'L', y: 'w' },
    shiftMode: 'horizontal',
    domain: [0, 100],
    range: [0, 100],
    defaultStyle: PRIMARY_STYLE,
    series: [
      {
        id: 'ls',
        label: 'Ls',
        formula: { kind: 'linear', intercept: 15, slope: 0.7, shiftAxis: 'none' },
        style: SECONDARY_STYLE,
      },
      {
        id: 'ld',
        label: 'Ld',
        formula: { kind: 'linear', intercept: 85, slope: -0.7, shiftAxis: 'horizontal' },
      },
    ],
  },
  {
    id: 'budget-constraint',
    title: { uk: 'Бюджетне обмеження', en: 'Budget constraint' },
    axes: { x: 'X', y: 'Y' },
    shiftMode: 'parameter',
    domain: [0, 100],
    range: [0, 100],
    defaultStyle: PRIMARY_STYLE,
    series: [
      {
        id: 'bc',
        label: 'BC',
        formula: { kind: 'budget-line', income: 60, priceX: 1, priceY: 1, shiftScale: 1 },
      },
    ],
  },
  {
    id: 'indifference',
    title: { uk: 'Криві байдужості', en: 'Indifference curves' },
    axes: { x: 'X', y: 'Y' },
    shiftMode: 'parameter',
    domain: [0, 100],
    range: [0, 100],
    defaultStyle: PRIMARY_STYLE,
    series: [
      {
        id: 'u1',
        label: 'U1',
        formula: { kind: 'hyperbola', numerator: 484, shiftAxis: 'none' },
        domain: [5, 95],
        style: REFERENCE_DASHED_STYLE,
      },
      {
        id: 'u2',
        label: 'U2',
        formula: { kind: 'hyperbola', numerator: 1444, shiftAxis: 'numerator-sq', shiftScale: 1 },
        domain: [15, 95],
      },
    ],
  },
  {
    id: 'cost-curves',
    title: { uk: 'Криві витрат (TC, MC, AC)', en: 'Cost curves (TC, MC, AC)' },
    axes: { x: 'Q', y: 'C' },
    shiftMode: 'parameter',
    domain: [0, 10],
    range: [0, 120],
    defaultStyle: PRIMARY_STYLE,
    series: [
      {
        id: 'tc',
        label: 'TC',
        formula: {
          kind: 'polynomial',
          coeffs: [18, 12, -2, 0.15],
          shiftAxis: 'vertical',
          shiftScale: 1,
        },
      },
      {
        id: 'ac',
        label: 'AC',
        formula: {
          kind: 'average-polynomial',
          fixed: 18,
          coeffs: [12, -2, 0.15],
          shiftScale: 1,
        },
        domain: [0.5, 10],
        style: { strokeColor: CURVE_COLORS.tertiary, strokeWidth: 2.5, strokeStyle: 'solid' },
      },
      {
        id: 'mc',
        label: 'MC',
        formula: {
          kind: 'polynomial',
          coeffs: [12, -4, 0.45],
          shiftAxis: 'none',
        },
        style: SECONDARY_STYLE,
      },
    ],
  },
];

function isFiniteRange(pair: readonly [number, number]): boolean {
  return Number.isFinite(pair[0]) && Number.isFinite(pair[1]) && pair[0] < pair[1];
}

function validateStyle(
  style: Partial<CurveStyle>,
  path: string,
  requireAll: boolean,
  issues: CatalogValidationIssue[],
): void {
  if (requireAll || style.strokeColor !== undefined) {
    if (typeof style.strokeColor !== 'string' || style.strokeColor.trim().length === 0) {
      issues.push({
        path: `${path}.strokeColor`,
        message: 'strokeColor must be a non-empty string',
      });
    }
  }
  if (requireAll || style.strokeWidth !== undefined) {
    if (
      typeof style.strokeWidth !== 'number' ||
      !Number.isFinite(style.strokeWidth) ||
      style.strokeWidth <= 0
    ) {
      issues.push({
        path: `${path}.strokeWidth`,
        message: 'strokeWidth must be a positive finite number',
      });
    }
  }
  if (requireAll || style.strokeStyle !== undefined) {
    if (!style.strokeStyle || !VALID_STROKE_STYLES.has(style.strokeStyle)) {
      issues.push({
        path: `${path}.strokeStyle`,
        message: 'strokeStyle must be "solid", "dashed" or "dotted"',
      });
    }
  }
}

function validateFormula(
  formula: CurveFormula,
  path: string,
  issues: CatalogValidationIssue[],
): void {
  if (formula.shiftScale !== undefined && !Number.isFinite(formula.shiftScale)) {
    issues.push({ path: `${path}.shiftScale`, message: 'shiftScale must be finite' });
  }
  switch (formula.kind) {
    case 'linear':
      if (!Number.isFinite(formula.intercept) || !Number.isFinite(formula.slope)) {
        issues.push({ path, message: 'linear intercept and slope must be finite' });
      }
      break;
    case 'vertical':
      if (!Number.isFinite(formula.at)) {
        issues.push({ path: `${path}.at`, message: 'vertical at must be finite' });
      }
      break;
    case 'polynomial':
      if (formula.coeffs.length === 0 || !formula.coeffs.every(Number.isFinite)) {
        issues.push({
          path: `${path}.coeffs`,
          message: 'polynomial coeffs must be non-empty finite numbers',
        });
      }
      break;
    case 'hyperbola':
      if (!Number.isFinite(formula.numerator)) {
        issues.push({ path: `${path}.numerator`, message: 'hyperbola numerator must be finite' });
      }
      if (formula.offset !== undefined && !Number.isFinite(formula.offset)) {
        issues.push({ path: `${path}.offset`, message: 'hyperbola offset must be finite' });
      }
      if (formula.power !== undefined && (!Number.isFinite(formula.power) || formula.power <= 0)) {
        issues.push({ path: `${path}.power`, message: 'hyperbola power must be > 0 and finite' });
      }
      break;
    case 'average-polynomial':
      if (!Number.isFinite(formula.fixed)) {
        issues.push({ path: `${path}.fixed`, message: 'average-polynomial fixed must be finite' });
      }
      if (formula.coeffs.length === 0 || !formula.coeffs.every(Number.isFinite)) {
        issues.push({
          path: `${path}.coeffs`,
          message: 'average-polynomial coeffs must be non-empty finite numbers',
        });
      }
      break;
    case 'frontier':
      if (
        !Number.isFinite(formula.rx) ||
        formula.rx <= 0 ||
        !Number.isFinite(formula.ry) ||
        formula.ry <= 0
      ) {
        issues.push({ path, message: 'frontier rx and ry must be positive finite numbers' });
      }
      break;
    case 'budget-line':
      if (
        !Number.isFinite(formula.income) ||
        !Number.isFinite(formula.priceX) ||
        formula.priceX <= 0 ||
        !Number.isFinite(formula.priceY) ||
        formula.priceY <= 0
      ) {
        issues.push({ path, message: 'budget-line income must be finite and prices must be > 0' });
      }
      break;
  }
}

function validateSeries(
  series: CurveSeriesDef,
  idx: number,
  issues: CatalogValidationIssue[],
): void {
  const path = `series[${idx}]`;
  if (!SLUG_RE.test(series.id)) {
    issues.push({
      path: `${path}.id`,
      message: `series id "${series.id}" must be a lowercase slug`,
    });
  }
  if (typeof series.label !== 'string') {
    issues.push({ path: `${path}.label`, message: 'series label must be a string' });
  }
  if (series.domain !== undefined && !isFiniteRange(series.domain)) {
    issues.push({
      path: `${path}.domain`,
      message: 'series domain must be finite [min, max] with min < max',
    });
  }
  if (series.samples !== undefined && (!Number.isInteger(series.samples) || series.samples < 2)) {
    issues.push({ path: `${path}.samples`, message: 'series samples must be an integer >= 2' });
  }
  if (series.style !== undefined) {
    validateStyle(series.style, `${path}.style`, false, issues);
  }
  validateFormula(series.formula, `${path}.formula`, issues);
}

/** Validate a curve catalogue entry. Returns an empty array when well-formed. */
export function validateCurveDef(def: CurveDef): CatalogValidationIssue[] {
  const issues: CatalogValidationIssue[] = [];
  if (!SLUG_RE.test(def.id) || def.id.length > 64) {
    issues.push({
      path: 'id',
      message: `curve id "${def.id}" must be a lowercase slug (<= 64 chars)`,
    });
  }
  for (const language of LANGUAGES) {
    const title: unknown = def.title[language];
    if (typeof title !== 'string' || title.trim().length === 0) {
      issues.push({ path: `title.${language}`, message: 'title must be a non-empty string' });
    }
  }
  if (typeof def.axes.x !== 'string' || def.axes.x.trim().length === 0) {
    issues.push({ path: 'axes.x', message: 'axes.x must be a non-empty string' });
  }
  if (typeof def.axes.y !== 'string' || def.axes.y.trim().length === 0) {
    issues.push({ path: 'axes.y', message: 'axes.y must be a non-empty string' });
  }
  if (!VALID_SHIFT_MODES.has(def.shiftMode)) {
    issues.push({
      path: 'shiftMode',
      message: 'shiftMode must be "horizontal", "vertical" or "parameter"',
    });
  }
  if (!isFiniteRange(def.domain)) {
    issues.push({ path: 'domain', message: 'domain must be finite [min, max] with min < max' });
  }
  if (!isFiniteRange(def.range)) {
    issues.push({ path: 'range', message: 'range must be finite [min, max] with min < max' });
  }
  validateStyle(def.defaultStyle, 'defaultStyle', true, issues);
  if (def.series.length === 0) {
    issues.push({ path: 'series', message: 'series must contain at least one entry' });
  }
  const seenSeriesIds = new Set<string>();
  for (let i = 0; i < def.series.length; i++) {
    const s = def.series[i]!;
    if (seenSeriesIds.has(s.id)) {
      issues.push({ path: `series[${i}].id`, message: `duplicate series id "${s.id}"` });
    }
    seenSeriesIds.add(s.id);
    validateSeries(s, i, issues);
  }
  return issues;
}

/** Mutable registry implementing `CurveCatalog`; tests can create isolated instances. */
export class CurveRegistry implements CurveCatalog {
  private readonly entries = new Map<string, CurveDef>();

  constructor(initial: readonly CurveDef[] = []) {
    for (const def of initial) {
      this.register(def);
    }
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  get(id: string): CurveDef | undefined {
    return this.entries.get(id);
  }

  list(): readonly CurveDef[] {
    return [...this.entries.values()];
  }

  ids(): readonly string[] {
    return [...this.entries.keys()];
  }

  /** Register (or replace) a validated curve definition. Throws if invalid. */
  register(def: CurveDef): void {
    const issues = validateCurveDef(def);
    if (issues.length > 0) {
      const msg = issues.map((i) => `${i.path}: ${i.message}`).join('; ');
      throw new Error(`Invalid curve definition "${def.id}": ${msg}`);
    }
    this.entries.set(def.id, def);
  }

  unregister(id: string): boolean {
    return this.entries.delete(id);
  }
}

export function createCurveRegistry(initial: readonly CurveDef[] = BUILTIN_CURVES): CurveRegistry {
  return new CurveRegistry(initial);
}

/** Shared default registry seeded with `BUILTIN_CURVES`. */
export const defaultCurveCatalog: CurveRegistry = createCurveRegistry(BUILTIN_CURVES);

export { DEFAULT_SAMPLE_COUNT };
