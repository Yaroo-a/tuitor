// Neutral Ukrainian labels and non-color symbols for the verdict overlay (BOARD-07,
// QUESTIONS п.20). Kept in one replaceable object so the host app or human design can adjust copy
// without changing overlay rendering logic.
import type { VerdictStatus } from '@tutor/contracts';

export interface VerdictLabels {
  /** Accessible label for the verdict overlay wrapper attached to an answer frame. */
  readonly overlayAria: string;
  /** Short neutral status labels per contract `VerdictStatus`. */
  readonly status: Readonly<Record<VerdictStatus, string>>;
  /** Non-color symbols paired with `status` so meaning never relies on color alone. */
  readonly statusSymbol: Readonly<Record<VerdictStatus, string>>;
  /** Notice shown when the student edited the answer after the verdict was displayed. */
  readonly staleNotice: string;
  /** Prefix/label for comments without a `region` (applies to the whole frame). */
  readonly wholeFrameLabel: string;
  /** Accessible label for the ordered comments list. */
  readonly commentsAria: string;
  /** Compact visual notice when more comments exist than fit inside the panel height cap. */
  readonly moreComments: (hiddenCount: number) => string;
  /** Button that opens a verdict which does not fit into its place. */
  readonly expand: string;
  /** The same button while the verdict is open. */
  readonly collapse: string;
}

export interface PartialVerdictLabels extends Partial<
  Omit<VerdictLabels, 'status' | 'statusSymbol'>
> {
  readonly status?: Partial<Record<VerdictStatus, string>> | undefined;
  readonly statusSymbol?: Partial<Record<VerdictStatus, string>> | undefined;
}

export const DEFAULT_VERDICT_LABELS: VerdictLabels = {
  overlayAria: 'Вердикт',
  status: {
    correct: 'Правильно',
    partial: 'Частково',
    wrong: 'Ще ні',
  },
  statusSymbol: {
    correct: '✓',
    partial: '◐',
    wrong: '↺',
  },
  staleNotice: 'Відповідь змінено після перевірки',
  wholeFrameLabel: 'Увесь фрейм',
  commentsAria: 'Коментарі до відповіді',
  moreComments: (hiddenCount) => `Ще коментарів: ${hiddenCount}`,
  expand: 'Показати все',
  collapse: 'Згорнути',
};

/** Texts of the fold button in the language of the board, for hosts that do not give their own. */
export function verdictFoldLabels(langCode: string): Pick<VerdictLabels, 'expand' | 'collapse'> {
  if (langCode.toLowerCase().startsWith('uk')) {
    const { expand, collapse } = DEFAULT_VERDICT_LABELS;
    return { expand, collapse };
  }
  return { expand: 'Show all', collapse: 'Collapse' };
}

/** Merge optional caller overrides over `DEFAULT_VERDICT_LABELS`. */
export function resolveVerdictLabels(overrides?: PartialVerdictLabels): VerdictLabels {
  if (!overrides) return DEFAULT_VERDICT_LABELS;
  return {
    ...DEFAULT_VERDICT_LABELS,
    ...overrides,
    status: {
      ...DEFAULT_VERDICT_LABELS.status,
      ...overrides.status,
    },
    statusSymbol: {
      ...DEFAULT_VERDICT_LABELS.statusSymbol,
      ...overrides.statusSymbol,
    },
  };
}
