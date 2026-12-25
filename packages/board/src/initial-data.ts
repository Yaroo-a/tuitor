// Initial Excalidraw scene data passed once to `<Excalidraw initialData={...} />` (BOARD-14).
// Pure module (no CSS, no Excalidraw runtime import) so unit tests can import it in Node.
import type { ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types';

/** Default student drawing/text/shape stroke colour (student blue, BOARD-15). */
export const STUDENT_DEFAULT_STROKE_COLOR = '#2B568F';

/**
 * Applied once by Excalidraw's async `initializeScene` so the pen (`freedraw`) and student blue
 * stroke colour are active on start without overriding a tool/colour the student selects later or
 * restores from a saved board. Calling `setActiveTool` from a mount effect runs before
 * `initializeScene` finishes and gets overwritten by restored defaults.
 */
export const INITIAL_BOARD_DATA: ExcalidrawInitialDataState = {
  appState: {
    currentItemStrokeColor: STUDENT_DEFAULT_STROKE_COLOR,
    activeTool: {
      type: 'freedraw',
      customType: null,
      lastActiveTool: null,
      locked: false,
    },
  },
};
