import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/** Our font sizes (styles.css): without them `text-small` is taken for a colour and drops one. */
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ['body', 'small', 'path', 'title'] } },
});

/** Joins class names and resolves conflicting Tailwind utilities. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
