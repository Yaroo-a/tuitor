import { useId, type InputHTMLAttributes } from 'react';
import { Icon, type IconName } from '../icons/icon';
import { cn } from '../lib';

export interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: string;
  /** The label is only read out: for a search field with a placeholder. */
  labelHidden?: boolean;
  hint?: string | undefined;
  /** What is wrong with the value; replaces the hint. */
  error?: string | undefined;
  icon?: IconName;
}

/** A labelled text field with a hint or an error under it. */
export function Field({
  label,
  labelHidden = false,
  hint,
  error,
  icon,
  className,
  ...props
}: FieldProps) {
  const id = useId();
  const noteId = useId();
  const note = error ?? hint;
  return (
    <div className={cn('flex flex-col gap-pad-xs', className)}>
      <label htmlFor={id} className={labelHidden ? 'sr-only' : 'font-control text-body'}>
        {label}
      </label>
      <div className="relative">
        {icon !== undefined && (
          <span className="pointer-events-none absolute inset-y-0 left-pad-x flex items-center text-fg-muted">
            <Icon name={icon} />
          </span>
        )}
        <input
          id={id}
          type="text"
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={note === undefined ? undefined : noteId}
          className={cn(
            'h-field w-full rounded-tt bg-surface px-pad-x text-body text-fg shadow-field focus-ring',
            'placeholder:text-fg-muted disabled:bg-sunken disabled:text-fg-muted',
            icon !== undefined && 'pl-field',
            error !== undefined && 'shadow-invalid',
          )}
          {...props}
        />
      </div>
      {note !== undefined && (
        <p
          id={noteId}
          className={cn('text-small', error === undefined ? 'text-fg-muted' : 'text-danger')}
        >
          {note}
        </p>
      )}
    </div>
  );
}
