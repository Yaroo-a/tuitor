// Puts finished files into the course library and records them. A file goes in with one rename and
// its rows with one transaction, in one synchronous step: an abort falls before or after it. A
// crash between the two leaves a complete file that the next sync recognizes by a note made before.
// A file the database does not know may be the student's: with the content of Moodle it stands for
// the Moodle file, and it is never replaced.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, lstatSync, mkdirSync, renameSync, statSync, type Stats } from 'node:fs';
import { lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { placeMaterial, toMaterialPath, type LibraryFile } from '@tutor/contracts';
import {
  LibraryPathError,
  MaterialFileRepository,
  MaterialRepository,
  MaterialSourceRepository,
  isProtection,
  protection,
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
  /** `false`: the content was on the disk already. */
  readonly written: boolean;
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
/** Where this source puts its files. */
const SECTIONS = ['slides', 'assignments'];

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

interface Place {
  readonly path: string;
  readonly write: boolean;
  readonly known: KnownFile;
  /** The file was there before this source brought it. */
  readonly found?: boolean;
}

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
  /** Files the database does not know, by size. Read once, when first needed. */
  #strangers: Map<number, string[]> | undefined;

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
    for (const section of SECTIONS) library.resolveInCourse(courseId, section);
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
    const { path, write, known, found } = await this.#place(item, staged);
    const before = this.#sources.get(courseId, sourceId, item.key)?.rel_path;
    const sameContent = known?.sha256 === sha256;
    // The new version went elsewhere and nothing else brings the old one.
    const leftBehind = before !== path && this.#isLast(before, item.key) ? before : undefined;
    const old = leftBehind === undefined ? undefined : this.#files.get(courseId, leftBehind);
    // With the student's changes in it, the old file is a material of its own.
    const changed = old && (await this.#changedBy(old));

    // Not needed: gone before the next download, so that copies do not pile up.
    if (!write) await rm(staged.path, { force: true });
    // Before the new version is recorded: search must never show the old text for it.
    if (known && !sameContent) await dropText(path);
    // The text of the copy itself is read at the end of the sync.
    if (old && changed !== old.sha256) await dropText(old.rel_path);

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
      if (found && !known) this.#files.protect(courseId, path);
      if (!known && before !== undefined && before !== path) {
        this.#files.copyChoices(courseId, before, path);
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
      if (old && changed !== undefined) {
        this.#files.upsert({ courseId, relPath: old.rel_path, sha256: changed, kind: old.kind });
        this.#files.protect(courseId, old.rel_path, true);
      } else if (leftBehind !== undefined) {
        // Only the record: the file itself stays on the disk.
        this.#files.delete(courseId, leftBehind);
      }
    }).immediate();
    this.#remember(item.key, before, { path, sha256 });
    if (found) this.#protect(path, sha256);
    if (leftBehind !== undefined) this.#known.delete(leftBehind);
    if (old && changed !== undefined) this.#protect(old.rel_path, changed);

    if (sameContent && path !== before) return { path, outcome: 'duplicate', written: write };
    if (before === undefined) return { path, outcome: 'added', written: write };
    return { path, outcome: sameContent && !write ? 'unchanged' : 'updated', written: write };
  }

  /** For looking only. Writing goes through `resolveInCourse`. */
  #at(relPath: string): string {
    return join(this.#courseDir, relPath);
  }

  #isMine = (key: string) => (link: LibraryFile['links'][number]) =>
    link.sourceId === this.#options.sourceId && link.externalKey === key;

  /** Nothing but this item brings the file. */
  #isLast(path: string | undefined, key: string): boolean {
    const isMine = this.#isMine(key);
    const links = path === undefined ? [] : (this.#known.get(path)?.links ?? []);
    return links.some(isMine) && links.every((link) => isMine(link) || isProtection(link));
  }

  /** As `libraryFiles` will show it from the next sync on. */
  #protect(path: string, sha256: string): void {
    const links = this.#known.get(path)?.links ?? [];
    if (links.some(isProtection)) return;
    this.#known.set(path, { path, sha256, links: [...links, protection(path)] });
  }

  /**
   * What the file holds now, when the student changed it; `undefined` when it is as it came or is
   * gone. A link the student put in its place is not followed, and a file may be unreadable: both
   * keep the content on record.
   */
  async #changedBy(file: NonNullable<KnownFile>): Promise<string | undefined> {
    const path = this.#at(file.rel_path);
    const state = onDisk(path);
    if (state === 'other') return file.sha256;
    if (state !== 'file') return undefined;
    const now = await this.#hash(file.rel_path);
    if (now === undefined) return file.sha256;
    // A copy with notes stays one, even after Moodle had the very same content for a while.
    const isCopy = this.#files.isChangedCopy(this.#options.courseId, file.rel_path);
    return now === file.sha256 && !isCopy ? undefined : now;
  }

  /** `undefined` when the file cannot be read. */
  async #hash(path: string): Promise<string | undefined> {
    const { signal } = this.#options;
    const hash = await hashFile(this.#at(path), signal).catch(() => undefined);
    throwIfAborted(signal);
    return hash;
  }

  /** A file with this content that the database does not know, as after the database was lost. */
  async #stranger(sha256: string, size: number): Promise<string | undefined> {
    const { signal } = this.#options;
    throwIfAborted(signal);
    if (!this.#strangers) {
      const strangers = new Map<number, string[]>();
      const folders = [...SECTIONS];
      for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
        // One folder at a time: what cannot be read is passed over, and an abort comes through.
        const entries = await readdir(this.#at(folder), { withFileTypes: true }).catch(() => []);
        throwIfAborted(signal);
        for (const entry of entries) {
          throwIfAborted(signal);
          const path = `${folder}/${entry.name}`;
          // A link (a junction on Windows too) is neither: it may lead out or back to itself.
          if (entry.isDirectory()) folders.push(path);
          if (!entry.isFile()) continue;
          // Another spelling of the name could not be recorded.
          if (this.#known.has(path) || toMaterialPath(path) !== path) continue;
          const bytes = (await lstat(this.#at(path)).catch(() => undefined))?.size;
          if (bytes === undefined) continue;
          const sameSize = strangers.get(bytes);
          if (sameSize) sameSize.push(path);
          else strangers.set(bytes, [path]);
        }
      }
      this.#strangers = strangers;
    }
    for (const path of this.#strangers.get(size) ?? []) {
      if (this.#known.has(path) || onDisk(this.#at(path)) !== 'file') continue;
      if ((await this.#hash(path)) === sha256) return path;
    }
    return undefined;
  }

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
    return (await this.#hash(file.path)) === file.sha256;
  }

  /** Where the content goes, and whether it has to be written there. */
  async #place(item: SyncItem, { path: staged, sha256 }: Staged): Promise<Place> {
    const { courseId, sourceId } = this.#options;
    const isMine = this.#isMine(item.key);
    const files = [...this.#known.values()];
    for (const [index, file] of files.entries()) {
      const own = file.links.some(isMine);
      const same = file.sha256 === sha256;
      // Its own file is about to be replaced, or another one is about to stand for this content.
      if (own === same || (await this.#untouched(file))) continue;
      const now = own && onDisk(this.#at(file.path)) === 'file';
      // A crash came after the new version was in place and before it was recorded.
      if (now && (await this.#hash(file.path)) === sha256) continue;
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
      if (state === 'file' && (await this.#hash(path)) === sha256) {
        // With the note, it came with a sync that a crash cut off.
        const mine = note === placingNote(sha256);
        return { path, write: mine, known, found: !mine };
      }
      if (state === 'missing') {
        const found = await this.#stranger(sha256, (await lstat(staged)).size);
        if (found === undefined) return { path, write: true, known };
        return { path: found, write: false, known: undefined, found: true };
      }
      const index = files.findIndex((file) => file.path === path);
      if (index === -1) files.push(occupied(path));
      else files[index] = occupied(path);
    }
  }
}
