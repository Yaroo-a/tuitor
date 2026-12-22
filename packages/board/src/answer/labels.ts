// Replaceable UI labels for the answer-frame overlay (DESIGN OWNERSHIP: QUESTIONS п.20).
// Ukrainian defaults are kept here in one object so the host app or human design can override
// any text without modifying widget code.
import type { Confidence, ShiftDirection } from '@tutor/contracts';

export interface AnswerFrameLabels {
  /** Accessible label for the answer frame overlay region. */
  readonly answerFrameAria: string;
  /** Label for the numeric answer input. */
  readonly numberInputLabel: string;
  /** Placeholder shown in an empty numeric input. */
  readonly numberInputPlaceholder: string;
  /** Accessible error message when numeric input is ambiguous (e.g. "1,000"). */
  readonly numberAmbiguousError: string;
  /** Accessible error message when numeric input is invalid or non-finite. */
  readonly numberInvalidError: string;
  /** Accessible group label for shift-direction buttons. */
  readonly directionsGroupLabel: string;
  /** Button captions for each `ShiftDirection` from the contract. */
  readonly directions: Readonly<Record<ShiftDirection, string>>;
  /** Legend / accessible group label for multiple-choice options. */
  readonly choiceGroupLabel: string;
  /** Accessible group label for confidence radio buttons. */
  readonly confidenceGroupLabel: string;
  /** Captions for each `Confidence` level from the contract. */
  readonly confidence: Readonly<Record<Confidence, string>>;
  /** Submit button label when idle. */
  readonly checkButton: string;
  /** Submit button label while a check request is pending. */
  readonly checkPending: string;
}

export interface PartialAnswerFrameLabels extends Partial<
  Omit<AnswerFrameLabels, 'directions' | 'confidence'>
> {
  readonly directions?: Partial<Record<ShiftDirection, string>> | undefined;
  readonly confidence?: Partial<Record<Confidence, string>> | undefined;
}

export const DEFAULT_ANSWER_FRAME_LABELS: AnswerFrameLabels = {
  answerFrameAria: 'Твоя відповідь',
  numberInputLabel: 'Відповідь',
  numberInputPlaceholder: 'Введіть число',
  numberAmbiguousError: 'Неоднозначний формат числа (уникайте роздільника тисяч)',
  numberInvalidError: 'Введіть коректне число',
  directionsGroupLabel: 'Напрямок зсуву',
  directions: {
    left: 'Ліворуч',
    right: 'Праворуч',
    up: 'Вгору',
    down: 'Вниз',
    none: 'Без змін',
  },
  choiceGroupLabel: 'Варіант відповіді',
  confidenceGroupLabel: 'Впевненість',
  confidence: {
    confident: 'Впевнено',
    unsure: 'Не дуже',
    guessing: 'Вгадую',
  },
  checkButton: 'Перевір',
  checkPending: 'Перевіряю…',
};

/** Merge optional caller overrides over `DEFAULT_ANSWER_FRAME_LABELS`. */
export function resolveAnswerFrameLabels(overrides?: PartialAnswerFrameLabels): AnswerFrameLabels {
  if (!overrides) return DEFAULT_ANSWER_FRAME_LABELS;
  return {
    ...DEFAULT_ANSWER_FRAME_LABELS,
    ...overrides,
    directions: {
      ...DEFAULT_ANSWER_FRAME_LABELS.directions,
      ...overrides.directions,
    },
    confidence: {
      ...DEFAULT_ANSWER_FRAME_LABELS.confidence,
      ...overrides.confidence,
    },
  };
}
