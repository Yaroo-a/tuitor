import { describe, expect, it } from 'vitest';
import { cn } from '../lib';
import { buttonVariants } from './button';

describe('cn with the font sizes of the theme', () => {
  it('a small primary button keeps the text colour that contrasts with its background', () => {
    const classes = cn(buttonVariants({ variant: 'primary', size: 'sm' })).split(' ');
    expect(classes).toEqual(expect.arrayContaining(['bg-accent', 'text-accent-fg', 'text-small']));
    expect(classes).not.toContain('text-body');
  });

  it.each(['text-body', 'text-small', 'text-chat', 'text-brand', 'text-heading', 'text-title'])(
    '%s stands next to a colour',
    (size) => {
      expect(cn(size, 'text-fg-muted')).toBe(`${size} text-fg-muted`);
    },
  );
});
