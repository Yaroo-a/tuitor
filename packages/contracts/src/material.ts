// Shared material enums used by both MCP tools (`mcp.ts`) and SQLite row schemas (`db/rows.ts`).
import { z } from 'zod';

/** Kind of course material stored in SQLite and searchable via `search_materials`. */
export const MaterialKind = z.enum([
  'slide',
  'transcript',
  'assignment',
  'note',
  'syllabus',
  'other',
]);
export type MaterialKind = z.infer<typeof MaterialKind>;
