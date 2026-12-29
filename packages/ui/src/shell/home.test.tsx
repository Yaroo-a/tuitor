// @vitest-environment jsdom
import {
  DEFAULT_APP_CONFIG,
  type CourseConfig,
  type CourseDeadlineView,
  type CourseView,
  type SourceView,
} from '@tutor/contracts';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from '../chat/chat-panel';
import { ChatStore } from '../chat/chat-store';
import { LessonStore } from '../lesson/lesson-store';
import type { TutorApi } from '../theme/bridge';
import { ThemeProvider } from '../theme/use-theme';
import { AppShell } from './app-shell';
import { ConnectionStore } from './connection-store';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 26, 12) });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const course = (id: string, title: string, archived = false): CourseConfig => ({
  ...{ id, title, manualDeadlines: [], archived },
});
const view = (id: string, patch: Partial<CourseView> = {}): CourseView => ({
  ...{ id, title: id, archived: false, deadlines: [], sources: [] },
  ...patch,
});
const midterm: CourseDeadlineView = {
  ...{ id: 'd', title: 'Midterm exam', dueDate: '2027-01-04' },
  kind: 'midterm',
  source: 'manual',
};

async function setup(
  courses: CourseConfig[],
  views: CourseView[] = [],
  { fail = false, restored = true } = {},
) {
  const state = { courses, fail };
  const calls: { channel: string; request: unknown }[] = [];
  const api = {
    on: () => () => undefined,
    invoke: (channel: string, request: unknown) => {
      calls.push({ channel, request });
      if (channel === 'lesson:start') return Promise.resolve({ lessonId: 'l1', sessionId: 's1' });
      if (state.fail) return Promise.reject(new Error('[config_error] x'));
      return Promise.resolve({
        ...DEFAULT_APP_CONFIG,
        courses: state.courses,
        providers: {},
        dataSources: { hasFredApiKey: false },
      });
    },
  } as unknown as TutorApi;
  const lessonStore = new LessonStore(api);
  const onRestore = vi.fn(async (id: string) => {
    if (!restored) return false;
    state.courses = state.courses.map((c) => (c.id === id ? { ...c, archived: false } : c));
    await lessonStore.loadConfig();
    return true;
  });
  lessonStore.connect();
  render(
    <ThemeProvider api={api}>
      <AppShell
        lessonStore={lessonStore}
        connectionStore={new ConnectionStore(api)}
        board={null}
        chat={(slot) => <ChatPanel api={api} store={new ChatStore(api)} {...slot} />}
        courseViews={views}
        onRestoreCourse={onRestore}
      />
    </ThemeProvider>,
  );
  await act(async () => {});
  return { state, calls, onRestore, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
/** What a card says after its name. */
const facts = (name: string) => {
  const id = button(name).getAttribute('aria-describedby')!;
  return [...(document.getElementById(id)?.children ?? [])].map((line) => line.textContent);
};

describe('the home screen', () => {
  it('is where the app opens; a lesson starts with one click', async () => {
    const { user, calls } = await setup([course('a', 'Перший'), course('b', 'Другий')]);
    expect(screen.getByTestId('home-screen')).toBeTruthy();
    expect(screen.getByTestId('board-area').hasAttribute('inert')).toBe(true);
    await user.click(button('Почати урок'));
    expect(calls.filter(({ channel }) => channel === 'lesson:start')).toEqual([
      { channel: 'lesson:start', request: { courseId: 'a' } },
    ]);
    expect(screen.getByTestId('board-area').hasAttribute('inert')).toBe(false);
  });

  it('shows only what is known: no data, no lines', async () => {
    await setup([course('a', 'Перший')]);
    expect(facts('Перший')).toEqual([]);
    expect(screen.queryByText(/через|Оновлено/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Архів' })).toBeNull();
  });

  it('cards tell of the materials and of what is due within two weeks', async () => {
    const source = { id: 's', kind: 'moodle', label: '1', autosync: true } as const;
    await setup(
      [course('a', 'Перший'), course('b', 'Другий'), course('c', 'Третій')],
      [
        view('a', {
          deadlines: [midterm],
          sources: [
            { ...source, status: 'ok', lastSyncedAt: new Date(2026, 11, 26, 9).toISOString() },
          ],
        }),
        view('b', {
          deadlines: [{ ...midterm, kind: 'assignment', title: 'Задачі 3', dueDate: '2026-12-27' }],
          sources: [{ ...source, status: 'error', errorCode: 'needs_login' }],
        }),
        view('c', {
          deadlines: [{ ...midterm, dueDate: '2027-01-10' }],
          sources: [
            { ...source, status: 'ok', lastSyncedAt: new Date(2026, 11, 18, 9).toISOString() },
          ],
        }),
      ],
    );
    expect(facts('Перший')).toEqual(['Оновлено сьогодні', 'Мідтерм через 9 днів']);
    expect(facts('Другий')).toEqual(['Потрібен вхід у Moodle', 'Задачі 3 завтра']);
    expect(facts('Третій')).toEqual(['Оновлено 18 грудня']);
  });

  it('rows have place for one line: trouble, then what is due, then the materials', async () => {
    const many = Array.from({ length: 9 }, (_, i) => course(`c${i}`, `Курс ${i}`));
    const ok: SourceView = {
      ...{ id: 's', label: 'x', autosync: true },
      kind: 'folder',
      status: 'ok',
      lastSyncedAt: new Date(2026, 11, 25, 9).toISOString(),
    };
    await setup(many, [
      view('c0', { deadlines: [midterm], sources: [ok] }),
      view('c1', { sources: [ok] }),
      view('c2', {
        deadlines: [midterm],
        sources: [{ ...ok, status: 'error', errorCode: 'failed' }],
      }),
    ]);
    expect(facts('Курс 0')).toEqual(['Мідтерм через 9 днів']);
    expect(facts('Курс 1')).toEqual(['Оновлено учора']);
    expect(facts('Курс 2')).toEqual(['Матеріали не оновилися']);
  });

  it('the nearest exam leads to its course and names it when it is another one', async () => {
    const { user } = await setup(
      [course('a', 'Перший'), course('b', 'Другий')],
      [view('a'), view('b', { deadlines: [midterm] })],
    );
    const exam = button(/^Мідтерм через 9 днів/);
    expect(exam.textContent).toContain('Другий');
    await user.click(exam);
    expect(screen.getByRole('heading', { name: 'Другий' })).toBeTruthy();
  });

  it('a config that was not read is not «no courses»; it can be read again', async () => {
    const { user, state } = await setup([course('a', 'Перший')], [], { fail: true });
    expect(
      screen.getByRole('heading', { name: 'Не вдалося завантажити конфігурацію.' }),
    ).toBeTruthy();
    expect(screen.queryByText(/немає жодного курсу/)).toBeNull();
    state.fail = false;
    await user.click(button('Спробувати ще раз'));
    expect(button('Перший')).toBeTruthy();
  });
});

describe('the archive', () => {
  const list = () => within(screen.getByTestId('archive-screen'));

  it('holds the finished courses, which are nowhere else; one comes back', async () => {
    const { user, onRestore } = await setup([
      course('old', 'Старий', true),
      course('a', 'Перший'),
      course('old2', 'Давній', true),
    ]);
    expect(screen.queryByText('Старий')).toBeNull();
    // The first course that is not finished is the one to start.
    expect(screen.getByRole('region', { name: 'Урок' }).textContent).toContain('Перший');
    await user.click(button('Архів'));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Архів' }));
    expect(screen.getByText('2 завершені курси')).toBeTruthy();
    await user.click(button('Повернути «Старий»'));
    expect(onRestore).toHaveBeenCalledExactlyOnceWith('old');
    expect(list().getByRole('status').textContent).toBe('«Старий» знову в «Моїх курсах».');
    expect(list().queryByRole('button', { name: /Старий/ })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    await user.click(button('Мої курси'));
    expect(button('Старий')).toBeTruthy();
  });

  it('a refusal keeps the course and says so', async () => {
    const { user } = await setup([course('old', 'Старий', true)], [], { restored: false });
    // Not the first run: there are courses, all of them finished.
    expect(screen.getByText('Усі курси в архіві.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Почати урок' })).toBeNull();
    await user.click(button('Архів'));
    await user.click(button('Повернути «Старий»'));
    expect(list().getByRole('alert').textContent).toBe('Не вдалося повернути «Старий».');
    expect(button('Повернути «Старий»')).toBeTruthy();
  });
});
