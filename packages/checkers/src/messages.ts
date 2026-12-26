// Student-facing verdict texts of the local checkers in every tutor language (LESSON-11, п.37).
// The contract `Verdict` carries ready text, not codes, so the text is made here, in the language
// of the lesson. Texts never contain the expected answer.
import { Language } from '@tutor/contracts';
import type { ShiftDirection } from '@tutor/contracts';

/** Verdict language when the caller names none. */
export const DEFAULT_VERDICT_LANGUAGE: Language = 'uk';

export interface VerdictMessage {
  readonly summary: string;
  readonly comment?: string;
}

export interface VerdictMessages {
  readonly numberCorrect: VerdictMessage;
  readonly numberWrong: VerdictMessage;
  readonly numberEmpty: VerdictMessage;
  readonly numberNonFinite: VerdictMessage;
  readonly numberAmbiguousSeparator: VerdictMessage;
  readonly numberInvalidFormat: VerdictMessage;
  readonly numberUnitMismatch: (actual: string, expected: string) => VerdictMessage;
  readonly numberUnexpectedUnit: (actual: string) => VerdictMessage;
  readonly directionCorrect: (direction: ShiftDirection) => VerdictMessage;
  /** One neutral text for every wrong direction, so that it does not hint at the answer. */
  readonly directionWrong: VerdictMessage;
  readonly directionNotOffered: (direction: ShiftDirection) => VerdictMessage;
  readonly choiceCorrect: VerdictMessage;
  readonly choiceWrong: VerdictMessage;
  readonly choiceUnknownOption: VerdictMessage;
}

const DIRECTIONS_UK: Readonly<Record<ShiftDirection, string>> = {
  left: 'ліворуч',
  right: 'праворуч',
  up: 'вгору',
  down: 'вниз',
  none: 'без зміщення',
};

const DIRECTIONS_EN: Readonly<Record<ShiftDirection, string>> = {
  left: 'left',
  right: 'right',
  up: 'up',
  down: 'down',
  none: 'no shift',
};

export const VERDICT_MESSAGES: Readonly<Record<Language, VerdictMessages>> = {
  uk: {
    numberCorrect: { summary: 'Правильна числова відповідь.' },
    numberWrong: {
      summary: 'Число не збігається з очікуваним.',
      comment: 'Значення виходить за межі допустимої похибки.',
    },
    numberEmpty: { summary: 'Порожня відповідь.', comment: 'Введіть числове значення.' },
    numberNonFinite: {
      summary: 'Некоректне числове значення.',
      comment: 'Відповідь має бути скінченним числом (не NaN і не нескінченність).',
    },
    numberAmbiguousSeparator: {
      summary: 'Неоднозначний роздільник у числі.',
      comment:
        'Запишіть число без коми чи крапки як роздільника тисяч (для тисяч використовуйте пробіл або пишіть цифри разом).',
    },
    numberInvalidFormat: {
      summary: 'Не вдалося розпізнати число.',
      comment:
        'Перевірте формат числа (десяткова кома або крапка, пробіл між розрядами, знак «−»).',
    },
    numberUnitMismatch: (actual, expected) => ({
      summary: 'Невідповідні одиниці вимірювання.',
      comment: `Отримано «${actual}», очікується «${expected}» (без конвертації).`,
    }),
    numberUnexpectedUnit: (actual) => ({
      summary: 'Зайві одиниці вимірювання.',
      comment: `Отримано «${actual}», але ця задача очікує число без одиниць вимірювання.`,
    }),
    directionCorrect: (direction) => ({
      summary:
        direction === 'none'
          ? 'Правильно: крива не зміщується.'
          : `Правильно: напрямок «${DIRECTIONS_UK[direction]}».`,
    }),
    directionWrong: { summary: 'Напрямок неправильний. Спробуй ще раз або візьми підказку.' },
    directionNotOffered: (direction) => ({
      summary: 'Обраний напрямок відсутній серед запропонованих.',
      comment: `Напрямок «${DIRECTIONS_UK[direction]}» не входить до варіантів цієї задачі.`,
    }),
    choiceCorrect: { summary: 'Правильний варіант відповіді.' },
    choiceWrong: {
      summary: 'Неправильний варіант відповіді.',
      comment: 'Спробуйте переглянути умову задачі та інші варіанти.',
    },
    choiceUnknownOption: {
      summary: 'Обраний варіант відсутній у списку відповідей.',
      comment: 'Ідентифікатор варіанта не належить до запропонованих опцій.',
    },
  },
  en: {
    numberCorrect: { summary: 'Correct number.' },
    numberWrong: {
      summary: 'The number does not match the expected one.',
      comment: 'The value is outside the allowed tolerance.',
    },
    numberEmpty: { summary: 'The answer is empty.', comment: 'Enter a number.' },
    numberNonFinite: {
      summary: 'This is not a valid number.',
      comment: 'The answer must be a finite number (not NaN or infinity).',
    },
    numberAmbiguousSeparator: {
      summary: 'The separator in the number is ambiguous.',
      comment:
        'Do not use a comma or a dot to separate thousands (use a space or write the digits together).',
    },
    numberInvalidFormat: {
      summary: 'The number could not be read.',
      comment:
        'Check the number format (decimal comma or dot, a space between thousands, the “−” sign).',
    },
    numberUnitMismatch: (actual, expected) => ({
      summary: 'The unit does not match.',
      comment: `Got “${actual}”, expected “${expected}” (units are not converted).`,
    }),
    numberUnexpectedUnit: (actual) => ({
      summary: 'A unit is not needed here.',
      comment: `Got “${actual}”, but this task expects a number without a unit.`,
    }),
    directionCorrect: (direction) => ({
      summary:
        direction === 'none'
          ? 'Correct: the curve does not shift.'
          : `Correct: the direction is “${DIRECTIONS_EN[direction]}”.`,
    }),
    directionWrong: { summary: 'The direction is wrong. Try again or take a hint.' },
    directionNotOffered: (direction) => ({
      summary: 'The chosen direction is not among the offered ones.',
      comment: `The direction “${DIRECTIONS_EN[direction]}” is not an option in this task.`,
    }),
    choiceCorrect: { summary: 'Correct option.' },
    choiceWrong: {
      summary: 'Wrong option.',
      comment: 'Read the task and the other options again.',
    },
    choiceUnknownOption: {
      summary: 'The chosen option is not in the list of answers.',
      comment: 'The option id does not belong to the offered options.',
    },
  },
};

/** Texts in `language`; an unknown language is a caller error and throws. */
export function verdictMessages(language: Language = DEFAULT_VERDICT_LANGUAGE): VerdictMessages {
  return VERDICT_MESSAGES[Language.parse(language)];
}
