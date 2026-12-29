// The short facts of a course: when something is due and how its materials are.
import type { CourseDeadlineView, CourseView } from '@tutor/contracts';
import { formatDate, formatDays } from '../i18n/format';
import type { Messages } from '../i18n/messages';
import { useLanguage } from '../i18n/use-language';
import { cn } from '../lib';
import { daysUntil, DUE_DAYS, nextDue, syncFact, type Due, type SyncFact } from './course-facts';

/** An exam is called by its kind, homework by its own name. */
export const dueName = (t: Messages, { kind, title }: CourseDeadlineView) =>
  kind === 'assignment' || kind === 'other' ? title : t.courses.due[kind];

/** The name is cut before the day is. */
export function DueText({ deadline, days }: Due) {
  const { t, language } = useLanguage();
  const name = dueName(t, deadline);
  return (
    <span className="flex min-w-0" title={deadline.title}>
      <span className="min-w-0 truncate">{name}</span>
      <span className="shrink-0 whitespace-pre"> {formatDays(language, days)}</span>
    </span>
  );
}

const dayOf = (iso: string) => {
  const date = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};

function useSyncText() {
  const { t, language } = useLanguage();
  return (fact: NonNullable<SyncFact>, now: Date) => {
    if (fact.state !== 'synced') return t.courses.sync[fact.state];
    const days = daysUntil(dayOf(fact.at), now);
    return t.courses.sync.synced(
      days === 0 || days === -1
        ? formatDays(language, days)
        : formatDate(language, new Date(fact.at)),
    );
  };
}

/** `short`: room for one line, the one that matters more. */
export function CourseLines({
  id,
  course,
  short,
}: {
  id: string;
  course: CourseView | undefined;
  short: boolean;
}) {
  const now = new Date();
  const syncText = useSyncText();
  if (!course) return null;
  const sync = syncFact(course.sources);
  const problem = sync?.state === 'needs_login' || sync?.state === 'failed';
  const next = nextDue(course.deadlines, now);
  const due = next && next.days <= DUE_DAYS ? next : null;
  const showSync = sync && (!short || problem || !due);
  const showDue = due && (!short || !showSync);
  if (!showSync && !showDue) return null;
  return (
    <span id={id} className="flex min-w-0 flex-col text-small text-fg-muted">
      {showSync && <span className={cn(problem && 'text-warn')}>{syncText(sync, now)}</span>}
      {showDue && (
        <span className="font-control text-warn">
          <DueText {...due} />
        </span>
      )}
    </span>
  );
}
