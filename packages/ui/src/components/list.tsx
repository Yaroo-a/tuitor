import type { HTMLAttributes, ReactNode } from 'react';
import { Icon, type IconName } from '../icons/icon';
import { cn } from '../lib';

/** Rows of one kind: lessons, materials, sources. */
export function List({ className, ...props }: HTMLAttributes<HTMLUListElement>) {
  return (
    <ul className={cn('divide-y divide-line rounded-tt-lg bg-surface', className)} {...props} />
  );
}

export interface ListRowProps {
  icon?: IconName;
  title: string;
  /** Second line. `attention` marks one that asks for something. */
  note?: ReactNode;
  attention?: boolean;
  /** Short fact on the right, e.g. a date. */
  meta?: ReactNode;
  /** Makes the row open something: the whole row can be clicked. */
  onSelect?: () => void;
  /** Buttons of the row; they work on their own. */
  actions?: ReactNode;
}

export function ListRow({
  icon,
  title,
  note,
  attention = false,
  meta,
  onSelect,
  actions,
}: ListRowProps) {
  return (
    <li
      className={cn(
        'relative flex items-center gap-pad-x px-pad-x-lg py-pad first:rounded-t-tt-lg last:rounded-b-tt-lg',
        onSelect !== undefined && 'transition-colors hover:bg-sunken',
      )}
    >
      {icon !== undefined && <Icon name={icon} className="text-fg-muted" />}
      <div className="min-w-0 flex-1">
        {onSelect === undefined ? (
          <p className="truncate font-title text-body" title={title}>
            {title}
          </p>
        ) : (
          <button
            type="button"
            title={title}
            onClick={onSelect}
            // The click area is the whole row; the row's own actions stand above it.
            className="block max-w-full cursor-pointer truncate rounded-tt-sm text-left font-title text-body focus-ring after:absolute after:inset-0"
          >
            {title}
          </button>
        )}
        {note !== undefined && (
          <p className={cn('text-small', attention ? 'font-control text-warn' : 'text-fg-muted')}>
            {note}
          </p>
        )}
      </div>
      {meta !== undefined && (
        <span className="shrink-0 whitespace-nowrap text-small text-fg-muted">{meta}</span>
      )}
      {actions !== undefined && <div className="relative flex shrink-0 gap-pad-xs">{actions}</div>}
      {actions === undefined && onSelect !== undefined && (
        <Icon name="chevron-right" className="text-fg-muted" />
      )}
    </li>
  );
}
