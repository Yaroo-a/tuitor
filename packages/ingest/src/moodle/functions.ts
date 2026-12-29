// The closed list of web service functions this package can call, with the part of each reply it
// uses. All of them only read. Unknown fields are dropped, so a newer Moodle does not break sync.
// Shapes: `*_returns()` in Moodle's externallib.php; required fields may still be null there.
import { z } from 'zod';

const id = z.int().min(0);
const flag = z.union([z.boolean(), z.number()]).transform(Boolean);
const text = z.string().nullish();
const count = z.number().nullish();

const SiteInfo = z.object({
  sitename: text,
  userid: z.int().min(1),
  release: text,
  downloadfiles: flag.nullish(),
});

const Course = z.object({
  id,
  shortname: text,
  fullname: z.string(),
  startdate: count,
  enddate: count,
});

const Content = z.object({
  type: z.string(),
  filename: text,
  filepath: text,
  filesize: count,
  fileurl: text,
  timemodified: count,
  mimetype: text,
});

/** A file of `external_files`, as inside an assignment. */
const AttachedFile = Content.omit({ type: true });

const Module = z.object({
  id,
  name: z.string(),
  modname: z.string(),
  description: text,
  uservisible: flag.nullish(),
  contents: z.array(Content).nullish(),
});

const Section = z.object({
  id,
  name: z.string(),
  summary: text,
  uservisible: flag.nullish(),
  modules: z.array(Module),
});

/** `item: 'course'`: the whole course was left out of the reply. */
const warnings = z.array(z.object({ item: text })).nullish();

const Assignments = z.object({
  courses: z.array(
    z.object({
      id,
      assignments: z.array(
        z.object({
          cmid: id,
          name: z.string(),
          duedate: count,
          /** Absent while the teacher keeps the task closed. */
          intro: text,
          introfiles: z.array(AttachedFile).nullish(),
          introattachments: z.array(AttachedFile).nullish(),
        }),
      ),
    }),
  ),
  warnings,
});

const Quizzes = z.object({
  quizzes: z.array(z.object({ coursemodule: id, name: z.string(), timeclose: count })),
  warnings,
});

export const READ_FUNCTIONS = {
  core_webservice_get_site_info: SiteInfo,
  core_enrol_get_users_courses: z.array(Course),
  core_course_get_contents: z.array(Section),
  mod_assign_get_assignments: Assignments,
  mod_quiz_get_quizzes_by_courses: Quizzes,
} as const;

export type ReadFunction = keyof typeof READ_FUNCTIONS;
export type Reply<F extends ReadFunction> = z.output<(typeof READ_FUNCTIONS)[F]>;

/** What Moodle sends instead of a reply: REST uses `exception`, `pluginfile.php` uses `error`. */
export const Failure = z
  .object({
    exception: z.string().optional(),
    error: z.string().optional(),
    errorcode: z.string().nullish(),
  })
  .refine((f) => f.exception !== undefined || (f.error !== undefined && f.errorcode != null));
