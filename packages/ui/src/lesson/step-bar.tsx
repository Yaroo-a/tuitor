// What to do now and «Next», above the field of the chat. Main decides what is shown
// (`lesson:state`); the other actions of a lesson come here with UI-37.
import type { LessonViewState } from '@tutor/contracts';
import { useId, useLayoutEffect, useRef } from 'react';
import { Button } from '../components/button';
import { useLanguage } from '../i18n/use-language';
import { cn } from '../lib';
import type { LessonState, LessonStore } from './lesson-store';

export interface StepBarProps {
  view: LessonViewState;
  status: LessonState['nextStatus'];
  store: LessonStore;
  /** In the folded column there is room for the button only. */
  folded: boolean;
  /** Under the board: the line and the button share a row. */
  over: boolean;
  /** Every line is taken from the board: the words are only heard. */
  low: boolean;
}

export function offersNext(view: LessonViewState | null): boolean {
  return Boolean(
    view?.controls?.includes('next') && view.stages.some((s) => s.status === 'current'),
  );
}

export function StepBar({ view, status, store, folded, over, low }: StepBarProps) {
  const {
    t: { lesson },
  } = useLanguage();
  const nowId = useId();
  const bar = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const now = view.pause ? lesson.paused : view.now && lesson.phases[view.now];
  const next = offersNext(view);
  const waiting = status === 'pending' || status === 'moved';
  const quiet = low || folded;

  // The button leaves while the tutor works. A student on the keyboard waits for it on the bar.
  const held = !next && button.current !== null && document.activeElement === button.current;
  useLayoutEffect(() => {
    if (held) bar.current?.focus();
    else if (next && document.activeElement === bar.current) button.current?.focus();
  }, [held, next]);

  return (
    <div
      ref={bar}
      role="group"
      tabIndex={-1}
      aria-labelledby={now ? nowId : undefined}
      aria-label={now ? undefined : lesson.title}
      data-testid="step-bar"
      className={cn(
        'rounded-tt-sm focus-ring',
        folded
          ? 'mx-pad-x mt-auto mb-pad-x flex flex-col gap-gap'
          : 'flex flex-wrap items-center gap-x-pad-x gap-y-pad-xs px-chat',
        !folded && (next || (now && !low)) && (over ? 'pt-pad-xs' : 'py-pad-xs'),
      )}
    >
      {now && (
        <div
          className={cn(
            'flex min-w-0 items-baseline gap-pad-x text-small',
            !over && 'w-full',
            quiet && 'sr-only',
          )}
        >
          <p id={nowId} role="status" className="min-w-0 flex-1">
            <span className="text-fg-muted">{lesson.now}</span>{' '}
            <span className="font-control text-fg">{now}</span>
          </p>
          {view.minutesLeft !== undefined && !view.pause && (
            <span title={lesson.minutesLeftHint} className="shrink-0 text-fg-muted">
              {lesson.minutesLeft(view.minutesLeft)}
            </span>
          )}
        </div>
      )}
      {next && status && !waiting && (
        <p role="alert" className={cn('text-small text-fg', over ? 'min-w-0 flex-1' : 'w-full')}>
          {lesson.nextError[status]}
        </p>
      )}
      {next && (
        <Button
          ref={button}
          variant="primary"
          size={folded ? 'md' : 'sm'}
          // `disabled` would drop the focus; the store ignores a second click.
          aria-disabled={waiting}
          className={cn(
            over ? 'ml-auto' : 'w-full',
            folded && 'h-auto min-h-control px-pad-xs py-pad text-small whitespace-normal',
            waiting && 'cursor-default bg-sunken text-fg-muted hover:bg-sunken',
          )}
          onClick={() => void store.next(view)}
        >
          {lesson.next}
        </Button>
      )}
    </div>
  );
}
