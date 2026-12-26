import { toMaterialPath } from '@tutor/contracts';
import { LibraryPathError } from '../library.js';

/** The canonical `rel_path`; every write to the database goes through it. */
export function materialPath(raw: string): string {
  const path = toMaterialPath(raw);
  if (path === null) throw new LibraryPathError(`unsafe material path: ${JSON.stringify(raw)}`);
  return path;
}
