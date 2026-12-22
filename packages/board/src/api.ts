// BoardApi facade (contract `BoardApi` from @tutor/contracts). Every method validates its input
// with the contract schema at the boundary, applies the change to the tutor document, re-derives
// the scene, and validates its output. Errors are `BoardApiError` with a typed `code`.
// The model never passes coordinates: the contract has no geometry fields (strict objects).
// Note on invalid LaTeX: `AddElementResult` / `UpdateElementResult` are strict `{ id }` objects
// with no `warning` field in `@tutor/contracts`, so `add`/`update` return `{ id }` while
// `buildTutorScene` renders the failed formula as a marked plain text element ("⚠ " + source)
// and records a `SceneWarning` on `TutorSceneSpec.warnings`.
import {
  boardApiSchemas,
  type AnswerValue,
  type BoardApi,
  type BoardElement,
} from '@tutor/contracts';
import type { z } from 'zod';
import { BoardApiError, isBoardApiError } from './errors';
import { assertSupported, type TutorDocument } from './tutor/document';

/** What the facade needs from the board (BoardController in the app, a fake in unit tests). */
export interface BoardEngine {
  readonly doc: TutorDocument;
  /** Re-derive and write the tutor layer. Throws on content that cannot be rendered. */
  sync(): unknown;
  /** base64 PNG of exactly one frame (tutor or answer frame). */
  snapshotPng(frameId: string): Promise<{ data: string }>;
  answerValue(frameId: string): AnswerValue | null;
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

/** Run a sync; on failure revert the document change and rethrow as a typed error. */
function syncOrRevert(engine: BoardEngine, revert: () => void): void {
  try {
    engine.sync();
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
const run = <T>(f: () => T): Promise<T> => new Promise<T>((resolve) => resolve(f()));

export function createBoardApi(engine: BoardEngine): BoardApi {
  const { doc } = engine;
  return {
    add: (input) =>
      run(() => {
        const data = parse(boardApiSchemas.add.input, input, 'add');
        const added: BoardElement = doc.add(data);
        syncOrRevert(engine, () => doc.revert({ added }));
        return boardApiSchemas.add.output.parse({ id: added.id });
      }),

    update: (input) =>
      run(() => {
        const data = parse(boardApiSchemas.update.input, input, 'update');
        const { before } = doc.update(data);
        syncOrRevert(engine, () => doc.revert({ before }));
        return boardApiSchemas.update.output.parse({ id: data.id });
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
  };
}
