import type { CourseView, SourceStatePayload } from '@tutor/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import type { TutorApi } from '../theme/bridge';
import { CoursesStore } from './courses-store';

const course = (title: string): CourseView => ({
  ...{ id: 'c1', title, archived: false, deadlines: [] },
  sources: [{ id: 's1', kind: 'moodle', label: '1', autosync: true, status: 'ok' }],
});

function setup() {
  const pending: {
    channel: string;
    request: unknown;
    done: (v: unknown) => void;
    fail: () => void;
  }[] = [];
  let push: (state: SourceStatePayload) => void = () => {};
  const off = vi.fn();
  const api = {
    on: (_: string, listener: typeof push) => {
      push = listener;
      return off;
    },
    invoke: (channel: string, request: unknown) =>
      new Promise((done, reject) =>
        pending.push({ channel, request, done, fail: () => reject(new Error('[x] y')) }),
      ),
  } as unknown as TutorApi;
  const changed = vi.fn();
  const store = new CoursesStore(api, changed);
  const disconnect = store.connect();
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  return {
    ...{ store, pending, off, changed, disconnect, settle },
    push: (state: SourceStatePayload) => push(state),
  };
}

afterEach(() => vi.restoreAllMocks());

it('only the last answer counts, and none after leaving', async () => {
  const { store, pending, disconnect, settle, off } = setup();
  void store.load();
  pending[1]!.done({ courses: [course('new')] });
  pending[0]!.done({ courses: [course('old')] });
  await settle();
  expect(store.getState().map(({ title }) => title)).toEqual(['new']);
  void store.load();
  disconnect();
  pending[2]!.done({ courses: [] });
  await settle();
  expect(store.getState()).toHaveLength(1);
  expect(off).toHaveBeenCalledOnce();
});

it('a sync is shown while it runs; its end asks for the deadlines it brought', async () => {
  const { store, pending, push, settle } = setup();
  pending[0]!.done({ courses: [course('a')] });
  await settle();
  const ids = { courseId: 'c1', sourceId: 's1' };
  push({ ...ids, status: 'error', errorCode: 'needs_login' });
  push({ ...ids, status: 'syncing' });
  // The former error is over.
  expect(store.getState()[0]!.sources[0]).toEqual({
    ...{ id: 's1', kind: 'moodle', label: '1', autosync: true, status: 'syncing' },
  });
  expect(pending).toHaveLength(2);
  push({ ...ids, status: 'ok', lastSyncedAt: '2026-12-26T09:00:00Z' });
  expect(pending.map(({ channel }) => channel)).toEqual(Array(3).fill('course:list'));
});

it('a list that was not read keeps what is known', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { store, pending, settle } = setup();
  pending[0]!.done({ courses: [course('a')] });
  await settle();
  void store.load();
  pending[1]!.fail();
  await settle();
  expect(store.getState()).toHaveLength(1);
});

it('restoring asks main and tells the outcome', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { store, pending, changed } = setup();
  const refused = store.restore('c1');
  expect(pending[1]).toMatchObject({
    channel: 'course:archive',
    request: { courseId: 'c1', archived: false },
  });
  pending[1]!.fail();
  expect(await refused).toBe(false);
  expect(changed).not.toHaveBeenCalled();
  const done = store.restore('c1');
  pending[2]!.done({ course: course('a') });
  await vi.waitFor(() => expect(pending).toHaveLength(4));
  expect(changed).toHaveBeenCalledOnce();
  pending[3]!.done({ courses: [] });
  expect(await done).toBe(true);
});
