import type { HTMLAttributes } from 'react';
import { cn } from '../lib';

/** Surface block without a border: separation comes from the surface colour. */
export function Panel({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <section className={cn('rounded-tt bg-surface text-fg shadow-tt', className)} {...props} />
  );
}
