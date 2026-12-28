// @tutor/learning — learning-engine: concept graph (LEARN-01), FSRS (LEARN-04), plan (PLAN-01).
export {
  CONCEPT_GRAPH_ERROR_CODES,
  ConceptGraphError,
  formatCycle,
  formatValidationIssues,
  isConceptGraphError,
} from './types.js';
export type {
  ConceptCycleStep,
  ConceptGraphErrorCode,
  ConceptGraphErrorOptions,
  NormalizedConceptEdge,
  ValidationIssue,
} from './types.js';

export { buildConceptGraph } from './graph.js';
export type { ConceptGraph } from './graph.js';

export { DEFAULT_MAX_CONCEPTS_FILE_BYTES, loadConceptsFile, saveConceptsFile } from './file.js';
export type {
  LoadConceptsFileOptions,
  LoadConceptsFileResult,
  SaveConceptsFileOptions,
} from './file.js';

export { syncConcepts } from './sync.js';
export type { ConceptSyncReport, ConceptsDb, ConceptsStatement, SqlValue } from './sync.js';

export { PLAN_ERROR_CODES, PlanError, isPlanError } from './plan-types.js';
export type { PlanErrorCode, PlanErrorOptions, PlanNormalization } from './plan-types.js';

export {
  completeLesson,
  completeTopic,
  moveLesson,
  moveTopic,
  reorderLessons,
  reorderTopics,
  skipLesson,
  skipTopic,
  unskipLesson,
  unskipTopic,
} from './plan-ops.js';
export type { CompleteLessonOptions } from './plan-ops.js';

export {
  DEFAULT_MAX_PLAN_FILE_BYTES,
  applyPlanOperation,
  loadPlan,
  savePlan,
  syncPlan,
} from './plan-store.js';
export type {
  ApplyPlanOperationOptions,
  ApplyPlanOperationResult,
  LoadPlanOptions,
  LoadPlanResult,
  PlanDb,
  PlanStatement,
  PlanSyncReport,
  PlanTransaction,
  SavePlanOptions,
  SavePlanResult,
  SyncPlanOptions,
} from './plan-store.js';

export {
  isDue,
  isFading,
  memoryFromEvidence,
  ratingForEvidence,
  recallProbability,
} from './memory.js';
export type { MemoryEvidence, MemoryState } from './memory.js';
