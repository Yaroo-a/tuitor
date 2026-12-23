import { describe, expect, it } from 'vitest';
import { INITIAL_BOARD_DATA } from './initial-data';

describe('INITIAL_BOARD_DATA (BOARD-14)', () => {
  it('starts with the freedraw pen tool and every required activeTool field', () => {
    expect(INITIAL_BOARD_DATA.appState?.activeTool).toEqual({
      type: 'freedraw',
      customType: null,
      lastActiveTool: null,
      locked: false,
    });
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
