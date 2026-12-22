// Pure validation and lifecycle helpers for answer-frame verdicts (BOARD-07).
// No DOM, no Excalidraw imports — unit-tested in Node.
import { BoardElementId, Verdict, type AnswerFramePrimitive } from '@tutor/contracts';
import type { AnswerFrameState } from '../answer/state';
import { BoardApiError } from '../errors';
import { isTutor } from '../tutor/guard';

/** Minimal scene element shape required to compute a student-answer fingerprint. */
export interface FingerprintElement {
  readonly id: string;
  readonly type: string;
  readonly customData?: Record<string, unknown> | undefined;
}

/**
 * Visible properties shared by student elements inside a snapshot. Volatile Excalidraw metadata
 * (`version`, `versionNonce`, `updated`, `index`, `seed`, `groupIds`, `boundElements`, `locked`,
 * `link`, `customData`, `status`) is intentionally excluded so harmless updates do not change the
 * fingerprint.
 */
const STUDENT_COMMON_FIELDS = [
  'type',
  'x',
  'y',
  'angle',
  'strokeColor',
  'backgroundColor',
  'fillStyle',
  'strokeWidth',
  'strokeStyle',
  'roughness',
  'opacity',
] as const;

const STUDENT_SIZED_FIELDS = ['width', 'height'] as const;

const STUDENT_TYPE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  freedraw: [...STUDENT_SIZED_FIELDS, 'points', 'pressures', 'simulatePressure'],
  line: [...STUDENT_SIZED_FIELDS, 'points', 'startArrowhead', 'endArrowhead', 'roundness'],
  arrow: [
    ...STUDENT_SIZED_FIELDS,
    'points',
    'startArrowhead',
    'endArrowhead',
    'roundness',
    'elbowed',
  ],
  text: ['text', 'fontSize', 'fontFamily', 'textAlign', 'verticalAlign'],
  image: [...STUDENT_SIZED_FIELDS, 'fileId', 'scale', 'crop', 'roundness'],
  rectangle: [...STUDENT_SIZED_FIELDS, 'roundness'],
  ellipse: [...STUDENT_SIZED_FIELDS, 'roundness'],
  diamond: [...STUDENT_SIZED_FIELDS, 'roundness'],
};

const GEOMETRY_PRECISION = 1000;

function normalizeNumber(value: number, roundGeometry: boolean): number {
  if (!Number.isFinite(value)) return value;
  const normalized = roundGeometry
    ? Math.round(value * GEOMETRY_PRECISION) / GEOMETRY_PRECISION
    : value;
  return Object.is(normalized, -0) ? 0 : normalized;
}

function normalizeValue(value: unknown, roundGeometry = false): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return normalizeNumber(value, roundGeometry);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const list = value as readonly unknown[];
    return list.map((item) => normalizeValue(item, roundGeometry));
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const item = record[key];
    if (item !== undefined) sorted[key] = normalizeValue(item, roundGeometry);
  }
  return sorted;
}

function widgetFingerprint(check: AnswerFramePrimitive['check'], state: AnswerFrameState): unknown {
  const value = state.value;
  if (check === 'freehand') return ['freehand'];
  if (check === 'number') {
    if (value?.check === 'number') {
      return ['number', normalizeValue(value.value), value.unit ?? null, state.rawNumber];
    }
    if (value === null) return ['number', null, null, state.rawNumber];
  }
  if (check === 'direction' && (value === null || value.check === 'direction')) {
    return ['direction', value?.value ?? null];
  }
  if (check === 'choice' && (value === null || value.check === 'choice')) {
    return ['choice', value?.optionId ?? null];
  }
  return [check, normalizeValue(value), state.rawNumber];
}

function serializeStudentElement(el: FingerprintElement): [string, Record<string, unknown>] {
  const record = el as unknown as Record<string, unknown>;
  const typeFields = STUDENT_TYPE_FIELDS[el.type] ?? STUDENT_SIZED_FIELDS;
  const fields: Record<string, unknown> = {};
  for (const key of STUDENT_COMMON_FIELDS) {
    fields[key] = normalizeValue(record[key], true);
  }
  for (const key of typeFields) {
    fields[key] = normalizeValue(record[key], true);
  }
  return [el.id, fields];
}

/**
 * Deterministic fingerprint of the student's actual answer on the board (BOARD-13).
 *
 * - Structured checks (`number`, `direction`, `choice`) encode only the widget value (and raw
 *   text for `number`, matching live stale tracking). Confidence is never included.
 * - `freehand` encodes only non-tutor, non-frame elements from `frameElements` (obtained with the
 *   same membership rule as `snapshotFrame`), sorted by id so array order never affects equality.
 */
export function computeAnswerFingerprint(
  primitive: AnswerFramePrimitive,
  state: AnswerFrameState,
  frameElements?: readonly FingerprintElement[],
): string {
  const widget = widgetFingerprint(primitive.check, state);
  if (primitive.check !== 'freehand') {
    return JSON.stringify(widget);
  }
  const studentEntries: [string, Record<string, unknown>][] = [];
  if (frameElements) {
    for (const el of frameElements) {
      if (isTutor(el) || el.type === 'frame') continue;
      studentEntries.push(serializeStudentElement(el));
    }
  }
  studentEntries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return JSON.stringify(['freehand', studentEntries]);
}

/** Stored verdict for one answer frame. */
export interface VerdictEntry {
  readonly verdict: Verdict;
  /**
   * True when the student edited the answer (widget value or ink inside the frame) after this
   * verdict was shown. The overlay stays visible as a reference until replaced, cleared, or reset.
   */
  readonly stale: boolean;
}

export interface ParsedVerdictTarget {
  readonly frameId: string;
  readonly verdict: Verdict;
}

/**
 * Validate a verdict and resolve its target answer frame id at the boundary.
 * Rejects invalid schemas, missing frame ids, or conflicting `frameId` arguments with
 * `BoardApiError('invalid_input')`.
 */
export function parseVerdictInput(input: unknown, explicitFrameId?: string): ParsedVerdictTarget {
  const parsed = Verdict.safeParse(input);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new BoardApiError('invalid_input', `showVerdict: ${msg}`, parsed.error.issues);
  }
  let explicit: string | undefined;
  if (explicitFrameId !== undefined) {
    const idResult = BoardElementId.safeParse(explicitFrameId);
    if (!idResult.success) {
      throw new BoardApiError(
        'invalid_input',
        `showVerdict: invalid frameId "${explicitFrameId}"`,
        idResult.error.issues,
      );
    }
    explicit = idResult.data;
  }
  if (
    explicit !== undefined &&
    parsed.data.frameId !== undefined &&
    explicit !== parsed.data.frameId
  ) {
    throw new BoardApiError(
      'invalid_input',
      `showVerdict: frameId "${explicit}" does not match verdict.frameId "${parsed.data.frameId}"`,
      { frameId: explicit, verdictFrameId: parsed.data.frameId },
    );
  }
  const frameId = explicit ?? parsed.data.frameId;
  if (frameId === undefined) {
    throw new BoardApiError(
      'invalid_input',
      'showVerdict: frameId is required (either in verdict.frameId or as the second argument)',
    );
  }
  return { frameId, verdict: parsed.data };
}

/**
 * Drop verdicts for removed or reset answer frames. Returns whether any entry was removed.
 */
export function reconcileVerdicts(
  verdicts: Map<string, VerdictEntry>,
  answerIds: ReadonlySet<string>,
  resetIds: readonly string[],
): boolean {
  let removed = false;
  for (const id of [...verdicts.keys()]) {
    if (!answerIds.has(id)) {
      verdicts.delete(id);
      removed = true;
    }
  }
  for (const id of resetIds) {
    if (verdicts.delete(id)) removed = true;
  }
  return removed;
}
