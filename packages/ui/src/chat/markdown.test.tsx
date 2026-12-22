// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import katex from 'katex';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Markdown } from './markdown';
import { MessageBoundary } from './message-boundary';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const formulas = (text: string) => {
  const { container } = render(<Markdown text={text} />);
  const tex = [...container.querySelectorAll('annotation')].map((a) => a.textContent);
  return { container, tex };
};

describe('Markdown dollars (pandoc rule)', () => {
  it.each([
    'Ціна $5, а стала $10.',
    'Діапазон $5–$10 за штуку.',
    'Від $5-$10 до $15 - $20.',
    'Виручка $100 і витрати $80, прибуток $ 20.',
    '| $5 | $10 |',
  ])('keeps prices as text: %s', (text) => {
    const { container, tex } = formulas(text);
    expect(tex).toEqual([]);
    expect(container.textContent).toContain(text.replaceAll('|', '').trim().split(' ')[0]);
    expect(container.textContent).toContain('$');
    expect(container.textContent).not.toContain('\\');
  });

  it.each([
    ['Попит: $P = a - bQ$.', ['P = a - bQ']],
    ['За ціни $5 попит $Q_d$ падає до $10.', ['Q_d']],
    ['Маємо $2x+1$, а коштує $7', ['2x+1']],
    ['$$ 5 + x $$', ['5 + x']],
  ])('renders formulas: %s', (text, expected) => {
    expect(formulas(text).tex.map((t) => t?.trim())).toEqual(expected);
  });

  it('keeps the whole sentence with prices', () => {
    const { container } = formulas('Ціна $5, а стала $10.');
    expect(container.textContent?.trim()).toBe('Ціна $5, а стала $10.');
  });

  it('leaves dollars in code untouched', () => {
    const { container, tex } = formulas(
      'Ось `$5 $x$` і \\$y\\$:\n\n```sh\necho $HOME\n```\n\n    cost $3\n',
    );
    expect(tex).toEqual([]);
    const code = [...container.querySelectorAll('code')].map((c) => c.textContent?.trim());
    expect(code).toEqual(['$5 $x$', 'echo $HOME', 'cost $3']);
    expect(container.textContent).toContain('$y$');
  });
});

describe('Markdown cannot crash the app', () => {
  it.each([
    ['nested braces', `$${'{'.repeat(5000)}x${'}'.repeat(5000)}$`],
    ['nested sqrt', `$${'\\sqrt{'.repeat(3000)}x${'}'.repeat(3000)}$`],
    ['sqrt chain', `$${'\\sqrt'.repeat(3000)} x$`],
    ['nested quotes', `${'>'.repeat(5000)} x`],
    ['spaced quotes', `${'> '.repeat(5000)}x`],
    ['nested list', `${'- '.repeat(5000)}x`],
    ['huge message', 'a'.repeat(200_000)],
  ])('%s', (_name, text) => {
    const { container } = render(<Markdown text={text} />);
    expect(container.textContent).toContain('x'.repeat(text.includes('x') ? 1 : 0));
    expect(container.querySelector('.katex')).toBeNull();
  });

  it('shows the source of a formula KaTeX throws on', () => {
    vi.spyOn(katex, 'renderToString').mockImplementation(() => {
      throw new RangeError('Maximum call stack size exceeded');
    });
    const { container } = render(<Markdown text="Формула $x+1$ тут" />);
    expect(container.querySelector('code')?.textContent).toBe('x+1');
    expect(container.textContent).toContain('тут');
  });

  it('falls back to plain text when rendering a message throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Broken = (): never => {
      throw new RangeError('Maximum call stack size exceeded');
    };
    render(
      <>
        <MessageBoundary text="<b>сирий</b>">
          <Broken />
        </MessageBoundary>
        <p>дошка</p>
      </>,
    );
    expect(screen.getByText('<b>сирий</b>')).toBeTruthy();
    expect(screen.getByText('дошка')).toBeTruthy();
  });
});
