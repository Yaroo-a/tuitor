import type { AppState } from '@excalidraw/excalidraw/types';
import { describe, expect, it } from 'vitest';
import { EraserReturn } from './eraser-return';

type ActiveTool = AppState['activeTool'];
const tool = (type: string, last: string | null = null): ActiveTool =>
  ({
    type,
    customType: null,
    locked: true,
    lastActiveTool: last === null ? null : { type: last, customType: null },
  }) as ActiveTool;

describe('EraserReturn (BOARD-27)', () => {
  it('replaces an old note with the tool used last', () => {
    const eraser = new EraserReturn();
    expect(eraser.update(tool('freedraw'))).toBeNull();
    expect(eraser.update(tool('eraser', 'freedraw'))).toBeNull();
    // From the toolbar: Excalidraw drags the old note along.
    expect(eraser.update(tool('arrow', 'freedraw'))).toBeNull();
    const fixed = eraser.update(tool('eraser', 'freedraw'));
    expect(fixed).toEqual(tool('eraser', 'arrow'));
    expect(eraser.update(fixed!)).toBeNull();
  });

  it('adds the note if there is none, but not before any other tool was seen', () => {
    const eraser = new EraserReturn();
    expect(eraser.update(tool('eraser'))).toBeNull();
    eraser.update(tool('rectangle'));
    expect(eraser.update(tool('eraser'))).toEqual(tool('eraser', 'rectangle'));
  });
});
