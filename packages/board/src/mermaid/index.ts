// Mermaid pictures of the board (BOARD-11). The tutor layer is rebuilt synchronously from its
// document, Mermaid draws asynchronously: a picture is prepared first and found here afterwards.
// The same text always gives the same picture, so only the text is saved with the board.
import type { BoardPrimitive } from '@tutor/contracts';
import { cleanMermaidSource, mermaidError } from './source';
import type { MermaidSvg } from './svg';

/** Less than a board command may take (15 s, SHELL-04). Covers loading, not a busy layout. */
export const MERMAID_TIMEOUT_MS = 10_000;

export type MermaidRenderer = (code: string, id: string) => Promise<MermaidSvg>;

const lazyRenderer: MermaidRenderer = async (code, id) =>
  (await import('./render')).renderMermaid(code, id);

/** Two FNV-1a passes: a collision would show another diagram. */
function pictureId(code: string): string {
  const pass = (seed: number) => {
    let h = seed;
    for (let i = 0; i < code.length; i++) h = Math.imul(h ^ code.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(36);
  };
  return `mermaid-${pass(0x811c9dc5)}-${pass(0x1b873593)}`;
}

export interface MermaidPicture extends MermaidSvg {
  /** Follows from the text; also the id of the Excalidraw file. */
  readonly id: string;
}

export const mermaidSource = (p: BoardPrimitive): string | null =>
  'diagram' in p && p.diagram === 'mermaid' ? p.src : null;

export class MermaidPictures {
  private readonly ready = new Map<string, MermaidPicture>();
  private readonly drawing = new Map<string, Promise<void>>();

  constructor(
    private readonly render: MermaidRenderer = lazyRenderer,
    private readonly timeoutMs = MERMAID_TIMEOUT_MS,
  ) {}

  get(src: string): MermaidPicture | undefined {
    return this.ready.get(src);
  }

  /** Draw the picture of a text, once. Rejects with a `BoardApiError`. */
  async prepare(src: string): Promise<void> {
    if (this.ready.has(src)) return;
    let job = this.drawing.get(src);
    if (!job) {
      job = this.draw(src).finally(() => this.drawing.delete(src));
      this.drawing.set(src, job);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(mermaidError('timeout', 'drawing took too long; use a smaller diagram.')),
        this.timeoutMs,
      );
    });
    try {
      await Promise.race([job, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async draw(src: string): Promise<void> {
    const code = cleanMermaidSource(src);
    const id = pictureId(code);
    this.ready.set(src, { id, ...(await this.render(code, id)) });
  }
}

/** Shared by all boards of the page: a picture does not depend on the board. */
export const defaultMermaidPictures = new MermaidPictures();
