// Puts finished files into the course library and records them. A file goes in with one rename and
// its rows with one transaction, in one synchronous step: an abort falls before or after it. A
// crash between the two leaves a complete file that the next sync recognizes by a note made before.
// A file the database does not know belongs to the student and is never replaced.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, lstatSync, mkdirSync, renameSync, statSync, type Stats } from 'node:fs';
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
  /** Removes the indexed text of a library file. */
  readonly dropText: (relPath: string) => Promise<void>;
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

/** Recorded for an item just before its file goes in under a new path. */
const placingNote = (sha256: string): string => `placing:${sha256}`;

/** Takes a path whatever its content: nothing is matched to it and nothing replaces it. */
const occupied = (path: string): LibraryFile => ({ path, sha256: '', links: [] });

type KnownFile = ReturnType<MaterialFileRepository['get']>;

export class LibraryWriter {
  readonly #options: WriterOptions;
  readonly #files: MaterialFileRepository;
  readonly #sources: MaterialSourceRepository;
  readonly #materials: MaterialRepository;
  readonly #sync: SyncStateRepository;
  #courseDir = '';
  /** The files of the course, kept in step with what this writer does. */
  #known = new Map<string, LibraryFile>();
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
    this.#courseDir = library.ensureCourse(courseId);
    for (const section of ['slides', 'assignments']) library.resolveInCourse(courseId, section);
    for (const name of await readdir(this.#courseDir)) {
      // `rm` removes a symlink itself, not what it points to.
      if (name.startsWith(STAGING_PREFIX)) {
        await rm(join(this.#courseDir, name), { recursive: true, force: true });
      }
    }
    this.#known = new Map(this.#files.libraryFiles(courseId).map((file) => [file.path, file]));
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

  /** The file of an item synced before is still there, or a link the student put in its place. */
  has(key: string): boolean {
    const { courseId, sourceId } = this.#options;
    const path = this.#sources.get(courseId, sourceId, key)?.rel_path;
    if (path === undefined) return false;
    return statSync(this.#at(path), { throwIfNoEntry: false })?.isFile() ?? false;
  }

  async save(item: SyncItem, staged: Staged): Promise<Saved> {
    const { courseId, sourceId, library, db, signal, dropText } = this.#options;
    const { sha256 } = staged;
    const { path, write, known } = await this.#place(item, sha256);
    const before = this.#sources.get(courseId, sourceId, item.key)?.rel_path;
    const sameContent = known?.sha256 === sha256;
    const links = before === undefined ? [] : (this.#known.get(before)?.links ?? []);
    // The new version went elsewhere and nothing else brings the old one.
    const leftBehind = before !== path && links.length === 1 ? before : undefined;

    // Not needed: gone before the next download, so that copies do not pile up.
    if (!write) await rm(staged.path, { force: true });
    // Before the new version is recorded: search must never show the old text for it.
    if (known && !sameContent) await dropText(path);
    if (leftBehind !== undefined) await dropText(leftBehind);

    const state = { courseId, sourceId, kind: item.type, externalKey: item.key } as const;
    // No `await` from here to the end.
    throwIfAborted(signal);
    if (write) {
      const target = library.resolveInCourse(courseId, path);
      mkdirSync(dirname(target), { recursive: true });
      if (!known) {
        this.#sync.put({ ...state, etagOrHash: placingNote(sha256), status: 'pending' });
      }
      // Again: the folder exists only now.
      renameSync(staged.path, library.resolveInCourse(courseId, path));
    }
    db.transaction(() => {
      if (!sameContent) {
        this.#files.upsert({ courseId, relPath: path, sha256, kind: item.kind });
      }
      if (item.type === 'moodle_link') {
        this.#materials.replaceDocument({
          courseId,
          kind: sameContent ? known.kind : item.kind,
          relPath: path,
          title: item.title,
          text: `${item.title}\n${item.url}`,
          sourceUrl: item.url,
          sha256,
          metadata: { type: 'link' },
        });
      }
      this.#sources.link({ courseId, sourceId, externalKey: item.key, relPath: path });
      this.#sync.put({
        ...state,
        etagOrHash: item.fingerprint,
        remoteModifiedAt: item.timeModified === null ? null : new Date(item.timeModified * 1000),
      });
      // Only the record: the file itself stays on the disk.
      if (leftBehind !== undefined) this.#files.delete(courseId, leftBehind);
    }).immediate();
    this.#remember(item.key, before, { path, sha256 });
    if (leftBehind !== undefined) this.#known.delete(leftBehind);

    if (sameContent && path !== before) return { path, outcome: 'duplicate' };
    if (before === undefined) return { path, outcome: 'added' };
    return { path, outcome: sameContent && !write ? 'unchanged' : 'updated' };
  }

  /** For looking only. Writing goes through `resolveInCourse`. */
  #at(relPath: string): string {
    return join(this.#courseDir, relPath);
  }

  #isMine = (key: string) => (link: LibraryFile['links'][number]) =>
    link.sourceId === this.#options.sourceId && link.externalKey === key;

  #remember(key: string, before: string | undefined, now: { path: string; sha256: string }): void {
    const isMine = this.#isMine(key);
    const old = before === undefined ? undefined : this.#known.get(before);
    if (old) {
      this.#known.set(old.path, { ...old, links: old.links.filter((link) => !isMine(link)) });
    }
    const links = this.#known.get(now.path)?.links ?? [];
    const mine = { sourceId: this.#options.sourceId, externalKey: key };
    this.#known.set(now.path, { ...now, links: [...links, mine] });
  }

  /** The file on the disk is what the database says, or is simply gone. */
  async #untouched(file: LibraryFile): Promise<boolean> {
    const path = this.#at(file.path);
    const state = onDisk(path);
    if (state !== 'file') return state !== 'other';
    return (await hashFile(path, this.#options.signal)) === file.sha256;
  }

  /** Where the content goes, and whether it has to be written there. */
  async #place(
    item: SyncItem,
    sha256: string,
  ): Promise<{ path: string; write: boolean; known: KnownFile }> {
    const { courseId, sourceId, signal } = this.#options;
    const isMine = this.#isMine(item.key);
    const files = [...this.#known.values()];
    for (const [index, file] of files.entries()) {
      const own = file.links.some(isMine);
      const same = file.sha256 === sha256;
      // Its own file is about to be replaced, or another one is about to stand for this content.
      if (own === same || (await this.#untouched(file))) continue;
      const now = own && onDisk(this.#at(file.path)) === 'file';
      // A crash came after the new version was in place and before it was recorded.
      if (now && (await hashFile(this.#at(file.path), signal)) === sha256) continue;
      // The student wrote into this copy: it stays as it is.
      files[index] = occupied(file.path);
    }
    const note = this.#sync.get({
      courseId,
      sourceId,
      kind: item.type,
      externalKey: item.key,
    })?.etag_or_hash;
    let { wanted } = item;
    for (;;) {
      const path = placeMaterial({ sourceId, externalKey: item.key, wanted, sha256 }, files);
      const known = this.#files.get(courseId, path);
      const state = onDisk(this.#at(path));
      if (state === 'no_folder') {
        if (wanted === item.flat) throw new LibraryPathError('a file is in place of a folder');
        wanted = item.flat;
        continue;
      }
      if (known) return { path, write: known.sha256 !== sha256 || state === 'missing', known };
      if (state === 'missing') return { path, write: true, known };
      if (state === 'file' && note === placingNote(sha256)) {
        // This file came with a sync that a crash cut off.
        if ((await hashFile(this.#at(path), signal)) === sha256)
          return { path, write: true, known };
      }
      const index = files.findIndex((file) => file.path === path);
      if (index === -1) files.push(occupied(path));
      else files[index] = occupied(path);
    }
  }
}
