import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../lib';

export const buttonVariants = cva(
  'inline-flex cursor-pointer items-center justify-center gap-gap rounded-tt text-body font-control transition-colors ' +
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ' +
    'disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        primary: 'bg-accent text-accent-fg hover:bg-accent/90',
        subtle: 'bg-surface-2 text-fg hover:opacity-80',
        ghost: 'bg-transparent text-fg-muted hover:bg-surface-2 hover:text-fg',
      },
      size: {
        md: 'h-control px-pad-x-lg',
        sm: 'h-control-sm px-pad-x text-small',
        icon: 'size-control-icon',
      },
    },
    defaultVariants: { variant: 'subtle', size: 'md' },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  /** Render the child element instead of a <button> (Radix Slot). */
  asChild?: boolean;
}

export function Button({
  className,
  variant,
  size,
  asChild = false,
  type = 'button',
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      className={cn(buttonVariants({ variant, size }), className)}
      {...(asChild ? {} : { type })}
      {...props}
    />
  );
}
