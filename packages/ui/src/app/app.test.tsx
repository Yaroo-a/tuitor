// @vitest-environment jsdom
import type { AnswerCheckPayload, BoardHandle, BoardProps } from '@tutor/board';
import {
  DEFAULT_APP_CONFIG,
  redactConfigSecrets,
  type Language,
  type LessonViewState,
} from '@tutor/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MESSAGES } from '../i18n/messages';
import { App } from './app';

const board = vi.hoisted(() => ({ props: undefined as BoardProps | undefined }));
vi.mock('@tutor/board', () => ({
  Board: (props: BoardProps) => {
    board.props = props;
    return null;
  },
  BUILTIN_CURVES: [],
  isBoardApiError: () => false,
}));

afterEach(() => {
  cleanup();
  delete window.tutor;
});

it.each([
  ['uk', 'uk-UA'],
  ['en', 'en'],
] as [Language, string][])(
  'the board speaks the language of the app: %s',
  async (language, code) => {
    const config = redactConfigSecrets({ ...DEFAULT_APP_CONFIG, appLanguage: language }, 'de-DE');
    window.tutor = {
      on: () => () => undefined,
      invoke: () => Promise.resolve(config as never),
    };
    render(<App />);
    await waitFor(() => expect(document.documentElement.lang).toBe(language));
    const { answer, verdict } = MESSAGES[language];
    await waitFor(() =>
      expect(board.props).toMatchObject({ langCode: code, labels: answer, verdictLabels: verdict }),
    );
  },
);

it('retires a solved task, keeps its verdict and accepts only the current frame on the next step', async () => {
  const config = redactConfigSecrets(
    {
      ...DEFAULT_APP_CONFIG,
      appLanguage: 'uk',
      courses: [{ id: 'c1', title: 'Курс', manualDeadlines: [] }],
    },
    'uk',
  );
  const state: LessonViewState = {
    lessonId: 'l1',
    courseId: 'c1',
    stages: [{ id: 'case', title: 'Case', status: 'current' }],
    step: { current: 1, total: 2 },
    task: null,
    controls: ['next'],
  };
  const payload: AnswerCheckPayload = {
    taskId: 't1',
    frameId: 'f1',
    confidence: 'confident',
    answer: { check: 'number', value: 42 },
  };
  const task = {
    taskId: 't1',
    frameId: 'f1',
    check: 'number',
    hints: { levels: [], opened: 0 },
  } satisfies NonNullable<LessonViewState['task']>;
  const checks = vi.fn();
  const showVerdict = vi.fn();
  let push!: (snapshot: LessonViewState) => void;
  window.tutor = {
    on: (channel, listener) => {
      if (channel === 'lesson:state') push = listener as typeof push;
      return () => undefined;
    },
    invoke: (channel, request) => {
      if (channel === 'lesson:start')
        return Promise.resolve({ lessonId: 'l1', sessionId: 's1' } as never);
      if (channel === 'course:list') return Promise.resolve({ courses: [] } as never);
      if (channel === 'lesson:check') {
        checks(request);
        push(state);
        return Promise.resolve({ verdict: { taskId: task.taskId, status: 'correct' } } as never);
      }
      return Promise.resolve(config as never);
    },
  };
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Почати урок' }));
  await screen.findByRole('button', { name: 'Стоп' });
  expect(board.props?.checkControls).toBe('frame');
  const submitCheck = vi.fn(() => {
    void board.props?.onCheck?.(payload);
    return true;
  });
  board.props?.onReady?.({ showVerdict, submitCheck, api: {} } as unknown as BoardHandle);
  act(() => push({ ...state, task, controls: [] }));
  expect(board.props?.checkControls).toBe('frame');
  fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
  await waitFor(() =>
    expect(showVerdict).toHaveBeenCalledWith({ taskId: 't1', status: 'correct' }, 'f1'),
  );
  expect(submitCheck).toHaveBeenCalledOnce();
  expect(checks).toHaveBeenCalledWith({ ...payload, lessonId: 'l1' });
  expect(board.props?.checkControls).toBe('host');
  expect(screen.getByRole('button', { name: 'Далі' }).getAttribute('aria-disabled')).toBe('false');
  await act(async () => {
    await board.props?.onCheck?.(payload);
  });
  act(() =>
    push({
      ...state,
      step: { current: 2, total: 2 },
      task: { ...task, taskId: 't2', frameId: 'f2' },
      controls: [],
    }),
  );
  expect(board.props?.checkControls).toBe('frame');
  expect(screen.queryByRole('button', { name: 'Далі' })).toBeNull();
  await act(async () => {
    await board.props?.onCheck?.(payload);
    await board.props?.onCheck?.({ ...payload, taskId: 't2' });
  });
  expect(checks).toHaveBeenCalledOnce();
  expect(screen.getAllByText(MESSAGES.uk.errors.codes.task_mismatch)).toHaveLength(2);
  await act(async () => {
    await board.props?.onCheck?.({ ...payload, taskId: 't2', frameId: 'f2' });
  });
  expect(checks).toHaveBeenCalledTimes(2);
});
