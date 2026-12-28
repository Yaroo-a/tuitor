import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/** Our names from styles.css: without them `text-small` is taken for a colour and drops one. */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      spacing: ['control', 'control-sm', 'control-lg'],
      text: ['hero', 'title', 'heading', 'brand', 'chat', 'body', 'small'],
      shadow: ['float', 'outline', 'field', 'invalid', 'sheet'],
      radius: ['tt-sm', 'tt', 'tt-lg', 'tail', 'card', 'dialog'],
    },
  },
});

/** Joins class names and resolves conflicting Tailwind utilities. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
