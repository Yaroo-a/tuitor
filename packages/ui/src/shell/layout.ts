// Where everything of the shell stands, from the size of the window and of a physical pixel. Pure:
// the same numbers always give the same layout. The text size of the system needs no case of its
// own: it makes the window smaller in CSS pixels and the ratio larger.
//
// The rule of the right column (QUESTIONS п.42), in this order:
// 1. The composer, and in a lesson the row of its buttons, always have their place.
// 2. The scene of the pet takes up to a third of the column.
// 3. The rest is the conversation, never less than `CONVERSATION`.
// 4. When it is tight the pet gets smaller step by step, then stands beside the composer.
// 5. In a narrow window the conversation opens over the board; the composer and the pet stay.
import { useSyncExternalStore } from 'react';
import { artPixel } from '../pixel/pixel-scale';
import type { Scene } from '../pixel/art';
import { lightRadius } from '../pixel/scene';
import type { Screen } from './screen';

/** Narrower than this there is no column beside the board. */
export const NARROW_WIDTH = 700;
/** Lower than this the course page has no plant: the start of a lesson needs its place. */
export const NO_PLANT_HEIGHT = 440;
/** The first run has no conversation yet: one wide scene. */
export type SceneKind = Exclude<Screen['name'], 'archive'> | 'first';

const COMPOSER = 68;
/** «Перевір» and «Підказка» of UI-03. */
const LESSON_BUTTONS = 44;
const CONVERSATION = 120;
const SCENE_SHARE = 1 / 3;
/** A larger art pixel is coarse, not large. */
const MAX_ART_PIXEL = 3;

/** The calf in art pixels: the highest jump over its feet, standing, and its width. */
const PET_ROWS = 88;
const SCENE_ROWS = 98;
const PET_STANDING_ROWS = 78;
const PET_COLUMNS = 82;
/** Empty rows of a frame under the feet, and how deep the feet stand in the grass. */
export const PET_SINK = 7;
/** Beside the pet: its level (UI-23) and the edge of the column. */
const BESIDE_PET = 120;
/** Height of the pet that stands beside the composer. */
const STRIP_PET = 62;

export interface ShellLayout {
  /** The conversation opens over the board. */
  narrow: boolean;
  /** Height of the header. */
  head: number;
  /** Width of the open column. */
  side: number;
  /** `strip`: beside the composer. */
  pet: 'scene' | 'strip';
  /** CSS size of an art pixel of the pet. */
  petPixel: number;
  /** CSS height from the top of the window to the grass. */
  horizon: number;
  scene: Scene;
}

export interface LayoutInput {
  width: number;
  height: number;
  /** Physical pixels in a CSS pixel. */
  ratio: number;
  kind: SceneKind;
  /** The column is folded to a strip of this width. */
  folded: number | null;
}

/** The condition of the compact block of tokens.css. */
export const isCompact = (width: number, height: number) => width < 1280 || height < 780;

/** The strip of the header with buttons, from the right edge of the window. */
const buttonsWidth = (kind: SceneKind) => (kind === 'home' || kind === 'course' ? 160 : 112);
/** Below the horizon: there is no place for the sun. */
const SET = 3;

const clamp = (low: number, value: number, high: number) => Math.max(low, Math.min(high, value));

/** 27.5% of a wide window; a narrower one keeps lines of a readable length. */
export const columnWidth = (width: number) =>
  Math.round(Math.min(440, Math.max(0.275 * width, clamp(300, 0.31 * width, 340))));

const SEEDS: Record<SceneKind, number> = { home: 7, first: 11, course: 5, lesson: 9, settings: 13 };

export function shellLayout({ width, height, ratio, kind, folded }: LayoutInput): ShellLayout {
  const head = isCompact(width, height) ? 52 : 56;
  const narrow = width < NARROW_WIDTH;
  const side = narrow ? 0 : columnWidth(width);

  const third = height * SCENE_SHARE;
  const taken = COMPOSER + (kind === 'lesson' ? LESSON_BUTTONS : 0) + CONVERSATION;
  // The folded column has no composer and no conversation to leave room for.
  const room = folded === null ? Math.min(third, height - taken) : third;
  const wanted = Math.min(
    MAX_ART_PIXEL,
    room / PET_ROWS,
    folded === null ? (side - BESIDE_PET) / PET_COLUMNS : folded / PET_COLUMNS,
  );
  const inScene = !narrow && kind !== 'first' && kind !== 'settings' && wanted * ratio >= 1;
  const petPixel = artPixel(inScene ? wanted : STRIP_PET / PET_STANDING_ROWS, ratio);

  // One grid for the pet and the ground it stands on. Without the pet: as large as in the design.
  const spacious = kind === 'first' && !isCompact(width, height) ? 3 : 2;
  const px = inScene && folded === null ? petPixel : artPixel(spacious, ratio);

  /** The least height with the pet in it, and the same with some sky over its ears. */
  const petHeight = inScene && folded === null ? petPixel * PET_ROWS : 0;
  const petScene = petHeight && Math.max(petHeight, Math.min(third, petPixel * SCENE_ROWS));
  const horizons: Record<SceneKind, number> = {
    first: height * 0.76,
    home: Math.max(petHeight, Math.min(third, 340)),
    course: Math.max(petScene, Math.min(third, 224)),
    // The board covers the rest: only the header and the column show the landscape.
    lesson: folded !== null && inScene ? head + petPixel * PET_STANDING_ROWS : petScene || head * 2,
    settings: Math.min(third, 140),
  };
  const rows = Math.max(1, Math.floor(Math.min(horizons[kind], height) / px));
  const horizon = rows * px;

  const main = width - (folded ?? side);
  const lights: Record<SceneKind, readonly [number, number]> = {
    home: narrow ? [0.82, 0.3] : [0.64, 0.3],
    course: narrow ? [0.82, 0.3] : [0.56, 0.3],
    first: narrow ? [1, 0.5] : [0.8, 0.2],
    settings: [0.72, 0.4],
    // Beside the pet, or behind it. A narrow window shows only the header, full of buttons.
    lesson: narrow
      ? [0.5, SET]
      : folded === null
        ? [(width - 64) / width, 0.46]
        : [(width - 18) / width, 0],
  };
  const radius = lightRadius(rows) * px;
  /** Not under the buttons of the header: a symbol on the moon cannot be seen. */
  const clearOfButtons = ([x, y]: readonly [number, number]): readonly [number, number] =>
    kind === 'lesson' || x * width + radius > width - buttonsWidth(kind)
      ? [x, Math.max(y, (head + radius + 2 * px) / horizon)]
      : [x, y];
  const clears: Record<SceneKind, readonly [number, number]> = {
    home: [0, (0.52 * main) / width],
    course: [0, (0.72 * main) / width],
    first: [0.27, 0.73],
    lesson: [0, 0.3],
    settings: [0, 0.32],
  };
  const fades: Record<SceneKind, number> = {
    home: 150,
    first: 190,
    course: 110,
    lesson: 110,
    settings: 110,
  };
  return {
    narrow,
    head,
    side,
    pet: inScene ? 'scene' : 'strip',
    petPixel,
    horizon,
    scene: {
      width: Math.ceil(width / px),
      horizon: rows,
      fade: Math.round(fades[kind] / px),
      seed: SEEDS[kind],
      light: clearOfButtons(lights[kind]),
      clear: clears[kind],
      px,
    },
  };
}

/** A frame of the first pet, in art pixels, and how deep it stands in the grass. */
const SEEDLING = { width: 81, height: 82, sink: 14 };
/** Lower than this the text of the first run needs the middle of the window for itself. */
const LOW_HEIGHT = 440;

/** Where the pet waits for the first course: in the middle, in a low window small at the right. */
export function seedlingPlace(
  { width, height, ratio }: Pick<LayoutInput, 'width' | 'height' | 'ratio'>,
  { horizon, scene }: Pick<ShellLayout, 'horizon' | 'scene'>,
): { px: number; left: number; top: number } {
  const low = height < LOW_HEIGHT;
  const px = low ? artPixel(1, ratio) : scene.px;
  const room = width - SEEDLING.width * px;
  return {
    px,
    left: Math.round((low ? room - 8 : room / 2) / px) * px,
    top: horizon + (SEEDLING.sink - SEEDLING.height) * px,
  };
}

function subscribeSize(onChange: () => void): () => void {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

/** Size of the window: the shell fills it. */
export function useWindowSize(): { width: number; height: number } {
  const width = useSyncExternalStore(subscribeSize, () => window.innerWidth);
  const height = useSyncExternalStore(subscribeSize, () => window.innerHeight);
  return { width, height };
}
