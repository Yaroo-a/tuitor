// Internal shared id format atoms reused across contract modules (not re-exported publicly).
// Extracting them here keeps regexes and error messages identical without altering JSON Schemas.
import { z } from 'zod';

/** Case-insensitive entity id (1–128 chars: letters, digits, `_.:-`). */
export const EntityId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'expected 1–128 chars: letters, digits, "_.:-"');

/** Short local id (1–32 chars: letters, digits, `_` or `-`). */
export const LocalId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,32}$/, 'expected 1–32 chars: letters, digits, "_" or "-"');

/** Lowercase slug id (1–128 chars: lowercase letters, digits, `_.:-`). */
export const SlugId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_.:-]{0,127}$/, 'expected 1–128 lowercase slug chars');
