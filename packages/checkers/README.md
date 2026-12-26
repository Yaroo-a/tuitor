# @tutor/checkers

Pure, deterministic local answer checkers (`CHECK-01`) for `MicroTask` and `ReviewItem` contracts.

- `number`: inclusive tolerance check plus raw string parsing (`parseNumberInput`, `checkNumberInput`).
- `direction`: curve-shift direction check (including explicit `none`) with a single neutral `wrong` verdict text so the hint ladder is never spoiled.
- `choice`: single-choice check by option id.
- `freehand`: never graded locally; returns `{ kind: 'needs_model', ... }`.

## Task authoring rule: always set `tolerance`

Task authors **must always set an explicit `tolerance`** on numeric `MicroTask`s.
`DEFAULT_RELATIVE_TOLERANCE` (`1e-3`) and `DEFAULT_ABSOLUTE_TOLERANCE` (`1e-9`, used only when `expected === 0`) are **fallbacks only** for tasks that lack a `tolerance` field (such as `NumberReviewItem`).

`isWithinTolerance` uses exact equality when `tolerance === 0` and otherwise checks `diff <= tolerance * (1 + 1e-12)` so floating-point drift on decimal boundaries is absorbed without inflating tolerance at large magnitudes.

## Numeric input and unit rules

- Accepts comma or dot decimal separator (`3,5`, `0,125`), thousands spaces (regular, NBSP, NNBSP: `1 000`, `1 000,5`), unicode minus (`−`), and scientific notation.
- Rejects a single comma or dot followed by exactly three digits without a leading zero or space grouping (e.g. `1,000`, `1.000`) with reason `ambiguous_separator`.
- Rejects mixed grouping (e.g. `1,000.5`) with reason `invalid_format`.
- Trailing unit comparison is case-sensitive after whitespace collapse and trailing-dot removal (`"грн." == "грн"`), with no unit conversion.
- A unit that differs from `expectedUnit` yields `unit_mismatch`; a unit supplied when no unit is expected (e.g. `"50%"`) yields `unexpected_unit`.

## Task discrimination and hints

- `parseCheckableTask` discriminates `MicroTask` vs `ReviewItem` by trying the contract zod schemas via `safeParse`.
- `nextHintAvailable` is explicitly `false` (not omitted) for a `MicroTask` with no hints or after a `correct` verdict; it is omitted (`undefined`) for `ReviewItem`.

## Verdict language

- `CheckOptions.language` (`uk` | `en`, default `uk`) sets the language of `summary` and `comments`; pass the tutor language of the lesson. All texts live in `src/messages.ts`; a missing one is a type error.
- The language never affects grading or parsing: `1,5` and `1.5` are the same number, `1 500` is 1500, and `1,500` is `ambiguous_separator` in both languages, because Ukrainian reads it as 1.5 and English as 1500.
