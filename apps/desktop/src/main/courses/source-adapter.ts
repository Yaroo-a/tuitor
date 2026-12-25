// What a source adapter is to the sync queue (SHELL-10). The adapters themselves (folder, files,
// link, Moodle) are INGEST-02…06; `index.ts` registers them. A kind without an adapter is not
// synced at all: no invented success.
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { CourseSource, SourceErrorCode, SourceKind, SyncReport } from '@tutor/contracts';
import type { Db, Library } from '@tutor/storage';

export interface SourceSyncContext<K extends SourceKind = SourceKind> {
  readonly courseId: string;
  readonly source: Extract<CourseSource, { kind: K }>;
  /** The course library: copies go here, through `resolveInCourse`. Originals are never changed. */
  readonly library: Library;
  readonly db: Db;
  /** From the config; `undefined` when the student has not set it. */
  readonly moodleUrl: string | undefined;
  /**
   * Aborted when the source is removed, the course is archived or the app quits. The adapter stops
   * at once, writes nothing more and may reject with anything. One that goes on is given up.
   */
  readonly signal: AbortSignal;
}

/**
 * What one sync did. Main adds `finishedAt` and cuts the lists (`capSyncReport`). `skipped.name`
 * is relative to the source; of an absolute one main keeps the file name only.
 */
export type SourceSyncChanges = Pick<SyncReport, 'added' | 'updated' | 'removed' | 'skipped'>;

export type SourceAdapter<K extends SourceKind = SourceKind> = (
  context: SourceSyncContext<K>,
) => Promise<SourceSyncChanges>;

export type SourceAdapters = { readonly [K in SourceKind]?: SourceAdapter<K> };

/** A failure the student can act on. Any other error of an adapter is reported as `failed`. */
export class SourceSyncError extends Error {
  override readonly name = 'SourceSyncError';
  constructor(readonly code: SourceErrorCode) {
    super(code);
  }
}

/**
 * The real path of `name` inside the folder `root`, or `null` when it does not exist or resolves
 * outside the folder (a symlink or `..`). Folder adapters read files only through this.
 */
export function resolveInSource(root: string, name: string): string | null {
  try {
    const realRoot = realpathSync(root);
    const real = realpathSync(resolve(realRoot, name));
    const inside = relative(realRoot, real);
    const outside = inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside);
    return outside ? null : real;
  } catch {
    return null;
  }
}
