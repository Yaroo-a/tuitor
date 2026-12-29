// QA-02 (AGENT-04): the fake agent places three primitives and an answer frame through our MCP
// server, and the student sees them on the board of the built app. No model, no network.
import { launchTutorApp, type TutorApp } from '@tutor/testkit/electron';
import { logEntries, type ScenarioInput } from '@tutor/testkit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { courseConfig, overviewTurn } from './helpers.js';
import {
  answerFrames,
  inWindow,
  newFrameId,
  nextButton,
  startButton,
  useDefaultWindowSize,
} from './ui.js';

type Step = NonNullable<ScenarioInput['turns']>[number]['steps'][number];

const tool = (name: string, input: Record<string, unknown>): Step => ({
  do: 'tool',
  server: 'tutor',
  name,
  input,
});
const frameId = { $from: 'board_add_frame.id' };
const scenario: ScenarioInput = {
  turns: [
    overviewTurn,
    {
      steps: [
        tool('board_add_frame', { element: { frame: 'Крок 1: попит' } }),
        tool('board_add_text', {
          frameId,
          element: { text: 'Q_d = a - bP + \\frac{I}{2}', latex: true },
        }),
        tool('board_add_curve', {
          frameId,
          element: { curve: 'demand', shift: { from: 0, to: 20 } },
        }),
        tool('lesson_set_micro_task', {
          task: {
            id: 'task-1',
            conceptId: 'demand',
            prompt: 'Покажи, куди зсунеться крива.',
            check: 'freehand',
          },
        }),
        tool('board_add_answer_frame', {
          frameId,
          element: { answer: 'task-1', check: 'freehand' },
        }),
      ],
    },
  ],
};

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Painted {
  type: string;
  part: string;
  /** In canvas CSS pixels. */
  rect: Rect;
  /** Pixels of the rectangle that differ from the canvas background. */
  ink: number;
}

/**
 * Reads the tutor elements of the board and their pixels on Excalidraw's static canvas. The board
 * controller has no public handle in the page, so it is taken from React's tree (read only).
 */
function readBoard(): { canvas: { w: number; h: number }; elements: Painted[] } | null {
  type Fiber = {
    memoizedProps?: { controller?: unknown } | null;
    child: Fiber | null;
    sibling: Fiber | null;
  };
  type Element = {
    type: string;
    x: number;
    y: number;
    width: number;
    height: number;
    points?: [number, number][];
    customData?: { author?: string; part?: string };
  };
  type Controller = {
    host: {
      getSceneElements(): Element[];
      getAppState(): { scrollX: number; scrollY: number; zoom: { value: number } };
    };
  };
  const root = document.querySelector('.tutor-board');
  const key = root && Object.keys(root).find((k) => k.startsWith('__reactFiber$'));
  const queue: (Fiber | null)[] = [key ? (root as unknown as Record<string, Fiber>)[key]! : null];
  let controller: Controller | undefined;
  while (queue.length && !controller) {
    const fiber = queue.shift();
    if (!fiber) continue;
    controller = fiber.memoizedProps?.controller as Controller | undefined;
    queue.push(fiber.child, fiber.sibling);
  }
  const canvas = document.querySelector<HTMLCanvasElement>('canvas.excalidraw__canvas.static');
  if (!controller || !canvas) return null;
  const size = canvas.getBoundingClientRect();
  const scale = canvas.width / size.width;
  const context = canvas.getContext('2d')!;
  const background = context.getImageData(canvas.width - 3, canvas.height - 3, 1, 1).data;
  const { scrollX, scrollY, zoom } = controller.host.getAppState();
  const elements = controller.host
    .getSceneElements()
    .filter((e) => e.customData?.author === 'tutor')
    .map((e) => {
      // Linear elements may run left of or above their origin.
      const xs = e.points?.map((p) => p[0]) ?? [0, e.width];
      const ys = e.points?.map((p) => p[1]) ?? [0, e.height];
      const rect = {
        x: (e.x + Math.min(...xs) + scrollX) * zoom.value,
        y: (e.y + Math.min(...ys) + scrollY) * zoom.value,
        w: (Math.max(...xs) - Math.min(...xs)) * zoom.value,
        h: (Math.max(...ys) - Math.min(...ys)) * zoom.value,
      };
      let ink = 0;
      const left = Math.max(0, Math.floor(rect.x * scale) - 2);
      const top = Math.max(0, Math.floor(rect.y * scale) - 2);
      const width = Math.min(canvas.width, Math.ceil((rect.x + rect.w) * scale) + 2) - left;
      const height = Math.min(canvas.height, Math.ceil((rect.y + rect.h) * scale) + 2) - top;
      if (width > 0 && height > 0) {
        const { data } = context.getImageData(left, top, width, height);
        for (let i = 0; i < data.length; i += 4) {
          const diff =
            Math.abs(data[i]! - background[0]!) +
            Math.abs(data[i + 1]! - background[1]!) +
            Math.abs(data[i + 2]! - background[2]!);
          if (diff > 60) ink += 1;
        }
      }
      return { type: e.type, part: e.customData!.part!, rect, ink };
    });
  return { canvas: { w: size.width, h: size.height }, elements };
}

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('board tools seen in the window (AGENT-04)', () => {
  let tutor: TutorApp;
  let board: NonNullable<ReturnType<typeof readBoard>>;
  /** Distinct shapes of the curve seen while it was on the board. */
  let curveShapes = 0;

  beforeAll(async () => {
    tutor = await launchTutorApp({ config: courseConfig, scenario });
    await startButton(tutor).waitFor();
    await useDefaultWindowSize(tutor);
    // Sample the curve while the lesson starts: its shift is animated.
    await tutor.page.evaluate(`(() => {
      const read = ${readBoard.toString()};
      const seen = new Set();
      window.__curveShapes = seen;
      let last;
      window.__sampler = setInterval(() => {
        const curve = read()?.elements.find((e) => e.part === 'curve');
        if (!curve) return;
        const shape = JSON.stringify(curve.rect);
        if (shape !== last) window.__curveChangedAt = Date.now();
        last = shape;
        seen.add(shape);
      }, 40);
    })()`);
    await startButton(tutor).click();
    await nextButton(tutor).click();
    await newFrameId(tutor);
    // Every tool call has returned and the curve has stopped moving.
    await vi.waitFor(() => expect(logEntries(tutor.agent!.log(), 'mcp_call')).toHaveLength(7), {
      timeout: 30_000,
      interval: 100,
    });
    await tutor.page.waitForFunction(
      () => Date.now() - (window as unknown as { __curveChangedAt: number }).__curveChangedAt > 500,
    );
    curveShapes = await tutor.page.evaluate(() => {
      const w = window as unknown as { __curveShapes: Set<string>; __sampler: number };
      clearInterval(w.__sampler);
      return w.__curveShapes.size;
    });
  });

  afterAll(async () => {
    await tutor?.close();
  });

  it('every tool call of the agent succeeded', () => {
    expect(logEntries(tutor.agent!.log(), 'mcp_call').map((e) => `${e.tool}:${e.isError}`)).toEqual(
      [
        'board_add_frame:false', // overview
        'board_add_text:false',
        'board_add_frame:false',
        'board_add_text:false',
        'board_add_curve:false',
        'lesson_set_micro_task:false',
        'board_add_answer_frame:false',
      ],
    );
  });

  it('the answer frame is in view with «Перевір» right after it appears', async () => {
    expect(await answerFrames(tutor).count()).toBe(1);
    await expect.poll(() => inWindow(tutor, '[data-submit-frame-id]')).toBe(true);
  });

  it('the frame, the formula, the curve and the answer frame are painted, without overlaps', async () => {
    // What a student does to see the whole board at once.
    await tutor.page.keyboard.press('Shift+1');
    // Read until the zoom is over and the canvas is repainted: two equal reads with every element
    // on it and painted.
    let previous = '';
    await expect
      .poll(async () => {
        board = (await tutor.page.evaluate(readBoard))!;
        const current = JSON.stringify(board);
        const settled = current === previous;
        previous = current;
        const painted = board.elements.every(
          ({ rect, ink }) =>
            ink > 0 &&
            rect.x >= -1 &&
            rect.y >= -1 &&
            rect.x + rect.w <= board.canvas.w + 1 &&
            rect.y + rect.h <= board.canvas.h + 1,
        );
        return settled && painted;
      })
      .toBe(true);
    const of = (part: string) => board.elements.filter((e) => e.part === part);
    for (const part of ['frame', 'formula', 'axes', 'curve', 'answer']) {
      const found = of(part);
      expect(found.length, part).toBeGreaterThan(0);
      for (const { rect, ink } of found) {
        expect(rect.x, part).toBeGreaterThanOrEqual(-1);
        expect(rect.y, part).toBeGreaterThanOrEqual(-1);
        expect(rect.x + rect.w, part).toBeLessThanOrEqual(board.canvas.w + 1);
        expect(rect.y + rect.h, part).toBeLessThanOrEqual(board.canvas.h + 1);
        expect(ink, part).toBeGreaterThan(0);
      }
      // Arrowheads and one-letter labels are tiny; each part as a whole is clearly there.
      expect(
        found.reduce((sum, e) => sum + e.ink, 0),
        part,
      ).toBeGreaterThan(100);
    }
    expect(of('formula')[0]!.type).toBe('image'); // typeset, not the "⚠" text fallback
    expect(of('text')).toHaveLength(1); // the line of the overview
    const [formula, answer] = [of('formula')[0]!, of('answer')[0]!];
    for (const curve of [...of('axes'), ...of('curve')]) {
      expect(overlaps(curve.rect, formula.rect)).toBe(false);
      expect(overlaps(curve.rect, answer.rect)).toBe(false);
    }
    expect(overlaps(formula.rect, answer.rect)).toBe(false);
    for (const frame of of('frame')) expect(overlaps(frame.rect, answer.rect)).toBe(false);
  });

  it('the shift of the curve was animated', () => {
    expect(curveShapes).toBeGreaterThan(2);
  });
});
