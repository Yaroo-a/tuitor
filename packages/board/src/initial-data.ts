// Initial Excalidraw scene data passed once to `<Excalidraw initialData={...} />` (BOARD-14).
// Pure module (no CSS, no Excalidraw runtime import) so unit tests can import it in Node.
import { DEFAULT_STROKE_LEVEL, STROKE_WIDTHS } from './stroke-width';
import { DEFAULT_PEN_COLOR, PEN_PALETTE } from './pen-colors';
import type { PenColor } from '@tutor/contracts';
import type { ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types';

/** Default student drawing/text/shape stroke colour (student blue, BOARD-15). */
export const STUDENT_DEFAULT_STROKE_COLOR = PEN_PALETTE[DEFAULT_PEN_COLOR];

/**
 * Applied once by Excalidraw's async `initializeScene` so the pen (`freedraw`) and student blue
 * stroke colour are active on start without overriding a tool/colour the student selects later or
 * restores from a saved board. Calling `setActiveTool` from a mount effect runs before
 * `initializeScene` finishes and gets overwritten by restored defaults.
 */
export const INITIAL_BOARD_DATA: ExcalidrawInitialDataState = {
  appState: {
    currentItemStrokeColor: STUDENT_DEFAULT_STROKE_COLOR,
    currentItemStrokeWidth: STROKE_WIDTHS.pen[DEFAULT_STROKE_LEVEL],
    activeTool: {
      type: 'freedraw',
      customType: null,
      lastActiveTool: null,
      // The tool stays after each shape (BOARD-20).
      locked: true,
    },
  },
};

/** The same with the pen colour from the settings (BOARD-18). */
export function initialBoardData(penColor: PenColor): ExcalidrawInitialDataState {
  return {
    ...INITIAL_BOARD_DATA,
    appState: {
      ...INITIAL_BOARD_DATA.appState,
      currentItemStrokeColor: PEN_PALETTE[penColor],
    },
  };
}
