import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes, Ref } from 'react';
import { cn } from '../lib';

export const buttonVariants = cva(
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-gap rounded-tt font-control ' +
    'whitespace-nowrap text-body transition-colors focus-ring active:translate-y-px ' +
    'disabled:pointer-events-none disabled:bg-sunken disabled:text-fg-muted disabled:shadow-none',
  {
    variants: {
      variant: {
        /** The main action: one per screen or card. */
        primary: 'bg-accent text-accent-fg hover:bg-accent-hover',
        subtle:
          'bg-surface text-fg shadow-outline hover:bg-leaf hover:text-leaf-fg hover:shadow-none',
        ghost: 'bg-transparent text-fg-muted hover:bg-sunken hover:text-fg',
        /** What cannot be undone. */
        danger: 'bg-surface text-danger shadow-outline hover:bg-sunken',
        /** On the dark block of the lesson to go on with. */
        hero: 'bg-hero-btn text-hero-btn-fg hover:opacity-90',
        heroSubtle: 'bg-transparent text-hero-fg shadow-hero hover:opacity-80',
      },
      size: {
        md: 'h-control px-pad-x-lg',
        sm: 'h-control-sm rounded-tt-sm px-pad-x text-small',
        lg: 'h-control-lg px-chat text-chat',
        icon: 'size-control',
      },
    },
    defaultVariants: { variant: 'subtle', size: 'md' },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  /** Render the child element instead of a <button> (Radix Slot). */
  asChild?: boolean;
  ref?: Ref<HTMLButtonElement>;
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
