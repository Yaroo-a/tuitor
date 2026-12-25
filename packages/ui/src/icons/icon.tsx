import { createElement } from 'react';
import { cn } from '../lib';
import { LUCIDE, type IconNode } from './lucide';

export type IconName = keyof typeof LUCIDE;

export interface IconProps {
  name: IconName;
  size?: 'sm' | 'md' | 'lg';
  className?: string | undefined;
}

const SIZES = { sm: 'size-icon-sm', md: 'size-icon', lg: 'size-icon-lg' };

/** A line icon next to a text or inside a named button: never the only name of a control. */
export function Icon({ name, size = 'md', className }: IconProps) {
  const node: IconNode = LUCIDE[name];
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-icon={name}
      className={cn('tt-icon', SIZES[size], className)}
    >
      {node.map(([tag, attributes], index) => createElement(tag, { key: index, ...attributes }))}
    </svg>
  );
}
