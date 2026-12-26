// @vitest-environment jsdom
import type { BoardProps } from '@tutor/board';
import { DEFAULT_APP_CONFIG, redactConfigSecrets, type Language } from '@tutor/contracts';
import { cleanup, render, waitFor } from '@testing-library/react';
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
