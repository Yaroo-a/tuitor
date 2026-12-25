import { readFileSync } from 'node:fs';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./asset-path', () => ({}));
vi.mock('@excalidraw/excalidraw/index.css', () => ({}));
vi.mock('./board.css', () => ({}));
vi.mock('@excalidraw/excalidraw', () => ({
  CaptureUpdateAction: { NEVER: 'NEVER', IMMEDIATELY: 'IMMEDIATELY', EVENTUALLY: 'EVENTUALLY' },
  convertToExcalidrawElements: () => [],
  exportToBlob: vi.fn(() => Promise.resolve(new Blob())),
  newElementWith: <T extends object>(el: T, updates: Partial<T>): T => ({ ...el, ...updates }),
  mutateElement: () => {},
  viewportCoordsToSceneCoords: () => ({ x: 0, y: 0 }),
  MainMenu: Object.assign(
    ({ children }: { children?: ReactNode }) =>
      createElement('div', { className: 'main-menu' }, children),
    {
      DefaultItems: {
        ClearCanvas: () => null,
        ChangeCanvasBackground: () => null,
      },
    },
  ),
  Excalidraw: ({ children }: { children?: ReactNode }) =>
    createElement('div', { className: 'excalidraw' }, children),
}));

import { Board } from './Board';

const readBoardCss = () =>
  readFileSync(new URL('./board.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function parseCustomProps(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\}`).exec(css);
  if (!match) throw new Error(`Missing CSS block for selector "${selector}"`);
  const body = match[1] ?? '';
  const props: Record<string, string> = {};
  for (const decl of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    const key = decl[1];
    const value = decl[2];
    if (key && value) props[key.toLowerCase()] = value.trim();
  }
  return props;
}

function relativeLuminance(hex: string): number {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) throw new Error(`Expected #rrggbb hex colour, got "${hex}"`);
  const linear = (s: string) => {
    const c = parseInt(s, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * linear(m[1] ?? '00') + 0.7152 * linear(m[2] ?? '00') + 0.0722 * linear(m[3] ?? '00')
  );
}

function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe('BOARD-15 board.css palette, contrast, Excalidraw overrides, and layout rules', () => {
  const css = readBoardCss();
  const light = parseCustomProps(css, '.tutor-board');
  const dark = parseCustomProps(css, ".tutor-board[data-theme='dark']");

  const expectedPalette = {
    '--tutor-accent': ['#2d5047', '#aaca82'],
    '--tutor-accent-hover': ['#24413f', '#bcd997'],
    '--tutor-accent-text': ['#fbfbe8', '#16221f'],
    '--tutor-leaf': ['#cfe2ae', '#3a5240'],
    '--tutor-leaf-text': ['#24413f', '#e3eebd'],
    '--tutor-island-hover': ['#eef2e6', '#2f3d38'],
    '--tutor-island-bg': ['#ffffff', '#222d2a'],
    '--tutor-line': ['#d0dac1', '#34433e'],
    '--tutor-text': ['#1b2a28', '#e7ecdd'],
    '--tutor-muted': ['#53635b', '#a3b1a6'],
    '--tutor-student': ['#2b568f', '#a5c6ec'],
    '--tutor-student-soft': ['#dce6f0', '#273a50'],
    '--tutor-ok': ['#33692f', '#b4d68c'],
    '--tutor-ok-soft': ['#d5e7be', '#2c4430'],
    '--tutor-not-yet': ['#8a4b26', '#e5b08a'],
    '--tutor-not-yet-soft': ['#f1e2d3', '#443225'],
    '--tutor-danger': ['#a03a28', '#f0a090'],
    '--tutor-focus': ['#2f6f9f', '#8fc1e8'],
  } as const;

  it('defines the exact light and dark palette tokens', () => {
    for (const [token, [lightHex, darkHex]] of Object.entries(expectedPalette)) {
      expect(light[token]?.toLowerCase(), `light ${token}`).toBe(lightHex);
      expect(dark[token]?.toLowerCase(), `dark ${token}`).toBe(darkHex);
    }
  });

  it('meets WCAG AA (>= 4.5:1) contrast for all text pairs in both themes', () => {
    const pairs: readonly (readonly [string, string])[] = [
      ['--tutor-text', '--tutor-island-bg'],
      ['--tutor-muted', '--tutor-island-bg'],
      ['--tutor-accent-text', '--tutor-accent'],
      ['--tutor-leaf-text', '--tutor-leaf'],
      ['--tutor-student', '--tutor-island-bg'],
      ['--tutor-student', '--tutor-student-soft'],
      ['--tutor-ok', '--tutor-ok-soft'],
      ['--tutor-not-yet', '--tutor-not-yet-soft'],
      ['--tutor-text', '--tutor-ok-soft'],
      ['--tutor-text', '--tutor-not-yet-soft'],
      ['--tutor-muted', '--tutor-ok-soft'],
      ['--tutor-muted', '--tutor-not-yet-soft'],
      ['--tutor-danger', '--tutor-island-bg'],
    ];
    for (const [themeName, tokens] of [
      ['light', light],
      ['dark', dark],
    ] as const) {
      for (const [fg, bg] of pairs) {
        const fgHex = tokens[fg];
        const bgHex = tokens[bg];
        expect(fgHex, `${themeName} missing ${fg}`).toBeDefined();
        expect(bgHex, `${themeName} missing ${bg}`).toBeDefined();
        const ratio = contrastRatio(fgHex ?? '#000000', bgHex ?? '#000000');
        expect(ratio, `${themeName} ${fg} (${fgHex}) on ${bg} (${bgHex})`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }
  });

  it('overrides Excalidraw variables in both themes and portals, weakly enough for a host', () => {
    expect(css).toContain('.tutor-board .excalidraw,');
    expect(css).toContain(':where(.tutor-board) .excalidraw.theme--dark');
    expect(css).toContain('.excalidraw.excalidraw-modal-container');
    expect(css).toContain(':where(.excalidraw-modal-container).excalidraw.theme--dark');

    // A host rule such as `:root .excalidraw.excalidraw` (0,3,0) must win over every block that
    // sets the palette variables, so none of those selectors may exceed two classes.
    const palette = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) =>
      /--color-primary\s*:/.test(m[2] ?? ''),
    );
    expect(palette).toHaveLength(2);
    for (const block of palette) {
      for (const selector of (block[1] ?? '').split(',')) {
        const counted = selector.replace(/:where\([^)]*\)/g, '');
        const classes = counted.match(/\.[a-z_-][\w-]*|\[[^\]]*\]|:(?!:)[a-z-]+/gi) ?? [];
        expect(classes.length, selector.trim()).toBeLessThanOrEqual(2);
      }
    }

    const requiredVars = [
      '--color-primary',
      '--color-primary-darker',
      '--color-primary-darkest',
      '--color-primary-light',
      '--color-surface-primary-container',
      '--color-surface-high',
      '--button-hover-bg',
      '--island-bg-color',
      '--color-slider-track',
      '--shadow-island',
    ];
    for (const name of requiredVars) {
      expect(css, `missing override ${name}`).toContain(`${name}:`);
    }
  });

  it('keeps verdict styles free of red/danger and avoids purple hexes', () => {
    const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
      selector: (m[1] ?? '').trim(),
      body: (m[2] ?? '').trim(),
    }));
    const verdictBlocks = blocks.filter((b) => b.selector.includes('.tutor-verdict'));
    expect(verdictBlocks.length).toBeGreaterThan(0);
    for (const b of verdictBlocks) {
      expect(b.body, b.selector).not.toMatch(
        /--tutor-danger|--tutor-answer-error(?![-\w])|#a03a28|#f0a090|#b91c1c/i,
      );
    }

    // No Excalidraw purple leftovers anywhere in board.css.
    expect(css).not.toMatch(/#(6965db|5b57d1|4a47b1|e3e2fe|d7d5fc|e0dfff|7048e8|5f3dc4)/i);
  });

  it('includes dashed student-blue answer frame, menu-hidden rules, top-left slot, and container query', () => {
    expect(css).toMatch(/\.tutor-answer-frame\s*\{[^}]*dashed var\(--tutor-student/i);
    expect(css).toContain('.tutor-answer-frame-label');
    expect(css).toContain(".tutor-board[data-show-menu='false'] .main-menu-trigger");
    expect(css).toContain(
      ".tutor-board[data-show-menu='false'] .App-bottom-bar .main-menu-trigger",
    );
    expect(css).toMatch(/\.tutor-board-top-left\s*\{[^}]*pointer-events:\s*none/i);
    expect(css).toMatch(/\.tutor-board-top-left-inner\s*\{[^}]*pointer-events:\s*auto/i);
    expect(css).toMatch(/\.tutor-board\[data-has-top-left='true'\] \.App-menu_top__left/);
    expect(css).toMatch(/@container\s+tutor-board\s*\(\s*max-width:\s*960px\s*\)/);
  });
});

describe('BOARD-15 Board props defaults and opt-in flags', () => {
  it('keeps default props backward compatible', () => {
    const html = renderToStaticMarkup(createElement(Board, {}));
    expect(html).toContain('data-show-menu="true"');
    expect(html).toContain('data-has-top-left="false"');
    expect(html).toContain('data-check-controls="frame"');
    expect(html).not.toContain('tutor-board-top-left');
    // MainMenu stays mounted so Excalidraw does not fall back to external links.
    expect(html).toContain('class="main-menu"');
  });

  it('applies showMenu=false, checkControls="host", and renderTopLeft slot', () => {
    const html = renderToStaticMarkup(
      createElement(Board, {
        showMenu: false,
        checkControls: 'host',
        renderTopLeft: () => createElement('button', { type: 'button' }, 'Кейс 3/6 ▾'),
      }),
    );
    expect(html).toContain('data-show-menu="false"');
    expect(html).toContain('data-has-top-left="true"');
    expect(html).toContain('data-check-controls="host"');
    expect(html).toContain('tutor-board-top-left-inner');
    expect(html).toContain('data-tutor-interactive="true"');
    expect(html).toContain('Кейс 3/6 ▾');
    expect(html).toContain('class="main-menu"');
  });
});
