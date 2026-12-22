import type { IsoTimestamp } from '@tutor/contracts';

/** Current time in the canonical DB format `YYYY-MM-DDTHH:MM:SS.SSSZ` (ADR 0007). */
export function nowIso(now: Date = new Date()): IsoTimestamp {
  return now.toISOString();
}
