// What a Mermaid text means, read from Mermaid's own parser before anything is drawn (BOARD-11).
// Parsing loads nothing; drawing would fetch a picture as soon as its element is created.
import mermaid from 'mermaid';
import { isBoardApiError } from '../errors';
import { MAX_MERMAID_EDGES, mermaidError } from './source';

interface GanttDb {
  getDateFormat(): string;
  getTasks(): readonly {
    readonly id?: string;
    readonly raw?: {
      readonly startTime?: { readonly startData?: string };
      readonly endTime?: { readonly data?: string };
    };
  }[];
}
interface FlowDb {
  getVertices(): ReadonlyMap<string, { readonly img?: string; readonly icon?: string }>;
}
interface SequenceDb {
  getActors(): ReadonlyMap<string, { readonly links?: object; readonly properties?: object }>;
}

const relativeDate = () =>
  mermaidError(
    'relative_date',
    'give the first Gantt task a start date and refer only to tasks that exist.',
  );
const external = () => mermaidError('external', 'links, pictures, icons and HTML are not allowed.');

/** Statements that hang links and pictures on an actor; `details` reads them from our page. */
const ACTOR_EXTRAS = /(?:^|[;\n])\s*(?:links?|properties|details)\b/i;

/** A link on a node or a task, also a relative one. */
const CLICK = /(?:^|[;\n])\s*click\b/i;
const CLICKABLE = /^(?:flowchart|gantt|state)/;

const isEmpty = (value: object | undefined) => !value || Object.keys(value).length === 0;

/** Throws a typed error if the text does not parse or must not be drawn. */
export async function inspectMermaid(code: string, type: string): Promise<void> {
  if (type === 'sequence' && ACTOR_EXTRAS.test(code)) throw external();
  if (CLICKABLE.test(type) && CLICK.test(code)) throw external();
  let db: unknown;
  try {
    db = (await mermaid.mermaidAPI.getDiagramFromText(code)).db;
    // Mermaid works out the dates of the tasks only now.
    if (type === 'gantt') checkGantt(db as GanttDb);
  } catch (error) {
    if (isBoardApiError(error)) throw error;
    // Mermaid reads the end of a task before the first one.
    throw type === 'gantt' && error instanceof TypeError ? relativeDate() : syntaxError(error);
  }
  if (type.startsWith('flowchart')) {
    for (const { img, icon } of (db as FlowDb).getVertices().values()) {
      if (img !== undefined || icon !== undefined) throw external();
    }
  }
  if (type === 'sequence') {
    for (const { links, properties } of (db as SequenceDb).getActors().values()) {
      if (!isEmpty(links) || !isEmpty(properties)) throw external();
    }
  }
}

/** Mermaid takes the missing parts of a date from the clock, e.g. the year for `MM-DD`. */
export function isFullDateFormat(format: string): boolean {
  const tokens = format.replace(/\[[^\]]*\]/g, '').trim();
  if (tokens === '') return true; // The default, YYYY-MM-DD.
  return /^x$/i.test(tokens) || (/YY/.test(tokens) && /M/.test(tokens) && /D/.test(tokens));
}

/** The same text has to give the same picture on any day. */
function checkGantt(db: GanttDb): void {
  if (!isFullDateFormat(db.getDateFormat())) {
    throw mermaidError(
      'relative_date',
      'dateFormat needs a year, a month and a day, for example YYYY-MM-DD.',
    );
  }
  const tasks = db.getTasks();
  const ids = new Set(tasks.map((t) => t.id));
  // Without a date of its own a task starts "today".
  const dangling = (ref: string | undefined) => {
    const list = /^(?:after|until)\s+(.+)$/.exec(ref?.trim() ?? '')?.[1];
    return list !== undefined && !list.split(/\s+/).some((id) => ids.has(id));
  };
  const relative = tasks.some(
    ({ raw }) => dangling(raw?.startTime?.startData) || dangling(raw?.endTime?.data),
  );
  if (relative) throw relativeDate();
}

/** Line of a parse error; the parser's own words quote the text and are not passed on. */
export function syntaxError(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  if (text.startsWith('Invalid date')) {
    return mermaidError('syntax', 'a date does not match dateFormat.');
  }
  if (text.startsWith('Edge limit')) {
    return mermaidError('too_large', `more than ${MAX_MERMAID_EDGES} arrows; split the diagram.`);
  }
  const found = /line\s*:?\s*(\d+)/i.exec(text)?.[1];
  const line = found === undefined ? undefined : Number(found);
  return mermaidError(
    'syntax',
    line === undefined ? 'the text does not parse.' : `the text does not parse near line ${line}.`,
    line === undefined ? {} : { line },
  );
}
