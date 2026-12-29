import { MoodleError } from './errors.js';
import { safeFileName } from './file-name.js';
import type { ReadFunction, Reply } from './functions.js';
import {
  DEFAULT_MOODLE_LIMITS,
  MoodleTransport,
  type DownloadedFile,
  type FetchLike,
  type MoodleLimits,
} from './transport.js';

export interface MoodleClientOptions {
  /** `moodleUrl` of the config: https, may have a path. */
  readonly baseUrl: string;
  /** Mobile web service token. Kept in memory only; storing it is up to the caller. */
  readonly token: string;
  readonly limits?: Partial<MoodleLimits>;
  /** For tests. */
  readonly fetch?: FetchLike;
}

export interface CallOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface MoodleSite {
  readonly name: string;
  readonly release: string | null;
  readonly userId: number;
  /** `false`: the site lists files but does not let the token download them. */
  readonly canDownloadFiles: boolean;
}

/** Times are Unix seconds, as in Moodle; `null` when Moodle has none (it sends 0 or null). */
export interface MoodleCourse {
  /** The form of `moodleCourseId` in the config. */
  readonly id: string;
  readonly shortName: string;
  readonly fullName: string;
  readonly startsAt: number | null;
  readonly endsAt: number | null;
}

export interface MoodleFile {
  /**
   * Folder and name as in Moodle. Together with the module id it stays the same when the file
   * changes. Untrusted: a key, never a path.
   */
  readonly key: string;
  /** Changes with every revision of the file: do not use it as a key. Never has a token. */
  readonly url: string;
  /** As in Moodle, not safe as a path. `downloadFile` returns the name on disk. */
  readonly name: string;
  /** Folders inside the module, each a safe path segment. */
  readonly folders: readonly string[];
  /** `null` when unknown: Moodle sends 0 for pages it builds on request. */
  readonly size: number | null;
  readonly timeModified: number | null;
  readonly mimeType: string | null;
}

export interface MoodleLink {
  /** http or https, without a login or password. */
  readonly url: string;
  readonly name: string;
  readonly timeModified: number | null;
}

export interface MoodleModule {
  readonly id: number;
  /** `resource`, `folder`, `url`, `page`, `assign`… */
  readonly type: string;
  readonly name: string;
  /** Untrusted HTML, or an empty string. */
  readonly descriptionHtml: string;
  /** `false`: listed, but closed for the student for now. */
  readonly available: boolean;
  readonly files: readonly MoodleFile[];
  readonly links: readonly MoodleLink[];
}

export interface MoodleSection {
  readonly id: number;
  readonly name: string;
  /** Untrusted HTML, or an empty string. */
  readonly summaryHtml: string;
  readonly available: boolean;
  readonly modules: readonly MoodleModule[];
}

export interface MoodleAssignment {
  /** `MoodleModule.id`. */
  readonly moduleId: number;
  readonly name: string;
  /** `null` without a date. The cut-off date is not one. */
  readonly dueAt: number | null;
  /** Untrusted HTML; `null` while the task is closed for the student. */
  readonly taskHtml: string | null;
  /** Attachments and the pictures inside the text. */
  readonly files: readonly MoodleFile[];
}

export interface MoodleQuiz {
  /** `MoodleModule.id`. */
  readonly moduleId: number;
  readonly name: string;
  readonly closesAt: number | null;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  '#039': "'",
  nbsp: ' ',
};

/** Moodle sends names as HTML: `Supply &amp; demand`. The result is plain text, not safe HTML. */
function plainText(html: string): string {
  return html
    .replace(/<\/?[a-z][^<>]*>/gi, '')
    .replace(/&(#?\w+);/g, (whole, name: string) => ENTITIES[name] ?? whole)
    .trim();
}

const MAX_TIME = 253_402_300_799; // the end of year 9999

function unixTime(value: number | null | undefined): number | null {
  return Number.isInteger(value) && value! > 0 && value! <= MAX_TIME ? value! : null;
}

type Content = NonNullable<
  Reply<'core_course_get_contents'>[number]['modules'][number]['contents']
>[number];

function toFile(content: Omit<Content, 'type'>): MoodleFile | undefined {
  const url = URL.parse(content.fileurl ?? '');
  if (!url) return undefined;
  url.searchParams.delete('token');
  const { filesize } = content;
  return {
    key: `${content.filepath ?? '/'}${content.filename ?? ''}`,
    url: url.href,
    name: content.filename ?? '',
    folders: (content.filepath ?? '')
      .split('/')
      .filter((segment) => segment !== '')
      .map(safeFileName),
    size: Number.isSafeInteger(filesize) && filesize! > 0 ? filesize! : null,
    timeModified: unixTime(content.timemodified),
    mimeType: content.mimetype ?? null,
  };
}

function toLink(content: Content, moduleName: string): MoodleLink | undefined {
  const url = content.type === 'url' ? URL.parse(content.fileurl ?? '') : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.username !== '' || url.password !== '') {
    return undefined;
  }
  return {
    url: url.href,
    name: plainText(content.filename ?? '') || moduleName,
    timeModified: unixTime(content.timemodified),
  };
}

function checkedCourseId(courseId: string): string {
  if (!/^[1-9]\d{0,14}$/.test(courseId)) throw new MoodleError('invalid_options');
  return courseId;
}

const isDefined = <T>(value: T | undefined): value is T => value !== undefined;

/**
 * Read-only client of Moodle's mobile web services (QUESTIONS п.41). Every failure is a
 * `MoodleError`. Requests of one client run one after another: use one client per site.
 */
export class MoodleClient {
  readonly #transport: MoodleTransport;
  readonly #maxFileBytes: number;
  #userId: number | undefined;

  constructor(options: MoodleClientOptions) {
    const limits = { ...DEFAULT_MOODLE_LIMITS, ...options.limits };
    this.#maxFileBytes = limits.maxFileBytes;
    this.#transport = new MoodleTransport(
      options.baseUrl,
      options.token,
      limits,
      options.fetch ?? ((url, init) => fetch(url, init)),
    );
  }

  /** Checks the token: a dead one fails with `invalid_token`. */
  async getSite(options: CallOptions = {}): Promise<MoodleSite> {
    const info = await this.#call('core_webservice_get_site_info', {}, options.signal);
    this.#userId = info.userid;
    return {
      name: plainText(info.sitename ?? ''),
      release: info.release ?? null,
      userId: info.userid,
      canDownloadFiles: info.downloadfiles ?? false,
    };
  }

  /** Courses the student is enrolled in. */
  async listCourses(options: CallOptions = {}): Promise<MoodleCourse[]> {
    const userid = this.#userId ?? (await this.getSite(options)).userId;
    const courses = await this.#call(
      'core_enrol_get_users_courses',
      { userid: String(userid) },
      options.signal,
    );
    return courses.map((course) => ({
      id: String(course.id),
      shortName: plainText(course.shortname ?? ''),
      fullName: plainText(course.fullname),
      startsAt: unixTime(course.startdate),
      endsAt: unixTime(course.enddate),
    }));
  }

  /** Sections and modules of a course with their files and links, in the order of the course. */
  async getCourseContents(courseId: string, options: CallOptions = {}): Promise<MoodleSection[]> {
    const sections = await this.#call(
      'core_course_get_contents',
      { courseid: checkedCourseId(courseId) },
      options.signal,
    );
    return sections.map((section) => ({
      id: section.id,
      name: plainText(section.name),
      summaryHtml: section.summary ?? '',
      available: section.uservisible ?? true,
      modules: section.modules.map((module) => {
        const name = plainText(module.name);
        const contents = module.contents ?? [];
        return {
          id: module.id,
          type: module.modname,
          name,
          descriptionHtml: module.description ?? '',
          available: module.uservisible ?? true,
          files: contents
            .filter(({ type }) => type === 'file')
            .map(toFile)
            .filter(isDefined),
          links: contents.map((content) => toLink(content, name)).filter(isDefined),
        };
      }),
    }));
  }

  /** `null` when Moodle does not answer for this course. Those the student cannot see are left out. */
  async getAssignments(
    courseId: string,
    options: CallOptions = {},
  ): Promise<MoodleAssignment[] | null> {
    const { courses } = await this.#call(
      'mod_assign_get_assignments',
      { 'courseids[0]': checkedCourseId(courseId) },
      options.signal,
    );
    const course = courses.find(({ id }) => String(id) === courseId);
    if (!course) return null;
    return course.assignments.map((assignment) => ({
      moduleId: assignment.cmid,
      name: plainText(assignment.name),
      dueAt: unixTime(assignment.duedate),
      taskHtml: assignment.intro ?? null,
      files: [
        ...(assignment.introattachments ?? []).map(toFile),
        // A name of its own: a picture may be called the same as an attachment.
        ...(assignment.introfiles ?? []).map((file) => {
          const picture = toFile(file);
          return picture && { ...picture, key: `text:${picture.key}` };
        }),
      ].filter(isDefined),
    }));
  }

  /** `null` when Moodle does not answer for this course. */
  async getQuizzes(courseId: string, options: CallOptions = {}): Promise<MoodleQuiz[] | null> {
    const { quizzes, warnings } = await this.#call(
      'mod_quiz_get_quizzes_by_courses',
      { 'courseids[0]': checkedCourseId(courseId) },
      options.signal,
    );
    if (warnings?.some(({ item }) => item === 'course')) return null;
    return quizzes.map((quiz) => ({
      moduleId: quiz.coursemodule,
      name: plainText(quiz.name),
      closesAt: unixTime(quiz.timeclose),
    }));
  }

  /**
   * Downloads a file into an existing `directory` (absolute path) as `safeFileName(name)`. A file
   * already there under that name is replaced, and only once the new one is complete. Two files of
   * a course may share a name: keeping them apart is up to the caller.
   */
  async downloadFile(
    file: Pick<MoodleFile, 'url' | 'name' | 'size' | 'mimeType'>,
    directory: string,
    options: CallOptions = {},
  ): Promise<DownloadedFile> {
    if (file.size !== null && file.size > this.#maxFileBytes) throw new MoodleError('too_large');
    const { signal } = options;
    const acceptHtml =
      file.mimeType === null || /html/i.test(file.mimeType) || /\.html?$/i.test(file.name);
    return this.#orDeadToken(signal, () =>
      this.#transport.download(file.url, directory, safeFileName(file.name), {
        acceptHtml,
        signal,
      }),
    );
  }

  #call<F extends ReadFunction>(
    name: F,
    params: Readonly<Record<string, string>>,
    signal: AbortSignal | undefined,
  ): Promise<Reply<F>> {
    return this.#orDeadToken(signal, () => this.#transport.call(name, params, signal));
  }

  /**
   * An expired token first gives `accessexception`, the same as "no rights"; Moodle deletes it at
   * that moment, and the next call gives `invalidtoken`. So one more call tells the two apart. When
   * even the site info is denied, the mobile service itself is switched off.
   */
  async #orDeadToken<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof MoodleError) || error.serverCode !== 'accessexception') throw error;
      try {
        await this.#transport.call('core_webservice_get_site_info', {}, signal);
      } catch (probe) {
        if (
          probe instanceof MoodleError &&
          (probe.code === 'invalid_token' || probe.code === 'cancelled')
        ) {
          throw probe;
        }
        if (probe instanceof MoodleError && probe.serverCode === 'accessexception') {
          throw new MoodleError('services_disabled', { serverCode: probe.serverCode });
        }
      }
      throw error;
    }
  }
}
