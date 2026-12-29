// Moodle sign-in and the list of Moodle courses over IPC (CONTRACT-14, ADR 0027; QUESTIONS п.41).
//
// Rules:
// - The token, the `passport` and the `moodlemobile://token=...` link live only in main. No field
//   of these schemas can hold them, and no request can bring one from the page.
// - A pasted link does not pass through the page either: the page only says "read it now", and main
//   reads the system clipboard itself (`moodle:paste-link` has no payload).
// - Nothing here asks Moodle by itself: sign-in and the course list start with a student action.
// - Failures are codes, never texts of the site.
import { z } from 'zod';
import { IsoTimestamp } from './db/rows.js';
import { MoodleCourseId, MoodleCourseTitle } from './source.js';

// ---------------------------------------------------------------------------
// State of the account and of a sign-in
// ---------------------------------------------------------------------------

/** Who opens `moodlemobile://` links on this computer. The name of another program is not told. */
export const MOODLE_LINK_HANDLERS = [
  /** This app: the browser hands the link over by itself. */
  'registered',
  /** Nobody: the app may register, if the student allows it. */
  'available',
  /** Another program, which the app never replaces: the link is pasted. */
  'taken',
  /** The system gives no way to register: the link is pasted. */
  'unsupported',
] as const;
export const MoodleLinkHandler = z.enum(MOODLE_LINK_HANDLERS);
export type MoodleLinkHandler = z.infer<typeof MoodleLinkHandler>;

export const MoodleAccount = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('signed_out') }),
  /** There was a token, but Moodle refused it or it cannot be read any more. */
  z.strictObject({ status: z.literal('needs_login') }),
  z.strictObject({
    status: z.literal('signed_in'),
    siteName: z.string().trim().min(1).max(200).optional().describe('Text of the site: a label.'),
  }),
]);
export type MoodleAccount = z.infer<typeof MoodleAccount>;

/** Why the last sign-in or sign-out ended without success. */
export const MOODLE_SIGN_IN_ERROR_CODES = [
  /** No Moodle address in the settings. */
  'no_site',
  /** The browser did not open. */
  'browser_failed',
  /** The link did not come in time. */
  'timed_out',
  'site_unreachable',
  /** Not a Moodle, or its mobile services are off. */
  'site_unsupported',
  /** The link was right, but the site refused the token in it. */
  'token_rejected',
  /** The system storage did not save or erase the token. */
  'storage_failed',
  'failed',
] as const;
export const MoodleSignInErrorCode = z.enum(MOODLE_SIGN_IN_ERROR_CODES);
export type MoodleSignInErrorCode = z.infer<typeof MoodleSignInErrorCode>;

/** What was wrong with the last link; the sign-in still waits for the right one. */
export const MOODLE_LINK_PROBLEMS = [
  /** The clipboard holds no Moodle link. */
  'no_link',
  /** A link of another, an older or a finished sign-in, or a broken one. */
  'wrong_link',
] as const;
export const MoodleLinkProblem = z.enum(MOODLE_LINK_PROBLEMS);
export type MoodleLinkProblem = z.infer<typeof MoodleLinkProblem>;

export const MoodleSignIn = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('idle'), error: MoodleSignInErrorCode.optional() }),
  z.strictObject({
    status: z.literal('waiting'),
    expiresAt: IsoTimestamp,
    problem: MoodleLinkProblem.optional(),
  }),
  /** The link has come; main asks the site who the token belongs to. */
  z.strictObject({ status: z.literal('checking') }),
]);
export type MoodleSignIn = z.infer<typeof MoodleSignIn>;

/** Everything the page knows about Moodle. `moodle:state` sends it whole after every change. */
export const MoodleState = z.strictObject({
  account: MoodleAccount,
  /** Apart from `account`: a student who is signed in may sign in again. */
  signIn: MoodleSignIn,
  linkHandler: MoodleLinkHandler,
  tokenStorage: z
    .enum(['protected', 'unavailable'])
    .describe(
      'unavailable: the system has no protected storage, so the token lives until the app quits and is never written to disk. The student is told before the sign-in.',
    ),
});
export type MoodleState = z.infer<typeof MoodleState>;

export const MoodleStatusRequest = z.strictObject({});

/**
 * Opens the sign-in page in the ordinary browser. `registerLink`: the student agrees that this app
 * opens `moodlemobile://` links; it matters only when `linkHandler` is `available`. A second call
 * starts over, and the link of the first one is no longer accepted.
 */
export const MoodleSignInRequest = z.strictObject({ registerLink: z.boolean() });
export type MoodleSignInRequest = z.infer<typeof MoodleSignInRequest>;

/** No payload on purpose: main reads the clipboard, and only while a sign-in waits. */
export const MoodlePasteLinkRequest = z.strictObject({});

export const MoodleCancelRequest = z.strictObject({});

/** Erases the token. Courses, their sources and downloaded files stay. */
export const MoodleSignOutRequest = z.strictObject({});

// ---------------------------------------------------------------------------
// Courses of the student
// ---------------------------------------------------------------------------

export const MAX_MOODLE_COURSES = 1000;

/** A course the student is enrolled in. Texts come from the site. */
export const MoodleCourseView = z.strictObject({
  id: MoodleCourseId.describe('Goes into `source:add` as `moodleCourseId`.'),
  fullName: MoodleCourseTitle.describe('Goes into `source:add` as `title`.'),
  shortName: z.string().trim().max(255),
  startsAt: IsoTimestamp.nullable(),
  endsAt: IsoTimestamp.nullable(),
});
export type MoodleCourseView = z.infer<typeof MoodleCourseView>;

export const MOODLE_COURSES_ERROR_CODES = [
  'no_site',
  /** No token, or Moodle refused it. */
  'needs_login',
  'unreachable',
  'failed',
] as const;
export const MoodleCoursesErrorCode = z.enum(MOODLE_COURSES_ERROR_CODES);
export type MoodleCoursesErrorCode = z.infer<typeof MoodleCoursesErrorCode>;

export const MoodleCoursesRequest = z.strictObject({});
export const MoodleCoursesResponse = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ok'),
    courses: z.array(MoodleCourseView).max(MAX_MOODLE_COURSES),
    omitted: z.int().min(0).describe('Courses over the limit or with unusable data.'),
  }),
  z.strictObject({ status: z.literal('error'), code: MoodleCoursesErrorCode }),
]);
export type MoodleCoursesResponse = z.infer<typeof MoodleCoursesResponse>;
