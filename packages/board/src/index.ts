// @tutor/board — board-engine: Excalidraw board, tutor layer, pen add-on, BoardApi facade.
// asset-path must be evaluated before Excalidraw registers its fonts (ESM evaluation order).
import './asset-path';

export {
  Board,
  BoardMainMenu,
  UI_OPTIONS,
  type BoardHandle,
  type BoardProps,
  type BoardTheme,
} from './Board';
export { createBoardApi, type BoardEngine } from './api';
export {
  BoardController,
  SNAPSHOT_SCALE,
  type ExcalidrawHost,
  type GuardStats,
} from './controller';
export {
  BOARD_API_ERROR_CODES,
  BoardApiError,
  isBoardApiError,
  type BoardApiErrorCode,
} from './errors';
export { installPenAddon, type PenAddon, type PenStats } from './pen/addon';
export { SUPPORTED_KINDS, TutorDocument } from './tutor/document';
export { guardTutor, isTutor, semanticKey } from './tutor/guard';
export { ANSWER_TITLE, buildTutorScene, type TutorSceneSpec } from './tutor/scene';
