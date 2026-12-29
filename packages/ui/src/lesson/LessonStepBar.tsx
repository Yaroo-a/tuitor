import type { LessonViewState } from '@tutor/contracts';
import { Button } from '../components/button';
import { useLanguage } from '../i18n/use-language';
import { cn } from '../lib';
import type { LessonState, LessonStore } from './lesson-store';

interface StepBarProps {
  view: LessonViewState;
  status: LessonState['nextStatus'];
  store: LessonStore;
  folded: boolean;
  narrow: boolean;
  low: boolean;
}

export function LessonStepBar({ view, status, store, folded, narrow, low }: StepBarProps) {
  const {
    t: { lesson },
  } = useLanguage();
  const now = view.pause ? lesson.paused : view.now && lesson.phases[view.now];
  const next = view.controls?.includes('next') && view.stages.some((s) => s.status === 'current');
  if (!next && (!now || folded)) return null;
  const busy = status === 'pending' || status === 'moved';

  return (
    <div
      className={cn(
        folded
          ? 'mx-pad-x mt-auto mb-pad-x flex flex-col gap-gap'
          : 'flex flex-wrap items-center gap-x-pad-x gap-y-pad-xs px-chat pt-pad-xs',
        !folded && !narrow && 'pb-pad-xs',
      )}
    >
      {now && (
        <p
          role="status"
          className={cn('min-w-0 text-small', !narrow && 'w-full', (low || folded) && 'sr-only')}
        >
          <span className="text-fg-muted">{lesson.now}</span>{' '}
          <span className="font-control text-fg">{now}</span>
        </p>
      )}
      {next && status && !busy && (
        <p role="alert" className="w-full text-small text-fg">
          {lesson.nextError[status]}
        </p>
      )}
      {next && (
        <Button
          variant="primary"
          size="sm"
          className={cn(
            narrow ? 'ml-auto' : 'w-full',
            folded && 'h-auto min-h-control px-pad-xs py-pad whitespace-normal',
          )}
          disabled={busy}
          onClick={() => void store.next(view)}
        >
          {lesson.next}
        </Button>
      )}
    </div>
  );
}
