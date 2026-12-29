// Puts finished files into the course library and records them. A file goes in with one rename and
// its rows with one transaction, in one synchronous step: an abort falls before or after it. A
// crash between the two leaves a complete file that the next sync recognizes by its content.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, lstatSync, mkdirSync, renameSync, type Stats } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { placeMaterial, type LibraryFile } from '@tutor/contracts';
import {
  LibraryPathError,
  MaterialFileRepository,
  MaterialRepository,
  MaterialSourceRepository,
  SyncStateRepository,
  type Db,
  type Library,
} from '@tutor/storage';
import { throwIfAborted } from './errors.js';
import type { SyncItem } from './sync-items.js';

export interface Staged {
  readonly path: string;
  readonly sha256: string;
}

export interface Saved {
  readonly path: string;
  /** `duplicate`: the library already had this content from elsewhere. */
  readonly outcome: 'added' | 'updated' | 'unchanged' | 'duplicate';
}

export interface WriterOptions {
  readonly courseId: string;
  readonly sourceId: string;
  readonly library: Library;
  readonly db: Db;
  readonly signal: AbortSignal;
}

const STAGING_PREFIX = '.moodle-sync-';

type OnDisk = 'missing' | 'file' | 'other' | 'no_folder';

/** `undefined` when there is nothing. Below a file Windows says ENOENT, the others ENOTDIR. */
function statOf(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}

function onDisk(path: string): OnDisk {
  const stat = statOf(path);
  if (stat) return stat.isFile() ? 'file' : 'other';
  // The nearest thing above that exists; the disk root always does.
  let folder = dirname(path);
  let above = statOf(folder);
  while (!above && dirname(folder) !== folder) {
    folder = dirname(folder);
    above = statOf(folder);
  }
  return above?.isFile() ? 'no_folder' : 'missing';
}

async function hashFile(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash, { signal });
  return hash.digest('hex');
}

export class LibraryWriter {
  readonly #options: WriterOptions;
  readonly #files: MaterialFileRepository;
  readonly #sources: MaterialSourceRepository;
  readonly #materials: MaterialRepository;
  readonly #sync: SyncStateRepository;
  #staging: string | undefined;

  constructor(options: WriterOptions) {
    this.#options = options;
    this.#files = new MaterialFileRepository(options.db);
    this.#sources = new MaterialSourceRepository(options.db);
    this.#materials = new MaterialRepository(options.db);
    this.#sync = new SyncStateRepository(options.db);
  }

  /** Makes the course folders, checks where they lead and clears what a crash left behind. */
  async prepare(): Promise<void> {
    const { library, courseId } = this.#options;
    const courseDir = library.ensureCourse(courseId);
    for (const section of ['slides', 'assignments']) library.resolveInCourse(courseId, section);
    for (const name of await readdir(courseDir)) {
      // `rm` removes a symlink itself, not what it points to.
      if (name.startsWith(STAGING_PREFIX)) {
        await rm(join(courseDir, name), { recursive: true, force: true });
      }
    }
  }

  /** A folder on the same disk as the library; nothing in it is part of the course. */
  async staging(): Promise<string> {
    if (this.#staging === undefined) {
      const { library, courseId } = this.#options;
      const path = library.resolveInCourse(courseId, `${STAGING_PREFIX}${randomUUID()}`);
      await mkdir(path);
      this.#staging = path;
    }
    return this.#staging;
  }

  async cleanUp(): Promise<void> {
    if (this.#staging !== undefined) await rm(this.#staging, { recursive: true, force: true });
  }

  async stageText(text: string): Promise<Staged> {
    const path = join(await this.staging(), randomUUID());
    await writeFile(path, text, { flag: 'wx' });
    return { path, sha256: createHash('sha256').update(text).digest('hex') };
  }

  /** Library path of an item synced before, when its file is still there. */
  existing(key: string): string | undefined {
    const { courseId, sourceId, library } = this.#options;
    const path = this.#sources.get(courseId, sourceId, key)?.rel_path;
    if (path === undefined) return undefined;
    return onDisk(library.resolveInCourse(courseId, path)) === 'file' ? path : undefined;
  }

  async save(item: SyncItem, staged: Staged): Promise<Saved> {
    const { courseId, sourceId, library, db, signal } = this.#options;
    const { path, write, known } = await this.#place(item, staged.sha256);
    const before = this.#sources.get(courseId, sourceId, item.key)?.rel_path;

    // Not needed: gone before the next download, so that copies do not pile up.
    if (!write) await rm(staged.path, { force: true });

    // No `await` from here to the end.
    throwIfAborted(signal);
    if (write) {
      const target = library.resolveInCourse(courseId, path);
      mkdirSync(dirname(target), { recursive: true });
      // Again: the folder exists only now.
      renameSync(staged.path, library.resolveInCourse(courseId, path));
    }
    db.transaction(() => {
      if (known?.sha256 !== staged.sha256) {
        const { kind } = item;
        this.#files.upsert({ courseId, relPath: path, sha256: staged.sha256, kind });
        // The indexed text is that of the old version.
        this.#materials.deleteByPath(courseId, path);
      }
      if (item.type === 'moodle_link') {
        this.#materials.replaceDocument({
          courseId,
          kind: known?.sha256 === staged.sha256 ? known.kind : item.kind,
          relPath: path,
          title: item.title,
          text: `${item.title}\n${item.url}`,
          sourceUrl: item.url,
          sha256: staged.sha256,
          metadata: { type: 'link' },
        });
      }
      this.#sources.link({ courseId, sourceId, externalKey: item.key, relPath: path });
      this.#sync.put({
        courseId,
        sourceId,
        kind: item.type,
        externalKey: item.key,
        etagOrHash: item.fingerprint,
        remoteModifiedAt: item.timeModified === null ? null : new Date(item.timeModified * 1000),
      });
    }).immediate();

    if (known?.sha256 === staged.sha256 && path !== before) return { path, outcome: 'duplicate' };
    if (before === undefined) return { path, outcome: 'added' };
    const same = known?.sha256 === staged.sha256 && !write;
    return { path, outcome: same ? 'unchanged' : 'updated' };
  }

  /** Where the content goes, and whether it has to be written there. */
  async #place(
    item: SyncItem,
    sha256: string,
  ): Promise<{
    path: string;
    write: boolean;
    known: ReturnType<MaterialFileRepository['get']>;
  }> {
    const { courseId, sourceId, library, signal } = this.#options;
    const files: LibraryFile[] = this.#files.libraryFiles(courseId);
    const own = files.findIndex((file) =>
      file.links.some((link) => link.sourceId === sourceId && link.externalKey === item.key),
    );
    if (own !== -1 && files[own]!.sha256 !== sha256) {
      const file = files[own]!;
      const path = library.resolveInCourse(courseId, file.path);
      const now = onDisk(path) === 'file' ? await hashFile(path, signal) : undefined;
      // The student wrote into this copy: it stays, the new version goes next to it.
      if (now !== undefined && now !== file.sha256 && now !== sha256) {
        files[own] = { ...file, links: [] };
      }
    }
    let { wanted } = item;
    for (;;) {
      const incoming = { sourceId, externalKey: item.key, wanted, sha256 };
      const path = placeMaterial(incoming, files);
      const known = this.#files.get(courseId, path);
      const target = library.resolveInCourse(courseId, path);
      const state = onDisk(target);
      if (state === 'no_folder') {
        if (wanted === item.flat) throw new LibraryPathError('a file is in place of a folder');
        wanted = item.flat;
        continue;
      }
      if (known) return { path, write: known.sha256 !== sha256 || state === 'missing', known };
      if (state === 'missing') return { path, write: true, known };
      if (state === 'file' && (await hashFile(target, signal)) === sha256) {
        return { path, write: false, known };
      }
      // Something the database does not know about: never overwritten.
      files.push({ path, sha256: '', links: [] });
    }
  }
}
