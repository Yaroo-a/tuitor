// @tutor/ingest — data-ingest: Moodle sync, YouTube subtitles, documents.
export { DocumentError, type DocumentErrorCode } from './documents/errors.js';
export {
  CourseIndexer,
  type IndexDocumentOptions,
  type IndexerOptions,
  type IndexOutcome,
} from './documents/indexer.js';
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
export {
  MoodleClient,
  type CallOptions,
  type MoodleClientOptions,
  type MoodleCourse,
  type MoodleFile,
  type MoodleLink,
  type MoodleModule,
  type MoodleSection,
  type MoodleSite,
} from './moodle/client.js';
export { MoodleError, type MoodleErrorCode } from './moodle/errors.js';
export {
  createMoodleSource,
  MoodleSyncError,
  type MoodleSourceOptions,
  type MoodleSyncChanges,
  type MoodleSyncContext,
} from './moodle/sync.js';
export { safeFileName } from './moodle/file-name.js';
export {
  DEFAULT_MOODLE_LIMITS,
  type DownloadedFile,
  type MoodleLimits,
} from './moodle/transport.js';
