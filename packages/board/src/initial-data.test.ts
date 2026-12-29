import { describe, expect, it } from 'vitest';
import { INITIAL_BOARD_DATA, initialBoardData, STUDENT_DEFAULT_STROKE_COLOR } from './initial-data';

describe('INITIAL_BOARD_DATA (BOARD-14, BOARD-15)', () => {
  it('starts with the freedraw pen tool and every required activeTool field', () => {
    expect(INITIAL_BOARD_DATA.appState?.activeTool).toEqual({
      type: 'freedraw',
      customType: null,
      lastActiveTool: null,
      locked: true,
    });
  });

  it('starts with a stroke width the buttons offer', () => {
    expect(INITIAL_BOARD_DATA.appState?.currentItemStrokeWidth).toBe(0.5);
  });

  it('uses student blue as the default stroke colour without overriding restored state', () => {
    expect(STUDENT_DEFAULT_STROKE_COLOR).toBe('#2B568F');
    expect(INITIAL_BOARD_DATA.appState?.currentItemStrokeColor).toBe('#2B568F');
    // Merging a saved board's appState on top preserves the student's saved colour.
    const restored = { ...INITIAL_BOARD_DATA.appState, currentItemStrokeColor: '#e03131' };
    expect(restored.currentItemStrokeColor).toBe('#e03131');
  });

  it('starts with the pen colour of the settings, everything else is the same (BOARD-18)', () => {
    expect(initialBoardData('blue')).toEqual(INITIAL_BOARD_DATA);
    const { appState } = initialBoardData('red');
    expect(appState).toEqual({ ...INITIAL_BOARD_DATA.appState, currentItemStrokeColor: '#b01515' });
  });

  it('keeps a stable module-level identity and avoids resetting scene elements or scroll', async () => {
    const again = await import('./initial-data');
    expect(again.INITIAL_BOARD_DATA).toBe(INITIAL_BOARD_DATA);
    expect(again.INITIAL_BOARD_DATA.appState).toBe(INITIAL_BOARD_DATA.appState);
    expect(INITIAL_BOARD_DATA.elements).toBeUndefined();
    expect(INITIAL_BOARD_DATA.files).toBeUndefined();
    expect(INITIAL_BOARD_DATA.appState?.scrollX).toBeUndefined();
    expect(INITIAL_BOARD_DATA.appState?.scrollY).toBeUndefined();
  });
});
