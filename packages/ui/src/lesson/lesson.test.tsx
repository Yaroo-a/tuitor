// @vitest-environment jsdom
import type { AnswerCheckPayload, BoardHandle } from '@tutor/board';
import {
  DEFAULT_APP_CONFIG,
  type IpcInvokeChannelName,
  type IpcResponse,
  type RedactedAppConfig,
  type Verdict,
} from '@tutor/contracts';
import { StrictMode, useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TutorApi } from '../theme/bridge';
import { LessonToolbar } from './LessonToolbar';
import {
  LESSON_CHECK_ERROR_CODES,
  LESSON_CHECK_ERROR_MESSAGES,
  LESSON_START_ERROR_CODES,
  LESSON_START_ERROR_MESSAGES,
  UNKNOWN_LESSON_CHECK_ERROR,
  UNKNOWN_LESSON_START_ERROR,
  UNKNOWN_LESSON_STOP_ERROR,
  extractIpcErrorCode,
  formatLessonCheckError,
  formatLessonStartError,
  formatLessonStopError,
} from './errors';
import { matchesHotkey, parseHotkey, useCheckHotkey } from './hotkey';
import { LessonStore, NO_COURSES_NOTICE } from './lesson-store';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeConfig(
  courses: RedactedAppConfig['courses'],
  checkHotkey = DEFAULT_APP_CONFIG.hotkeys.check,
): RedactedAppConfig {
  return {
    schemaVersion: 1,
    courses,
    provider: 'antigravity',
    providers: {},
    hotkeys: { ...DEFAULT_APP_CONFIG.hotkeys, check: checkHotkey },
    theme: 'system',
    board: DEFAULT_APP_CONFIG.board,
    dataSources: { hasFredApiKey: false },
    learning: DEFAULT_APP_CONFIG.learning,
  };
}

function createFakeApi(handler: (channel: IpcInvokeChannelName, request: unknown) => unknown) {
  const calls: { channel: string; request: unknown }[] = [];
  const api = {
    on: () => () => undefined,
    invoke: (channel: IpcInvokeChannelName, request: unknown) => {
      calls.push({ channel, request });
      return Promise.resolve(handler(channel, request));
    },
  } as unknown as TutorApi;
  return { api, calls };
}

function createFakeBoard(): BoardHandle {
  return {
    showVerdict: vi.fn(() => 'f1'),
    submitCheck: vi.fn(() => true),
  } as unknown as BoardHandle;
}

const SAMPLE_CHECK_PAYLOAD: AnswerCheckPayload = {
  taskId: 't1',
  frameId: 'f1',
  confidence: 'confident',
  answer: { check: 'number', value: 42 },
};

const SAMPLE_VERDICT: Verdict = {
  taskId: 't1',
  frameId: 'f1',
  status: 'correct',
  summary: 'Правильно!',
  checkedBy: 'code',
};

const START_RESPONSE: IpcResponse<'lesson:start'> = {
  lessonId: 'l1',
  sessionId: 's1',
  courseId: 'c1',
  templateId: 'default',
  mode: 'standard',
  stageId: 'case',
  stageIndex: 0,
  stageCount: 1,
};

describe('LessonStore and LessonToolbar', () => {
  it('disables start and posts a notice when config has no courses', async () => {
    const notices: string[] = [];
    const { api } = createFakeApi((channel) => {
      if (channel === 'config:get') return makeConfig([]);
      throw new Error(`unexpected ${channel}`);
    });
    const store = new LessonStore(api, { onNotice: (text) => notices.push(text) });
    const disconnect = store.connect();
    await waitFor(() => expect(store.getState().coursesLoaded).toBe(true));

    render(<LessonToolbar store={store} />);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Почати урок' }).disabled).toBe(
      true,
    );
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Стоп' }).disabled).toBe(true);
    expect(screen.queryByLabelText('Курс')).toBeNull();
    expect(notices).toEqual([NO_COURSES_NOTICE]);

    disconnect();
  });

  it('uses the single configured course without showing a select', async () => {
    const { api, calls } = createFakeApi((channel) => {
      if (channel === 'config:get') {
        return makeConfig([{ id: 'econ', title: 'Макроекономіка', manualDeadlines: [] }]);
      }
      if (channel === 'lesson:start') return { ...START_RESPONSE, courseId: 'econ' };
      throw new Error(`unexpected ${channel}`);
    });
    const store = new LessonStore(api);
    const disconnect = store.connect();
    await waitFor(() => expect(store.getState().selectedCourseId).toBe('econ'));

    render(<LessonToolbar store={store} />);
    expect(screen.queryByLabelText('Курс')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Почати урок' }));
    await waitFor(() => expect(store.getState().phase).toBe('active'));
    expect(calls).toContainEqual({ channel: 'lesson:start', request: { courseId: 'econ' } });

    disconnect();
  });

  it('renders a labelled native select when several courses are configured', async () => {
    const { api, calls } = createFakeApi((channel) => {
      if (channel === 'config:get') {
        return makeConfig([
          { id: 'c1', title: 'Курс А', manualDeadlines: [] },
          { id: 'c2', title: 'Курс Б', manualDeadlines: [] },
        ]);
      }
      if (channel === 'lesson:start') return { ...START_RESPONSE, courseId: 'c2' };
      throw new Error(`unexpected ${channel}`);
    });
    const store = new LessonStore(api);
    const disconnect = store.connect();
    await waitFor(() => expect(store.getState().selectedCourseId).toBe('c1'));

    render(<LessonToolbar store={store} />);
    const select = screen.getByLabelText<HTMLSelectElement>('Курс');
    expect(select.tagName).toBe('SELECT');
    await userEvent.selectOptions(select, 'c2');
    await userEvent.click(screen.getByRole('button', { name: 'Почати урок' }));
    await waitFor(() => expect(store.getState().phase).toBe('active'));
    expect(calls).toContainEqual({ channel: 'lesson:start', request: { courseId: 'c2' } });

    disconnect();
  });

  it('sends one start request on double click and keeps stop disabled while starting', async () => {
    const startDeferred = createDeferred<IpcResponse<'lesson:start'>>();
    const sessions: string[] = [];
    const ended: number[] = [];
    const { api, calls } = createFakeApi((channel) => {
      if (channel === 'config:get') {
        return makeConfig([{ id: 'c1', title: 'Курс', manualDeadlines: [] }]);
      }
      if (channel === 'lesson:start') return startDeferred.promise;
      if (channel === 'lesson:stop') return { saved: false };
      throw new Error(`unexpected ${channel}`);
    });
    const store = new LessonStore(api, {
      onSession: (sid) => sessions.push(sid),
      onSessionEnded: () => ended.push(1),
    });
    const disconnect = store.connect();
    await waitFor(() => expect(store.getState().selectedCourseId).toBe('c1'));

    render(<LessonToolbar store={store} />);
    const startBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Почати урок' });
    const stopBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Стоп' });

    // Trigger double start synchronously
    let starts: Promise<void>[] = [];
    act(() => {
      starts = [store.start(), store.start()];
    });
    expect(store.getState().phase).toBe('starting');
    expect(startBtn.disabled).toBe(true);
    expect(stopBtn.disabled).toBe(true);
    await store.stop();
    expect(calls.filter((c) => c.channel === 'lesson:start')).toHaveLength(1);
    expect(calls.filter((c) => c.channel === 'lesson:stop')).toHaveLength(0);

    await act(async () => {
      startDeferred.resolve(START_RESPONSE);
      await Promise.all(starts);
    });
    expect(store.getState().phase).toBe('active');
    expect(sessions).toEqual(['s1']);
    expect(stopBtn.disabled).toBe(false);

    await userEvent.click(stopBtn);
    await waitFor(() => expect(store.getState().phase).toBe('idle'));
    expect(ended).toHaveLength(1);
    expect(calls).toContainEqual({ channel: 'lesson:stop', request: { lessonId: 'l1' } });

    disconnect();
  });

  it('ignores late start result arriving after unmount', async () => {
    const startDeferred = createDeferred<IpcResponse<'lesson:start'>>();
    const sessions: string[] = [];
    const { api } = createFakeApi((channel) => {
      if (channel === 'config:get') {
        return makeConfig([{ id: 'c1', title: 'Курс', manualDeadlines: [] }]);
      }
      if (channel === 'lesson:start') return startDeferred.promise;
      throw new Error(`unexpected ${channel}`);
    });
    const store = new LessonStore(api, { onSession: (sid) => sessions.push(sid) });
    const disconnect = store.connect();
    await waitFor(() => expect(store.getState().selectedCourseId).toBe('c1'));

    const starting = store.start();
    disconnect();
    startDeferred.resolve(START_RESPONSE);
    await starting;

    expect(store.getState().phase).toBe('starting');
    expect(store.getState().lessonId).toBeNull();
    expect(sessions).toEqual([]);
  });

  it('shows verdict once on check success and returns promise for pending guard', async () => {
    const checkDeferred = createDeferred<IpcResponse<'lesson:check'>>();
    const board = createFakeBoard();
    const { api, calls } = createFakeApi((channel) => {
      if (channel === 'lesson:start') return START_RESPONSE;
      if (channel === 'lesson:check') return checkDeferred.promise;
      throw new Error(`unexpected ${channel}`);
    });
    const store = new LessonStore(api);
    store.setBoard(board);
    await store.start('c1');

    const pendingPromise = store.check(SAMPLE_CHECK_PAYLOAD);
    expect(store.getState().checkPending).toBe(true);
    expect(board.showVerdict).not.toHaveBeenCalled();

    checkDeferred.resolve({ verdict: SAMPLE_VERDICT });
    await pendingPromise;

    expect(store.getState().checkPending).toBe(false);
    expect(board.showVerdict).toHaveBeenCalledTimes(1);
    expect(board.showVerdict).toHaveBeenCalledWith(SAMPLE_VERDICT, 'f1');
    expect(calls).toContainEqual({
      channel: 'lesson:check',
      request: { lessonId: 'l1', ...SAMPLE_CHECK_PAYLOAD },
    });
  });

  it('shows a notice instead of calling main when checking without an active lesson', async () => {
    const notices: string[] = [];
    const { api, calls } = createFakeApi(() => {
      throw new Error('should not be called');
    });
    const store = new LessonStore(api, { onNotice: (text) => notices.push(text) });
    await store.check(SAMPLE_CHECK_PAYLOAD);

    expect(calls).toHaveLength(0);
    expect(notices).toEqual([LESSON_CHECK_ERROR_MESSAGES.no_lesson]);
  });

  it('does not show a late verdict after the lesson stops or the board changes', async () => {
    const checkDeferred1 = createDeferred<IpcResponse<'lesson:check'>>();
    const checkDeferred2 = createDeferred<IpcResponse<'lesson:check'>>();
    let checkCall = 0;
    const board1 = createFakeBoard();
    const board2 = createFakeBoard();
    const { api } = createFakeApi((channel) => {
      if (channel === 'lesson:start') return START_RESPONSE;
      if (channel === 'lesson:stop') return { saved: false };
      if (channel === 'lesson:check') {
        checkCall += 1;
        return checkCall === 1 ? checkDeferred1.promise : checkDeferred2.promise;
      }
      throw new Error(`unexpected ${channel}`);
    });
    const store = new LessonStore(api);
    store.setBoard(board1);
    await store.start('c1');

    // Stop while check 1 is in flight
    const p1 = store.check(SAMPLE_CHECK_PAYLOAD);
    await store.stop();
    checkDeferred1.resolve({ verdict: SAMPLE_VERDICT });
    await p1;
    expect(board1.showVerdict).not.toHaveBeenCalled();

    // Board replaced while check 2 is in flight
    await store.start('c1');
    const p2 = store.check(SAMPLE_CHECK_PAYLOAD);
    store.setBoard(board2);
    checkDeferred2.resolve({ verdict: SAMPLE_VERDICT });
    await p2;
    expect(board1.showVerdict).not.toHaveBeenCalled();
    expect(board2.showVerdict).not.toHaveBeenCalled();
  });

  it('works cleanly under React StrictMode and ignores config after unmount', async () => {
    const configDeferred = createDeferred<RedactedAppConfig>();
    let configCalls = 0;
    const { api } = createFakeApi((channel) => {
      if (channel === 'config:get') {
        configCalls += 1;
        if (configCalls === 1) return configDeferred.promise;
        return makeConfig([{ id: 'c1', title: 'Курс', manualDeadlines: [] }]);
      }
      throw new Error(`unexpected ${channel}`);
    });
    const store = new LessonStore(api);

    function Harness() {
      useEffect(() => store.connect(), [store]);
      return <LessonToolbar store={store} />;
    }

    const view = render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );
    await waitFor(() => expect(store.getState().selectedCourseId).toBe('c1'));
    // Resolving the stale first StrictMode request must not overwrite the second mount's courses
    configDeferred.resolve(makeConfig([]));
    await Promise.resolve();
    expect(store.getState().selectedCourseId).toBe('c1');
    view.unmount();
  });
});

describe('lesson error mapping', () => {
  it('maps every known lesson:start error code to a safe Ukrainian line', () => {
    for (const code of LESSON_START_ERROR_CODES) {
      const text = formatLessonStartError(
        new Error(`Error invoking remote method 'lesson:start': Error: [${code}] /secret/path`),
      );
      expect(text).toBe(LESSON_START_ERROR_MESSAGES[code]);
      expect(text).not.toContain('/secret/path');
      expect(text).not.toContain(code);
    }
    expect(formatLessonStartError(new Error('[unknown_xyz] /abs/path'))).toBe(
      UNKNOWN_LESSON_START_ERROR,
    );
    expect(formatLessonStopError(new Error('[unknown_xyz] stack'))).toBe(UNKNOWN_LESSON_STOP_ERROR);
  });

  it('maps every known lesson:check error code to a safe Ukrainian line', () => {
    for (const code of LESSON_CHECK_ERROR_CODES) {
      const text = formatLessonCheckError(
        new Error(`Error invoking remote method 'lesson:check': Error: [${code}] raw detail`),
      );
      expect(text).toBe(LESSON_CHECK_ERROR_MESSAGES[code]);
      expect(text).not.toContain('raw detail');
      expect(text).not.toContain(code);
    }
    expect(LESSON_CHECK_ERROR_MESSAGES.check_cancelled).toBe('Перевірку скасовано.');
    expect(LESSON_CHECK_ERROR_MESSAGES.no_verdict).toContain('Перевір');
    expect(formatLessonCheckError(new Error('raw error /home/user/secret'))).toBe(
      UNKNOWN_LESSON_CHECK_ERROR,
    );
    expect(formatLessonCheckError(new Error('[toString] nope'))).toBe(UNKNOWN_LESSON_CHECK_ERROR);
  });

  it('extracts IPC error codes safely', () => {
    expect(extractIpcErrorCode(new Error('[no_verdict] the tutor gave no verdict'))).toBe(
      'no_verdict',
    );
    expect(extractIpcErrorCode('[session_failed] boom')).toBe('session_failed');
    expect(extractIpcErrorCode(new Error('no code here'))).toBeNull();
    expect(extractIpcErrorCode(new Error('[C:\\secret] path'))).toBeNull();
  });
});

describe('check hotkey', () => {
  it('parses Electron accelerators and matches Cmd/Ctrl while rejecting wrong modifiers', () => {
    const base = { key: 'Enter', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    expect(matchesHotkey('CommandOrControl+Enter', { ...base, ctrlKey: true })).toBe(true);
    expect(matchesHotkey('CommandOrControl+Enter', { ...base, metaKey: true })).toBe(true);
    expect(matchesHotkey('CommandOrControl+Enter', base)).toBe(false);
    expect(
      matchesHotkey('CommandOrControl+Enter', { ...base, ctrlKey: true, shiftKey: true }),
    ).toBe(false);
    expect(matchesHotkey('CommandOrControl+Enter', { ...base, ctrlKey: true, altKey: true })).toBe(
      false,
    );
    expect(matchesHotkey('CommandOrControl+Enter', { ...base, ctrlKey: true, repeat: true })).toBe(
      false,
    );
    expect(
      matchesHotkey('CommandOrControl+Enter', { ...base, ctrlKey: true, isComposing: true }),
    ).toBe(false);

    // Explicit Control vs Command
    expect(matchesHotkey('Control+Enter', { ...base, ctrlKey: true })).toBe(true);
    expect(matchesHotkey('Control+Enter', { ...base, metaKey: true })).toBe(false);
    expect(matchesHotkey('Command+Enter', { ...base, metaKey: true })).toBe(true);
    expect(matchesHotkey('Command+Enter', { ...base, ctrlKey: true })).toBe(false);

    // Plus literal and malformed bindings
    expect(parseHotkey('CommandOrControl++')).toEqual({
      key: '+',
      commandOrControl: true,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(parseHotkey('CommandOrControl+Shift+Return')?.key).toBe('enter');
    expect(parseHotkey('')).toBeNull();
    expect(parseHotkey('CommandOrControl+')).toBeNull();
    expect(parseHotkey('Control+')).toBeNull();
  });

  it('calls submitCheck in capture phase when board has focus, and ignores textarea focus', () => {
    const board = createFakeBoard();
    function Harness() {
      useCheckHotkey('CommandOrControl+Enter', () => board);
      return (
        <div>
          <div data-testid="board-surface" tabIndex={0}>
            <input aria-label="Число" />
          </div>
          <textarea aria-label="Повідомлення" />
        </div>
      );
    }

    render(<Harness />);
    const boardSurface = screen.getByTestId('board-surface');
    const numberInput = screen.getByLabelText('Число');
    const chatTextarea = screen.getByLabelText('Повідомлення');

    // Focus on board canvas
    act(() => {
      boardSurface.focus();
      fireEvent.keyDown(boardSurface, { key: 'Enter', ctrlKey: true });
    });
    expect(board.submitCheck).toHaveBeenCalledTimes(1);

    // Focus inside answer-frame input on board
    act(() => {
      numberInput.focus();
      fireEvent.keyDown(numberInput, { key: 'Enter', metaKey: true });
    });
    expect(board.submitCheck).toHaveBeenCalledTimes(2);

    // Repeat and IME composition ignored
    fireEvent.keyDown(boardSurface, { key: 'Enter', ctrlKey: true, repeat: true });
    fireEvent.keyDown(boardSurface, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(board.submitCheck).toHaveBeenCalledTimes(2);

    // Focus inside chat textarea keeps existing behaviour
    act(() => {
      chatTextarea.focus();
      fireEvent.keyDown(chatTextarea, { key: 'Enter', ctrlKey: true });
    });
    expect(board.submitCheck).toHaveBeenCalledTimes(2);
  });
});

describe('check hotkey and the board', () => {
  function setup(accelerator: string, submitted = true) {
    const submitCheck = vi.fn(() => submitted);
    const board = { submitCheck } as unknown as BoardHandle;
    function Harness() {
      useCheckHotkey(accelerator, () => board);
      return <div data-testid="surface" tabIndex={0} />;
    }
    render(<Harness />);
    // Excalidraw listens on `document`.
    const excalidraw = vi.fn();
    document.addEventListener('keydown', excalidraw);
    const press = (init: KeyboardEventInit) =>
      fireEvent.keyDown(screen.getByTestId('surface'), init);
    const dispose = () => document.removeEventListener('keydown', excalidraw);
    return { submitCheck, excalidraw, press, dispose };
  }

  it.each([true, false])('keeps the key from the board (submitted: %s)', (submitted) => {
    const { submitCheck, excalidraw, press, dispose } = setup('CommandOrControl+Enter', submitted);
    expect(press({ key: 'Enter', ctrlKey: true })).toBe(false);
    press({ key: 'Enter', ctrlKey: true, repeat: true });
    expect(submitCheck).toHaveBeenCalledTimes(1);
    expect(excalidraw).not.toHaveBeenCalled();
    press({ key: 'Enter' });
    expect(excalidraw).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('matches a letter binding by the physical key in the Ukrainian layout', () => {
    const { submitCheck, press, dispose } = setup('CommandOrControl+K');
    press({ key: 'л', code: 'KeyK', ctrlKey: true });
    expect(submitCheck).toHaveBeenCalledTimes(1);
    press({ key: 'д', code: 'KeyL', ctrlKey: true });
    // another Latin layout: the typed letter decides, not the physical key
    press({ key: 't', code: 'KeyK', ctrlKey: true });
    expect(submitCheck).toHaveBeenCalledTimes(1);
    dispose();
  });
});

describe('stop notifications and texts', () => {
  it('reports stopping before lesson:stop settles, and a failed stop', async () => {
    const stop = createDeferred<unknown>();
    const { api } = createFakeApi((channel) =>
      channel === 'lesson:start' ? START_RESPONSE : stop.promise,
    );
    const order: string[] = [];
    const store = new LessonStore(api, {
      onStopping: () => order.push('stopping'),
      onStopFailed: () => order.push('failed'),
      onSessionEnded: () => order.push('ended'),
    });
    await store.start('c1');
    const stopped = store.stop();
    expect(order).toEqual(['stopping']);
    stop.reject(new Error('[internal] x'));
    await stopped;
    expect(order).toEqual(['stopping', 'failed']);
  });

  it('tells to press «Стоп» first when the tutor session has ended', () => {
    expect(formatLessonCheckError(new Error('[session_ended] x'))).toContain(
      'натисни „Стоп“ і почни новий урок',
    );
  });
});

describe('toolbar in a narrow window', () => {
  // Measured in headless Electron at 800 px; jsdom has no layout, so the classes are pinned.
  it('lets the course list shrink and truncate while the buttons keep their size', async () => {
    const long = 'Дуже довга назва курсу '.repeat(5);
    const { api } = createFakeApi(() =>
      makeConfig([
        { id: 'a', title: long, manualDeadlines: [] },
        { id: 'b', title: 'Статистика', manualDeadlines: [] },
      ]),
    );
    const store = new LessonStore(api);
    const disconnect = store.connect();
    render(<LessonToolbar store={store} />);
    const select = await screen.findByRole('combobox');
    expect(select.classList).toContain('min-w-0');
    expect(select.classList).toContain('truncate');
    expect(select.parentElement?.classList).toContain('min-w-0');
    expect(screen.getByTestId('lesson-toolbar').classList).toContain('min-w-0');
    for (const name of ['Почати урок', 'Стоп']) {
      expect(screen.getByRole('button', { name }).classList).toContain('shrink-0');
    }
    disconnect();
  });
});
