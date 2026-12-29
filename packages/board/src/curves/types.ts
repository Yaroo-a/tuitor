// Pure data types for the curve catalogue (QUESTIONS.md п.9, BOARD-05).
// Curves are described strictly as data — no renderer changes are needed to add a curve type.
import type { Language } from '@tutor/contracts';

/** How the primitive's `shift` parameter moves the curve. */
export type ShiftMode = 'horizontal' | 'vertical' | 'parameter';

export type CurveStrokeStyle = 'solid' | 'dashed' | 'dotted';

export interface CurveStyle {
  readonly strokeColor: string;
  readonly strokeWidth: number;
  readonly strokeStyle: CurveStrokeStyle;
}

/**
 * Pure data description of a single curve series as a function of x (or parameter t ∈ [0, 1])
 * and the scalar `shift` parameter.
 */
export type CurveFormula =
  /** Linear function: y = intercept + slope * (x - shiftX) + shiftY. */
  | {
      readonly kind: 'linear';
      readonly intercept: number;
      readonly slope: number;
      /** How `shift` moves this line (default: `'none'`). */
      readonly shiftAxis?: 'horizontal' | 'vertical' | 'intercept' | 'none';
      /** Multiplier applied to `shift` (default: `1`). */
      readonly shiftScale?: number;
    }
  /** Vertical line at x = at (+ shift * shiftScale when shiftAxis is `'horizontal'`). */
  | {
      readonly kind: 'vertical';
      readonly at: number;
      readonly shiftAxis?: 'horizontal' | 'none';
      readonly shiftScale?: number;
    }
  /**
   * Polynomial: y = c0 + c1*u + c2*u^2 + ..., where u = x - shiftX and y adds shiftY.
   * `coeffs[i]` is the coefficient of u^i.
   */
  | {
      readonly kind: 'polynomial';
      readonly coeffs: readonly number[];
      readonly shiftAxis?: 'horizontal' | 'vertical' | 'none';
      readonly shiftScale?: number;
    }
  /**
   * Hyperbola: y = offset + shiftY + k / x^power (default power = 1).
   * When shiftAxis is `'numerator-sq'`, k = max(0, sqrt(numerator) + shift * shiftScale)^2.
   */
  | {
      readonly kind: 'hyperbola';
      readonly numerator: number;
      readonly offset?: number;
      readonly power?: number;
      readonly shiftAxis?: 'vertical' | 'numerator-sq' | 'none';
      readonly shiftScale?: number;
    }
  /**
   * Average of a polynomial with a fixed term:
   * y = (fixed + shift * shiftScale) / x + c0 + c1*x + c2*x^2 + ...
   * Used for average cost (AC) curves shifting with fixed cost.
   */
  | {
      readonly kind: 'average-polynomial';
      readonly fixed: number;
      readonly coeffs: readonly number[];
      readonly shiftScale?: number;
    }
  /**
   * Quarter-ellipse frontier (e.g. PPF):
   * x(t) = max(0, rx + s) * cos(t * π/2), y(t) = max(0, ry + s) * sin(t * π/2), t ∈ [0, 1].
   */
  | {
      readonly kind: 'frontier';
      readonly rx: number;
      readonly ry: number;
      readonly shiftScale?: number;
    }
  /**
   * Budget line connecting (0, m / priceY) and (m / priceX, 0),
   * where m = max(0, income + shift * shiftScale).
   */
  | {
      readonly kind: 'budget-line';
      readonly income: number;
      readonly priceX: number;
      readonly priceY: number;
      readonly shiftScale?: number;
    };

/** One plotted line within a curve catalogue entry. */
export interface CurveSeriesDef {
  /** Slug id unique inside the parent curve entry (e.g. `'d'`, `'sras'`, `'tc'`). */
  readonly id: string;
  /** Short label drawn next to the curve line (e.g. `'D'`, `'AD'`, `'MC'`). */
  readonly label: string;
  /** Data formula evaluated over `domain` (or `[0, 1]` for parametric formulas). */
  readonly formula: CurveFormula;
  /** Optional series-specific x domain (overrides the entry's `domain`). */
  readonly domain?: readonly [number, number];
  /** Optional style overrides for this series (merged over the entry's `defaultStyle`). */
  readonly style?: Partial<CurveStyle>;
  /** Optional sample count (default: `48`). */
  readonly samples?: number;
}

/** One entry in the curve catalogue (pure data). */
export interface CurveDef {
  /** Catalogue slug id matching `@tutor/contracts` `CatalogId` (e.g. `'demand'`, `'is-lm'`). */
  readonly id: string;
  /** Human-readable title shown on the plot, in every language of the application. */
  readonly title: Readonly<Record<Language, string>>;
  /**
   * Axis labels rendered verbatim from the catalogue (no hardcoded strings in the renderer).
   * Built-in entries use concise standard economic symbols (`P`, `Q`, `Y`, `i`, `u`, `π`, `X`,
   * `L`, `w`, `C`) to fit the plot margins; custom entries may provide short labels.
   */
  readonly axes: {
    readonly x: string;
    readonly y: string;
  };
  /** How `shift` moves the primary curve(s) in this entry. */
  readonly shiftMode: ShiftMode;
  /** Default x range `[min, max]` with `min < max`. */
  readonly domain: readonly [number, number];
  /** Default y range `[min, max]` with `min < max`. */
  readonly range: readonly [number, number];
  /** Default stroke style inherited by every series unless overridden. */
  readonly defaultStyle: CurveStyle;
  /** One or more plotted series. */
  readonly series: readonly CurveSeriesDef[];
}

export interface CatalogValidationIssue {
  readonly path: string;
  readonly message: string;
}

/** Read-only view of the curve catalogue used by the renderer and facade. */
export interface CurveCatalog {
  has(id: string): boolean;
  get(id: string): CurveDef | undefined;
  list(): readonly CurveDef[];
  ids(): readonly string[];
}
