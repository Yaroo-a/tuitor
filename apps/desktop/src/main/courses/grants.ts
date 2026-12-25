// One-time grants for paths the student picked or dropped (SHELL-10, ADR 0017). The renderer only
// ever holds the id and the file name; paths stay in this map, in main, until the app quits.
import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import type { SourceGrant } from '@tutor/contracts';

export type GrantKind = SourceGrant['kind'];

/** Grants of one pick or drop (`SourcePickResponse`). */
export const MAX_GRANTS_PER_CALL = 500;
/** Unused grants kept; the oldest go first. */
export const MAX_OPEN_GRANTS = 2000;

interface Grant {
  readonly kind: GrantKind;
  readonly path: string;
}

/** The real location (symlinks resolved) and what is there; `null` for anything unusable. */
function inspect(path: string): Grant | null {
  try {
    const real = realpathSync(path);
    const stats = statSync(real);
    if (stats.isDirectory()) return { kind: 'folder', path: real };
    return stats.isFile() ? { kind: 'files', path: real } : null;
  } catch {
    // Never rethrown: the message of a file system error quotes the path.
    return null;
  }
}

/** A name for a path that is never itself a path (a file system root has no name). */
export function pathLabel(path: string): string {
  const name = basename(path).replace(/[/\\]/g, '_').slice(0, 255);
  return name === '' ? '_' : name;
}

export class GrantStore {
  readonly #open = new Map<string, Grant>();

  /** Grants for the usable paths; with `only`, for paths of that kind. */
  issue(paths: readonly string[], only?: GrantKind): SourceGrant[] {
    const grants: SourceGrant[] = [];
    for (const path of paths) {
      if (grants.length === MAX_GRANTS_PER_CALL) break;
      const found = inspect(path);
      if (!found || (only !== undefined && found.kind !== only)) continue;
      const grantId = randomUUID();
      this.#open.set(grantId, found);
      grants.push({ grantId, kind: found.kind, label: pathLabel(found.path) });
    }
    for (const id of this.#open.keys()) {
      if (this.#open.size <= MAX_OPEN_GRANTS) break;
      this.#open.delete(id);
    }
    return grants;
  }

  /** The paths behind the grants, or `null` if any is unknown, used, repeated or of another kind. */
  peek(ids: readonly string[], kind: GrantKind): string[] | null {
    if (new Set(ids).size !== ids.length) return null;
    const paths: string[] = [];
    for (const id of ids) {
      const grant = this.#open.get(id);
      if (grant?.kind !== kind) return null;
      paths.push(grant.path);
    }
    return paths;
  }

  /** Ends the grants once what they were for is saved. */
  release(ids: readonly string[]): void {
    for (const id of ids) this.#open.delete(id);
  }
}
