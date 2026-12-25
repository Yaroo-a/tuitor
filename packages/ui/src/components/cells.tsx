import { cn } from '../lib';

export interface CellsProps {
  /** What the cells count, with the numbers: read instead of them. */
  label: string;
  value: number;
  total: number;
  /** Index of the outlined cell: the step the student is on. */
  current?: number;
  /** The colour comes from the text colour. */
  className?: string;
}

/** Progress in pixel cells: steps, experience, a limit, mastery. */
export function Cells({ label, value, total, current, className }: CellsProps) {
  return (
    <span role="img" aria-label={label} className={cn('inline-flex gap-cell-gap', className)}>
      {Array.from({ length: Math.max(0, Math.floor(total)) }, (_, index) => {
        const state = index < value ? 'full' : index === current ? 'current' : 'empty';
        return (
          <i
            key={index}
            data-cell={state}
            className={cn(
              'size-cell',
              state === 'full' && 'bg-current',
              state === 'current' && 'border-2 border-current',
              state === 'empty' && 'bg-current opacity-25',
            )}
          />
        );
      })}
    </span>
  );
}
