// Initial Excalidraw scene data passed once to `<Excalidraw initialData={...} />` (BOARD-14).
// Pure module (no CSS, no Excalidraw runtime import) so unit tests can import it in Node.
import type { ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types';

/**
 * Applied once by Excalidraw's async `initializeScene` so the pen (`freedraw`) is active on start
 * without overriding a tool the student selects later. Calling `setActiveTool` from a mount
 * effect runs before `initializeScene` finishes and gets overwritten by restored defaults.
 */
export const INITIAL_BOARD_DATA: ExcalidrawInitialDataState = {
  appState: {
    activeTool: {
      type: 'freedraw',
      customType: null,
      lastActiveTool: null,
      locked: false,
    },
  },
};
