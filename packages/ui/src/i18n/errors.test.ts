import {
  IpcErrorCode,
  LANGUAGES,
  LESSON_CHECK_ERROR_CODES,
  LESSON_LIFECYCLE_ERROR_CODES,
} from '@tutor/contracts';
import { describe, expect, it } from 'vitest';
import {
  formatCancelError,
  formatIpcError,
  formatLessonCheckError,
  formatLessonStartError,
  formatLessonStopError,
  formatPromptError,
} from './errors';
import { MESSAGES } from './messages';

const refusal = (code: string) =>
  new Error(`Error invoking remote method 'x': Error: [${code}] diagnostic /secret/path`);

const FORMATTERS = {
  start: formatLessonStartError,
  stop: formatLessonStopError,
  check: formatLessonCheckError,
  prompt: formatPromptError,
  cancel: formatCancelError,
};

describe.each(LANGUAGES)('refusals of main in %s', (language) => {
  const t = MESSAGES[language];

  it('every code has its own line without the code or the diagnostic', () => {
    for (const code of IpcErrorCode.options) {
      const line = formatIpcError(refusal(code))(t);
      expect(line, code).toBe(t.errors.codes[code]);
      expect(line.trim(), code).not.toBe('');
      for (const format of [formatIpcError, ...Object.values(FORMATTERS)]) {
        expect(format(refusal(code))(t), code).not.toMatch(/secret|diagnostic|_/);
      }
    }
  });

  it.each(['unknown_channel', 'not_invoke_channel', 'code_of_a_newer_main', 'toString'])(
    'a code that is not in the list gets the fallback: %s',
    (code) => {
      expect(formatIpcError(refusal(code))(t)).toBe(t.errors.unknown);
      for (const [context, format] of Object.entries(FORMATTERS)) {
        expect(format(refusal(code))(t)).toBe(t.errors[context as keyof typeof FORMATTERS].unknown);
      }
    },
  );

  it('an error without a code gets the fallback too', () => {
    for (const error of [new Error('boom at /home/x'), 'boom', null, undefined, { code: 'x' }]) {
      expect(formatIpcError(error)(t)).toBe(t.errors.unknown);
      expect(formatLessonStartError(error)(t)).toBe(t.errors.start.unknown);
    }
  });

  it('lesson requests: the codes of the channel by name, the rest by what was being done', () => {
    for (const code of LESSON_LIFECYCLE_ERROR_CODES) {
      expect(formatLessonStartError(refusal(code))(t)).toBe(t.errors.codes[code]);
      expect(formatLessonStopError(refusal(code))(t)).toBe(t.errors.codes[code]);
    }
    for (const code of LESSON_CHECK_ERROR_CODES) {
      const expected = code === 'session_ended' ? t.errors.check[code] : t.errors.codes[code];
      expect(formatLessonCheckError(refusal(code))(t)).toBe(expected);
    }
    expect(formatLessonCheckError(refusal('no_lesson'))(t)).toBe(t.errors.check.no_lesson);
    expect(formatLessonStartError(refusal('internal'))(t)).toBe(t.errors.start.unknown);
  });

  it('a line that names a button uses the caption of that button', () => {
    expect(t.errors.check.no_lesson).toContain(t.lesson.start);
    expect(t.errors.check.session_ended).toContain(t.lesson.stop);
    expect(t.errors.prompt.sessionEnded).toContain(t.lesson.stop);
    expect(t.errors.codes.no_verdict).toContain(t.answer.checkButton);
    expect(t.turn.sessionChanged).toContain(t.chat.retry);
    expect(t.turn.lessonStopped).toContain(t.chat.retry);
  });
});
