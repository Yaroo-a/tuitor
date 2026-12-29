// What a Moodle course holds, as a flat list of things to keep in the library. Pure: no network,
// no disk. Every name here comes from Moodle and is untrusted.
import { createHash } from 'node:crypto';
import { toMaterialPath, type MaterialKind } from '@tutor/contracts';
import type {
  MoodleAssignment,
  MoodleFile,
  MoodleLink,
  MoodleModule,
  MoodleSection,
} from './client.js';
import { safeFileName } from './file-name.js';
import { htmlLinks } from './html-links.js';
import { cleanName, hasSecret } from './secrets.js';
import { cleanLink, isInside } from './link-url.js';
import { taskText } from './task-text.js';

interface ItemBase {
  /** Stable for the same thing in Moodle, whatever its version. Unique within the course. */
  readonly key: string;
  readonly kind: MaterialKind;
  /** Library path it asks for. */
  readonly wanted: string;
  /** The same without folders, for when a folder cannot be made. */
  readonly flat: string;
  /** Changes when the thing changes. */
  readonly fingerprint: string;
  /** Unix seconds. */
  readonly timeModified: number | null;
}

export interface FileItem extends ItemBase {
  readonly type: 'moodle_file';
  readonly file: MoodleFile;
}

export interface LinkItem extends ItemBase {
  readonly type: 'moodle_link';
  readonly url: string;
  readonly title: string;
}

/** The task itself, as a note. */
export interface TaskItem extends ItemBase {
  readonly type: 'moodle_assignment';
  readonly title: string;
  readonly text: string;
}

export type SyncItem = FileItem | LinkItem | TaskItem;

export interface CourseModule extends MoodleModule {
  /** Untrusted HTML of an assignment. */
  readonly taskHtml?: string;
}
export interface CourseSection extends MoodleSection {
  readonly modules: readonly CourseModule[];
}

export interface CourseItems {
  readonly items: readonly SyncItem[];
  /** Listed in Moodle, but not something the library keeps. Names for the report. */
  readonly unsupported: readonly string[];
  /** Links that differed from another one only in what was cut out of them. */
  readonly merged: readonly string[];
  /** Keys of everything listed, `unsupported` too. */
  readonly keys: ReadonlySet<string>;
  /** Modules that are listed but closed for now: their files are not gone. */
  readonly closedModules: ReadonlySet<string>;
}

const MAX_KEY_CHARS = 1000;
/** Of a course, from its texts. Each becomes a file. */
const MAX_TEXT_LINKS = 1000;
const SLIDES_RE = /\.(?:pdf|pptx?|pptm|ppsx?|odp)$/i;
// The app reads subtitles, never sound or picture, and these are the largest files of a course.
const MEDIA_RE = /\.(?:mp4|m4v|mov|avi|mkv|webm|wmv|mpe?g|mp3|m4a|wav|ogg|oga|ogv|flac|aac)$/i;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The module part of a key: module ids are unique in a Moodle site. A section is `section-<id>`. */
export const moduleOfKey = (key: string): string => key.slice(0, key.indexOf('/'));

function itemKey(moduleId: number | string, rest: string, taken: ReadonlySet<string>): string {
  // As SQLite gives it back: no NUL, no broken characters.
  const clean = `${moduleId}/${rest}`
    .replaceAll('\0', '')
    .replace(/\p{Cs}/gu, '\ufffd')
    .normalize('NFC');
  const base =
    clean.length > MAX_KEY_CHARS || hasSecret(clean)
      ? `${moduleId}/sha256:${sha256(clean)}`
      : clean;
  let key = base;
  for (let n = 2; taken.has(key); n += 1) key = `${base}#${n}`;
  return key;
}

function fileFingerprint(file: MoodleFile): string {
  const version = `${file.timeModified ?? '?'}-${file.size ?? '?'}`;
  // Without a date only the revision inside the address tells the versions apart.
  return file.timeModified === null ? `${version}-${sha256(file.url).slice(0, 16)}` : version;
}

/** A module or file as it is, unless its names have a secret in them. */
function withoutSecretNames(module: CourseModule): CourseModule {
  const plain = `${module.type} ${module.id}`;
  return {
    ...module,
    name: hasSecret(module.name) ? plain : module.name,
    files: module.files.map((file) => ({
      ...file,
      name: hasSecret(file.name) ? `${plain}${/\.\w{1,8}$/.exec(file.name)?.[0] ?? ''}` : file.name,
      folders: file.folders.map((folder) => (hasSecret(folder) ? plain : folder)),
    })),
  };
}

/** Library folders and name of a file, before they are checked as a path. */
function fileSegments(module: MoodleModule, file: MoodleFile): string[] {
  const name = safeFileName(file.name);
  if (module.type === 'page' && file.folders.length === 0 && /^index\.html?$/i.test(name)) {
    // Every page of Moodle is an `index.html`.
    return [safeFileName(`${module.name}.html`)];
  }
  const alone = module.type === 'resource' && module.files.length === 1;
  return alone ? [name] : [safeFileName(module.name), ...file.folders, name];
}

function placed(section: string, segments: readonly string[]): { wanted: string; flat: string } {
  // `safeFileName` leaves at most 200 bytes, so the flat path always fits.
  const flat = toMaterialPath(`${section}/${segments.at(-1)!}`)!;
  return { wanted: toMaterialPath([section, ...segments].join('/')) ?? flat, flat };
}

function fileItem(module: MoodleModule, file: MoodleFile, key: string): FileItem {
  const assignment = module.type === 'assign';
  const slides = SLIDES_RE.test(file.name);
  return {
    type: 'moodle_file',
    key,
    kind: assignment ? 'assignment' : slides ? 'slide' : 'other',
    ...placed(assignment ? 'assignments' : 'slides', fileSegments(module, file)),
    fingerprint: fileFingerprint(file),
    timeModified: file.timeModified,
    file,
  };
}

async function taskItem(
  module: CourseModule,
  key: string,
  pause: () => Promise<void>,
): Promise<TaskItem | undefined> {
  const title = cleanName(module.name, `${module.type} ${module.id}`);
  const text = await taskText(module.taskHtml ?? '', pause);
  if (text === '') return undefined;
  return {
    type: 'moodle_assignment',
    key,
    kind: 'assignment',
    ...placed('assignments', [safeFileName(title), safeFileName(`${title}.md`)]),
    fingerprint: sha256(`${title}\n${text}`),
    timeModified: null,
    title,
    text,
  };
}

/**
 * The course with what only the list of assignments knows: the task and its files. One that is not
 * in the list, or is closed, counts as closed for now: what the library has of it is not gone.
 */
export function withAssignments(
  sections: readonly MoodleSection[],
  assignments: readonly MoodleAssignment[],
): CourseSection[] {
  const byModule = new Map(assignments.map((assignment) => [assignment.moduleId, assignment]));
  return sections.map((section) => ({
    ...section,
    modules: section.modules.map((module): CourseModule => {
      if (module.type !== 'assign') return module;
      const assignment = byModule.get(module.id);
      if (!assignment || assignment.taskHtml === null) return { ...module, available: false };
      const listed = new Set(module.files.map((file) => file.key));
      return {
        ...module,
        descriptionHtml: assignment.taskHtml,
        taskHtml: assignment.taskHtml,
        files: [...module.files, ...assignment.files.filter((file) => !listed.has(file.key))],
      };
    }),
  }));
}

function linkItem(link: MoodleLink, url: string, key: string): LinkItem {
  const name = cleanName(link.name, new URL(url).hostname);
  return {
    type: 'moodle_link',
    key,
    kind: 'other',
    ...placed('slides', [safeFileName(`${name}.url`)]),
    fingerprint: sha256(`${url}\n${name}`),
    timeModified: link.timeModified,
    url,
    title: name,
  };
}

/** Where a text of the course stands. */
interface CourseText {
  /** The module part of its keys. */
  readonly owner: string;
  /** Folder and, for a link without a text of its own, title. */
  readonly name: string;
  readonly html: string;
}

function* courseTexts(sections: readonly CourseSection[]): Generator<CourseText, void> {
  for (const section of sections) {
    const sectionName = cleanName(section.name, `section ${section.id}`);
    yield { owner: `section-${section.id}`, name: sectionName, html: section.summaryHtml };
    for (const { id, type, name, descriptionHtml: html } of section.modules) {
      // The name of a label is the beginning of its own text.
      const own = type === 'label' ? sectionName : cleanName(name, `${type} ${id}`);
      yield { owner: String(id), name: own, html };
    }
  }
}

const textLinkName = (text: CourseText, url: string, title: string): string =>
  cleanName(title, `${text.name} (${new URL(url).hostname})`.trim());

const textLinkSegments = (text: CourseText, url: string, title: string): string[] => [
  safeFileName(text.name),
  safeFileName(`${textLinkName(text, url, title)}.url`),
];

function textLinkItem(text: CourseText, url: string, title: string, key: string): LinkItem {
  const name = textLinkName(text, url, title);
  return {
    type: 'moodle_link',
    key,
    kind: 'other',
    ...placed('slides', textLinkSegments(text, url, title)),
    fingerprint: sha256(`${url}\n${name}`),
    timeModified: null,
    url,
    title: name,
  };
}

/** `pause` is awaited between the modules and files of a course. */
export async function courseItems(
  sections: readonly CourseSection[],
  moodleUrl: string,
  pause: () => Promise<void>,
): Promise<CourseItems> {
  const items: SyncItem[] = [];
  const unsupported: string[] = [];
  const merged: string[] = [];
  const keys = new Set<string>();
  const closedModules = new Set<string>();
  /** Pages that have a link, each with the addresses that led to it before they were cleaned. */
  const pages = new Map<string, Set<string>>();
  for (const section of sections) {
    if (!section.available) closedModules.add(`section-${section.id}`);
    for (const raw of section.modules) {
      await pause();
      const module = withoutSecretNames(raw);
      if (!section.available || !module.available) closedModules.add(String(module.id));
      if (module.taskHtml !== undefined) {
        const key = itemKey(module.id, 'task', keys);
        const task = await taskItem(module, key, pause);
        if (task) {
          items.push(task);
          keys.add(key);
        }
      }
      for (const file of module.files) {
        await pause();
        const key = itemKey(module.id, file.key.replace(/^\/+/, ''), keys);
        keys.add(key);
        if (/^(?:audio|video)\//i.test(file.mimeType ?? '') || MEDIA_RE.test(file.name)) {
          unsupported.push(fileSegments(module, file).join('/'));
        } else {
          items.push(fileItem(module, file, key));
        }
      }
      module.links.forEach((link, index) => {
        const key = itemKey(module.id, `link:${index}`, keys);
        keys.add(key);
        const clean = cleanLink(link.url);
        if (clean) {
          items.push(linkItem(link, clean.url, key));
          const uncut = pages.get(clean.page) ?? new Set();
          pages.set(clean.page, uncut.add(clean.uncutPage));
        } else unsupported.push(safeFileName(cleanName(link.name, `link ${module.id}`)));
      });
    }
  }
  let taken = 0;
  // After all modules: a link that has its own module is not taken from a text as well.
  for (const text of courseTexts(sections)) {
    for (const link of htmlLinks(text.html)) {
      await pause();
      const clean = link && cleanLink(link.href);
      if (!clean || isInside(clean.url, moodleUrl)) continue;
      const { url, page, uncutPage } = clean;
      const uncut = pages.get(page);
      if (uncut) {
        if (!uncut.has(uncutPage)) {
          uncut.add(uncutPage);
          merged.push(textLinkSegments(text, url, link.title).join('/'));
        }
        continue;
      }
      pages.set(page, new Set([uncutPage]));
      const key = itemKey(text.owner, `text:${sha256(page).slice(0, 32)}`, keys);
      keys.add(key);
      taken += 1;
      // The key above still says that Moodle has it.
      if (taken <= MAX_TEXT_LINKS) items.push(textLinkItem(text, url, link.title, key));
    }
  }
  if (taken > MAX_TEXT_LINKS) unsupported.push(`+${taken - MAX_TEXT_LINKS} links`);
  return { items, unsupported, merged, keys, closedModules };
}
