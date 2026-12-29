// The student's pen colours (BOARD-18, QUESTIONS п.42). Pure module.
//
// The values are in a JSON file because the Vite plugin puts the same ones into Excalidraw's panel
// (`patchStrokePicks` in vite/assets.mjs). An element keeps one value for both themes: Excalidraw
// draws the dark board through a CSS filter, so changing the theme or the setting never repaints
// what is drawn. Red is darker than
// orange so that they differ without telling red from green. Black is pure black because only that comes out nearly white on the dark board.
import type { PenColor } from '@tutor/contracts';
import type { BoardTheme } from './Board';
import palette from './pen-palette.json';

export const PEN_PALETTE: Readonly<Record<PenColor, string>> = palette;

/** Pen colour until the student or the setting says otherwise. */
export const DEFAULT_PEN_COLOR: PenColor = 'blue';

/** What `invert(93%) hue-rotate(180deg)`, the filter of Excalidraw's dark theme, makes of a colour. */
export function onDarkBoard(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c * 0.07 + (1 - c) * 0.93;
  }) as [number, number, number];
  return `#${[
    -0.574 * r + 1.43 * g + 0.144 * b,
    0.426 * r + 0.43 * g + 0.144 * b,
    0.426 * r + 1.43 * g - 0.856 * b,
  ]
    .map((c) =>
      Math.round(Math.min(1, Math.max(0, c)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/** The colour as the student sees it, e.g. for swatches in the settings. */
export function penColorOnScreen(color: PenColor, theme: BoardTheme): string {
  const hex = PEN_PALETTE[color];
  return theme === 'dark' ? onDarkBoard(hex) : hex;
}

/** Name of the global the patched Excalidraw asks for the names of its colour buttons. */
export const COLOR_NAME_GLOBAL = '__tutorColorName';

const COLOR_NAMES: Readonly<Record<string, readonly [uk: string, en: string]>> = {
  [PEN_PALETTE.black]: ['Чорний', 'Black'],
  [PEN_PALETTE.red]: ['Червоний', 'Red'],
  [PEN_PALETTE.green]: ['Зелений', 'Green'],
  [PEN_PALETTE.blue]: ['Синій', 'Blue'],
  [PEN_PALETTE.orange]: ['Помаранчевий', 'Orange'],
  [PEN_PALETTE.purple]: ['Фіолетовий', 'Purple'],
  // The backgrounds of Excalidraw.
  transparent: ['Прозорий', 'Transparent'],
  '#ffc9c9': ['Світло-червоний', 'Light red'],
  '#b2f2bb': ['Світло-зелений', 'Light green'],
  '#a5d8ff': ['Світло-синій', 'Light blue'],
  '#ffec99': ['Світло-жовтий', 'Light yellow'],
};

/** What a screen reader says for a colour button; `undefined` for a colour without a name. */
export function colorName(color: string, langCode: string): string | undefined {
  return COLOR_NAMES[color]?.[langCode.toLowerCase().startsWith('uk') ? 0 : 1];
}

/** Excalidraw reads the names while it renders, so `Board` calls this before that. */
export function publishColorNames(langCode: string): void {
  (globalThis as unknown as Record<string, unknown>)[COLOR_NAME_GLOBAL] = (color: string) =>
    colorName(color, langCode);
}
