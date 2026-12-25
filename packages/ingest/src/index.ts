// @tutor/ingest — data-ingest: Moodle sync, YouTube subtitles, documents.
export { DocumentError, type DocumentErrorCode } from './documents/errors.js';
export { findLibreOffice } from './documents/libreoffice.js';
export { isSupportedDocument, processDocument } from './documents/process.js';
export {
  DEFAULT_LIMITS,
  type Command,
  type DocumentLimits,
  type DocumentPage,
  type DocumentWarning,
  type ProcessDocumentOptions,
  type ProcessedDocument,
  type WarningCode,
} from './documents/types.js';
