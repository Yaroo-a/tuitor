// Files of one lesson board (SHELL-18, ADR 0026): `<lesson>.board.json`, the copy before it and
// files the board refused. Knows nothing about lessons, pages or what the text means.
//
// A write never leaves the lesson without a readable copy: the new text is complete on disk before
// it takes the place of the old one, which is copied, not moved.
import { constants } from 'node:fs';
import { copyFile, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { BoardCopy } from '@tutor/contracts';

/** The file system calls that can fail; replaced in tests. */
export const diskOps = { copyFile, open, readFile, rename, rm, stat };
export type DiskOps = typeof diskOps;

export interface BoardCopies {
  readonly current: boolean;
  readonly previous: boolean;
}

export type BoardRead =
  { readonly state: 'loaded'; readonly json: string } | { readonly state: 'damaged' | 'too_large' };

export const boardFileName = (lessonId: string): string => `${lessonId}.board.json`;

const isMissing = (error: unknown): boolean => {
  const { code } = error as NodeJS.ErrnoException;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

export class BoardFiles {
  readonly #current: string;
  readonly #previous: string;
  readonly #ops: DiskOps;

  constructor(
    readonly dir: string,
    private readonly lessonId: string,
    ops: DiskOps = diskOps,
  ) {
    this.#current = join(dir, boardFileName(lessonId));
    this.#previous = join(dir, `${lessonId}.board.previous.json`);
    this.#ops = ops;
  }

  /** Throws when the disk does not answer: "no file" would be a guess. */
  async copies(): Promise<BoardCopies> {
    const [current, previous] = await Promise.all([
      this.#exists(this.#current),
      this.#exists(this.#previous),
    ]);
    return { current, previous };
  }

  /** Throws when the disk refuses. A copy that is not there is `damaged`: ask `copies` first. */
  async read(copy: BoardCopy, maxChars: number): Promise<BoardRead> {
    const file = copy === 'current' ? this.#current : this.#previous;
    let bytes: Buffer;
    try {
      // UTF-8 takes at most 3 bytes for one UTF-16 code unit.
      if ((await this.#ops.stat(file)).size > maxChars * 3) return { state: 'too_large' };
      bytes = await this.#ops.readFile(file);
    } catch (error) {
      if (isMissing(error)) return { state: 'damaged' };
      throw error;
    }
    let json: string;
    try {
      json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return { state: 'damaged' };
    }
    if (json.length === 0) return { state: 'damaged' };
    return json.length > maxChars ? { state: 'too_large' } : { state: 'loaded', json };
  }

  /**
   * Makes `json` the current copy. The one before it becomes the previous copy, or with
   * `keepRefused` goes aside, so that it does not replace the good previous copy. After an error
   * the current copy is the one from before.
   */
  async write(json: string, options: { readonly keepRefused: boolean }): Promise<void> {
    const next = `${this.#current}.tmp`;
    const nextPrevious = `${this.#previous}.tmp`;
    let aside: string | null = null;
    try {
      // A leftover goes first: `w` would write through a link that lies in its place.
      await this.#ops.rm(next, { force: true });
      const file = await this.#ops.open(next, 'wx', 0o600);
      try {
        await file.writeFile(json, 'utf8');
        await file.sync();
      } finally {
        await file.close();
      }
      if (await this.#exists(this.#current)) {
        if (options.keepRefused) {
          const name = await this.#freeRefusedName();
          await this.#ops.rename(this.#current, name);
          aside = name;
        } else {
          await this.#ops.rm(nextPrevious, { force: true });
          await this.#ops.copyFile(
            this.#current,
            nextPrevious,
            constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
          );
          await this.#sync(nextPrevious);
          await this.#ops.rename(nextPrevious, this.#previous);
        }
      }
      await this.#ops.rename(next, this.#current);
    } catch (error) {
      if (aside !== null) await this.#ops.rename(aside, this.#current).catch(() => undefined);
      for (const file of [next, nextPrevious]) {
        await this.#ops.rm(file, { force: true }).catch(() => undefined);
      }
      throw error;
    }
    // The names are on disk only with the directory. Windows cannot open one; the save is done.
    await this.#sync(dirname(this.#current), 'r').catch(() => undefined);
  }

  async #freeRefusedName(): Promise<string> {
    for (let n = 1; ; n++) {
      const name = join(this.dir, `${this.lessonId}.board.refused-${n}.json`);
      if (!(await this.#exists(name))) return name;
    }
  }

  async #sync(path: string, flags = 'r+'): Promise<void> {
    const handle = await this.#ops.open(path, flags);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async #exists(file: string): Promise<boolean> {
    try {
      await this.#ops.stat(file);
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }
}
