import { describe, expect, it } from 'vitest';
import { AppEvent } from './events.js';
import { ipcChannels, parseIpcRequest, parseIpcResponse, type IpcChannelName } from './ipc.js';
import { ipcJsonSchemas } from './json-schema.js';
import { MoodleCoursesResponse, MoodleState } from './moodle.js';

const TS = '2026-12-29T10:00:00.000Z';
const LINK = 'moodlemobile://token=c2lnbmF0dXJlOjo6dG9rZW4=';

const signedOut: MoodleState = {
  account: { status: 'signed_out' },
  signIn: { status: 'idle' },
  linkHandler: 'available',
  tokenStorage: 'protected',
};
const waiting = { status: 'waiting', expiresAt: TS } as const;
const states: MoodleState[] = [
  signedOut,
  { ...signedOut, signIn: { status: 'idle', error: 'timed_out' } },
  { ...signedOut, signIn: waiting, linkHandler: 'taken', tokenStorage: 'unavailable' },
  { ...signedOut, signIn: { ...waiting, problem: 'wrong_link' } },
  // Signing in again while the old token still works.
  { ...signedOut, account: { status: 'signed_in', siteName: 'LMS' }, signIn: waiting },
  { ...signedOut, account: { status: 'needs_login' }, signIn: { status: 'checking' } },
];
const moodleChannels = (Object.keys(ipcChannels) as IpcChannelName[]).filter((name) =>
  name.startsWith('moodle:'),
);

describe('moodle state', () => {
  it.each(states)('passes as an answer and as a push: %j', (state) => {
    expect(parseIpcRequest('moodle:state', state).ok).toBe(true);
    for (const name of ['moodle:status', 'moodle:sign-in', 'moodle:paste-link'] as const) {
      expect(parseIpcResponse(name, state)).toEqual({ ok: true, data: state });
    }
  });

  it('has no place for the token, the passport or the link', () => {
    for (const state of states) {
      for (const secret of ['token', 'passport', 'link', 'url', 'clipboard', 'message']) {
        for (const part of ['account', 'signIn'] as const) {
          const leaky = { ...state, [part]: { ...state[part], [secret]: LINK } };
          expect(MoodleState.safeParse(leaky).success).toBe(false);
        }
        expect(MoodleState.safeParse({ ...state, [secret]: LINK }).success).toBe(false);
      }
    }
    // Free text could quote the site: failures and problems are codes.
    for (const signIn of [
      { status: 'idle', error: `invalid token ${LINK}` },
      { ...waiting, problem: LINK },
    ]) {
      expect(MoodleState.safeParse({ ...signedOut, signIn }).success).toBe(false);
    }
  });

  it('says a refused link only while a sign-in waits', () => {
    const idle = { status: 'idle', problem: 'wrong_link' };
    expect(MoodleState.safeParse({ ...signedOut, signIn: idle }).success).toBe(false);
  });
});

describe('moodle requests', () => {
  it('bring nothing from the page but the consent to register links', () => {
    const accepted: Partial<Record<IpcChannelName, object>> = {
      'moodle:sign-in': { registerLink: false },
    };
    for (const name of moodleChannels) {
      if (ipcChannels[name].kind === 'push') continue;
      const request = accepted[name] ?? {};
      expect(parseIpcRequest(name, request).ok).toBe(true);
      for (const field of ['link', 'text', 'token', 'passport', 'url']) {
        expect(parseIpcRequest(name, { ...request, [field]: LINK }).ok).toBe(false);
      }
      expect(parseIpcRequest(name, LINK).ok).toBe(false);
      // Not one string field anywhere: there is nothing to put a link into.
      expect(JSON.stringify(ipcJsonSchemas()[name])).toContain('"request"');
      expect(JSON.stringify(ipcJsonSchemas()[name].request)).not.toContain('"string"');
    }
    expect(parseIpcRequest('moodle:sign-in', {}).ok).toBe(false);
  });
});

describe('moodle courses', () => {
  const course = {
    id: '42',
    fullName: 'Macroeconomics',
    shortName: '',
    startsAt: TS,
    endsAt: null,
  };

  it('are a list or a code', () => {
    const list = { status: 'ok', courses: [course], omitted: 0 };
    expect(parseIpcResponse('moodle:courses', list)).toEqual({ ok: true, data: list });
    for (const code of ['no_site', 'needs_login', 'unreachable', 'failed']) {
      expect(MoodleCoursesResponse.safeParse({ status: 'error', code }).success).toBe(true);
    }
    expect(MoodleCoursesResponse.safeParse({ status: 'error', code: 'HTTP 500' }).success).toBe(
      false,
    );
    expect(MoodleCoursesResponse.safeParse({ ...list, token: 'x' }).success).toBe(false);
  });

  it('give an id and a name that a source accepts', () => {
    const { data } = MoodleCoursesResponse.safeParse({
      status: 'ok',
      courses: [course],
      omitted: 0,
    });
    if (data?.status !== 'ok') throw new Error('expected courses');
    const { id, fullName } = data.courses[0]!;
    const source = { kind: 'moodle', moodleCourseId: id, title: fullName };
    expect(parseIpcRequest('source:add', { courseId: 'c', source }).ok).toBe(true);
  });
});

it('the relogin event still reads without a reason', () => {
  const event = { type: 'moodle_relogin_required', timestamp: TS, courseId: 'c' };
  expect(AppEvent.parse(event)).toEqual(event);
});
