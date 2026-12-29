// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installToolWatch, type ToolWatch } from './tool-keys';

let watch: ToolWatch | null = null;
let time = 0;
const lines: string[] = [];
const seen = vi.fn();

function setup() {
  lines.length = 0;
  seen.mockClear();
  watch = installToolWatch({ log: (l) => lines.push(l), now: () => time });
  // As Excalidraw does it: on `document`, wherever the focus is.
  document.addEventListener('keydown', seen);
  watch.toolIs('freedraw');
  return watch;
}
afterEach(() => {
  watch?.dispose();
  document.removeEventListener('keydown', seen);
  document.body.replaceChildren();
});

const press = (init: KeyboardEventInit, target: Element = document.body) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
const point = (tag: string, button = 0) => {
  const el = document.body.appendChild(document.createElement(tag));
  el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button }));
};

describe('tool keys (BOARD-20)', () => {
  it('a held shortcut reaches Excalidraw once and is logged once', () => {
    setup();
    press({ key: '7' });
    for (let i = 0; i < 5; i++) press({ key: '7', repeat: true });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(lines).toEqual([
      '[board] key "7" is held down: its repeats do not change the tool (freedraw)',
    ]);
  });

  it.each<[string, KeyboardEventInit]>([
    ['Space, for panning', { key: ' ' }],
    ['arrows', { key: 'ArrowLeft' }],
    ['undo', { key: 'z', ctrlKey: true }],
    ['zoom', { key: '=', metaKey: true }],
  ])('%s may repeat', (_name, init) => {
    setup();
    press({ ...init, repeat: true });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('the shortcut that wipes the board does not reach Excalidraw, deleting does', () => {
    setup();
    press({ key: 'Delete', ctrlKey: true });
    press({ key: 'Backspace', metaKey: true });
    expect(seen).not.toHaveBeenCalled();
    press({ key: 'Delete' });
    const field = document.body.appendChild(document.createElement('input'));
    press({ key: 'Backspace', ctrlKey: true }, field);
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it('typing repeats freely and leaves nothing in the log', () => {
    const w = setup();
    const field = document.body.appendChild(document.createElement('textarea'));
    press({ key: '7', repeat: true }, field);
    expect(seen).toHaveBeenCalledTimes(1);
    w.toolIs('selection');
    expect(lines).toEqual(['[board] tool freedraw -> selection (unknown)']);
  });

  it('says where a change came from, unless the student used the toolbar', () => {
    const w = setup();
    point('label');
    w.toolIs('arrow');
    expect(lines).toEqual([]);

    press({ key: '7' });
    w.toolIs('freedraw');
    point('canvas', 5);
    w.toolIs('eraser');
    time += 1000;
    w.toolIs('freedraw');
    w.toolIs('freedraw');
    expect(lines).toEqual([
      '[board] tool arrow -> freedraw (key "7")',
      '[board] tool freedraw -> eraser (pen-button)',
      '[board] tool eraser -> freedraw (unknown)',
    ]);
  });
});
