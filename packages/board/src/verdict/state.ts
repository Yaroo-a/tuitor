// Pure validation and lifecycle helpers for answer-frame verdicts (BOARD-07).
// No DOM, no Excalidraw imports — unit-tested in Node.
import { BoardElementId, Verdict } from '@tutor/contracts';
import { BoardApiError } from '../errors';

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
