// @tutor/learning — learning-engine: concept graph core (LEARN-01).
export {
  CONCEPT_EDGE_RELATIONS,
  CONCEPT_GRAPH_ERROR_CODES,
  ConceptGraphError,
  formatCycle,
  formatValidationIssues,
  isConceptGraphError,
} from './types.js';
export type {
  ConceptCycleStep,
  ConceptEdge,
  ConceptEdgeRelation,
  ConceptGraphErrorCode,
  ConceptGraphErrorOptions,
  ConceptNode,
  ConceptsFile,
  NormalizedConceptEdge,
  ValidationIssue,
} from './types.js';

export { validateConceptsFile } from './validate.js';
export type { ValidateConceptsOptions, ValidationResult } from './validate.js';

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
