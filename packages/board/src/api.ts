// BoardApi facade (contract `BoardApi` from @tutor/contracts). Every method validates its input
// with the contract schema at the boundary, applies the change to the tutor document, re-derives
// the scene, and validates its output. Errors are `BoardApiError` with a typed `code`.
// The model never passes coordinates: the contract has no geometry fields (strict objects).
// Invalid LaTeX: `buildTutorScene` renders the failed formula as a marked plain text element
// ("⚠ " + source) and records a `SceneWarning` on `TutorSceneSpec.warnings`. `add`/`update` map
// only the warning for the element touched by that call to `BoardElementWarning` (`latex_invalid`)
// with a fixed safe message (no raw LaTeX or parser error text).
import {
  boardApiSchemas,
  type AnswerValue,
  type BoardApi,
  type BoardElement,
  type BoardElementWarning,
  type BoardPrimitive,
} from '@tutor/contracts';
import type { z } from 'zod';
import type { CurveCatalog } from './curves';
import { BoardApiError, isBoardApiError } from './errors';
import { mermaidSource } from './mermaid';
import { assertSupported, type TutorDocument } from './tutor/document';
import type { SceneWarning } from './tutor/scene';

/** Return value of `BoardEngine.sync()` carrying non-fatal render warnings. */
export interface BoardSyncResult {
  readonly warnings: readonly SceneWarning[];
}

/** What the facade needs from the board (BoardController in the app, a fake in unit tests). */
export interface BoardEngine {
  readonly doc: TutorDocument;
  /** Optional curve catalogue for early `unknown_curve` validation before mutating the document. */
  readonly catalog?: CurveCatalog | undefined;
  /** Draw what cannot be drawn synchronously (Mermaid). Rejects if the content is bad. */
  prepare?(element: BoardPrimitive): Promise<void>;
  /** Re-derive and write the tutor layer. Throws on content that cannot be rendered. */
  sync(): BoardSyncResult;
  /** base64 PNG of exactly one frame (tutor or answer frame). */
  snapshotPng(frameId: string): Promise<{ data: string }>;
  answerValue(frameId: string): AnswerValue | null;
  /** Replay the shift animation of a curve element. */
  replay?(curveId: string): boolean;
}

/** Contract `BoardApi` extended with curve animation replay (BOARD-05). */
export interface ExtendedBoardApi extends BoardApi {
  /** Replay a curve's `shift.from → to` animation. Throws `not_found` if not a curve element. */
  replay(curveId: string): boolean;
}

function parse<S extends z.ZodType>(schema: S, input: unknown, method: string): z.output<S> {
  const r = schema.safeParse(input);
  if (!r.success) {
    const msg = r.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new BoardApiError('invalid_input', `${method}: ${msg}`, r.error.issues);
  }
  return r.data;
}

const LATEX_INVALID_WARNING_MESSAGE = 'Invalid LaTeX formula was rendered as marked plain text.';

/** Map a `SceneWarning` for `elementId` only to the contract `BoardElementWarning`. */
function elementWarning(
  syncResult: BoardSyncResult,
  elementId: string,
): BoardElementWarning | undefined {
  const found = syncResult.warnings.some((w) => w.id === elementId && w.kind === 'latex_error');
  if (!found) return undefined;
  return {
    code: 'latex_invalid',
    message: LATEX_INVALID_WARNING_MESSAGE,
  };
}

/** Run a sync; on failure revert the document change and rethrow as a typed error. */
function syncOrRevert(engine: BoardEngine, revert: () => void): BoardSyncResult {
  try {
    return engine.sync();
  } catch (e) {
    revert();
    // Keep the scene consistent with the reverted document.
    try {
      engine.sync();
    } catch {
      /* the previous document rendered before; nothing more to do */
    }
    if (isBoardApiError(e)) throw e;
    throw new BoardApiError('render_failed', String(e instanceof Error ? e.message : e));
  }
}

/** Run a synchronous step as a promise: a throw becomes a rejection, never a sync throw. */
const run = <T>(f: () => T | Promise<T>): Promise<T> => new Promise<T>((resolve) => resolve(f()));

function assertKnownCurve(engine: BoardEngine, element: unknown): void {
  if (!engine.catalog || typeof element !== 'object' || element === null || !('curve' in element)) {
    return;
  }
  const curveId = element.curve;
  if (typeof curveId === 'string' && !engine.catalog.has(curveId)) {
    throw new BoardApiError('unknown_curve', `unknown curve "${curveId}"`, {
      curve: curveId,
      available: engine.catalog.ids(),
    });
  }
}

export function createBoardApi(engine: BoardEngine): ExtendedBoardApi {
  const { doc } = engine;
  // A Mermaid picture is drawn before its element is added. Commands sent meanwhile wait, so the
  // board shows them in the order the tutor sent them.
  let queue: Promise<unknown> | null = null;
  const inOrder = <T>(f: () => T, prepare?: () => Promise<void>): Promise<T> => {
    if (!queue && !prepare) return run(f);
    const result = (queue ?? Promise.resolve()).then(prepare).then(f);
    const done = result.then(
      () => undefined,
      () => undefined,
    );
    queue = done;
    void done.then(() => {
      if (queue === done) queue = null;
    });
    return result;
  };
  const drawing = (element: BoardPrimitive) =>
    engine.prepare && mermaidSource(element) !== null ? () => engine.prepare!(element) : undefined;
  return {
    add: (input) =>
      run(() => {
        const data = parse(boardApiSchemas.add.input, input, 'add');
        assertKnownCurve(engine, data.element);
        return inOrder(() => {
          const added: BoardElement = doc.add(data);
          const syncResult = syncOrRevert(engine, () => doc.revert({ added }));
          const warning = elementWarning(syncResult, added.id);
          return boardApiSchemas.add.output.parse(
            warning ? { id: added.id, warning } : { id: added.id },
          );
        }, drawing(data.element));
      }),

    update: (input) =>
      run(() => {
        const data = parse(boardApiSchemas.update.input, input, 'update');
        assertKnownCurve(engine, data.element);
        return inOrder(() => {
          const { before } = doc.update(data);
          const syncResult = syncOrRevert(engine, () => doc.revert({ before }));
          const warning = elementWarning(syncResult, data.id);
          return boardApiSchemas.update.output.parse(
            warning ? { id: data.id, warning } : { id: data.id },
          );
        }, drawing(data.element));
      }),

    annotate: (input) =>
      run(() => {
        const data = parse(boardApiSchemas.annotate.input, input, 'annotate');
        if (!doc.get(data.annotate)) {
          throw new BoardApiError('not_found', `no element "${data.annotate}" to annotate`);
        }
        // Annotations (arrow/highlight) arrive with BOARD-04+.
        assertSupported(data);
        throw new BoardApiError('unsupported_primitive', 'annotation is not supported yet');
      }),

    snapshotFrame: async (input) => {
      const { frameId } = parse(boardApiSchemas.snapshotFrame.input, input, 'snapshotFrame');
      if (queue) await queue;
      const kind = doc.kindOf(frameId);
      if (kind !== 'frame' && kind !== 'answer') {
        throw new BoardApiError('not_found', `"${frameId}" is not a frame`, { frameId, kind });
      }
      let png: { data: string };
      try {
        png = await engine.snapshotPng(frameId);
      } catch (e) {
        if (isBoardApiError(e)) throw e;
        throw new BoardApiError('render_failed', `snapshot of "${frameId}" failed: ${String(e)}`);
      }
      const out = boardApiSchemas.snapshotFrame.output.safeParse({
        frameId,
        image: { mimeType: 'image/png', data: png.data },
        answer: kind === 'answer' ? engine.answerValue(frameId) : null,
      });
      if (!out.success) {
        throw new BoardApiError(
          'render_failed',
          'snapshot does not match FrameSnapshot',
          out.error.issues,
        );
      }
      return out.data;
    },

    replay: (curveId) => {
      if (doc.kindOf(curveId) !== 'curve') {
        throw new BoardApiError('not_found', `"${curveId}" is not a curve element`, { curveId });
      }
      return engine.replay ? engine.replay(curveId) : false;
    },
  };
}
