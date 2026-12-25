import type { HTMLAttributes } from 'react';
import { cn } from '../lib';

const TONES = {
  plain: { card: 'bg-surface', title: 'text-fg' },
  ok: { card: 'bg-ok-soft', title: 'text-ok' },
  /** "Not yet", never an error. */
  no: { card: 'bg-no-soft', title: 'text-no' },
  warn: { card: 'bg-warn-soft', title: 'text-warn' },
};

export interface CardProps extends HTMLAttributes<HTMLElement> {
  tone?: keyof typeof TONES;
  /** Its colour repeats the tone, so the words must say it too. */
  heading?: string;
}

/** A block that asks for an answer or tells a result. The border is the tone itself. */
export function Card({ tone = 'plain', heading, className, children, ...props }: CardProps) {
  return (
    <section
      className={cn(
        'flex flex-col gap-gap rounded-card p-card text-fg',
        TONES[tone].card,
        className,
      )}
      {...props}
    >
      {heading !== undefined && (
        <h2 className={cn('font-title text-heading', TONES[tone].title)}>{heading}</h2>
      )}
      {children}
    </section>
  );
}
