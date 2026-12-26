// Colours of the landscape. The text colours that may stand on them are `--tt-on-scene` and the
// glass of themes.css; palettes.test.ts checks the contrast of every pair.
import type { Backdrop } from '@tutor/contracts';
import { mixRgb, rgb, type Rgb } from './raster';

/** The theme gives the day or the night; the hour only warms the sky of the day. */
export type Mood = 'day' | 'evening' | 'night';
export type Place = 'meadow' | 'forest' | 'mountains' | 'coast';
export const PLACES: readonly Place[] = ['meadow', 'forest', 'mountains', 'coast'];

export interface ScenePalette {
  /** From the top to the horizon. */
  sky: readonly Rgb[];
  /** Hills from far to near. */
  far: Rgb;
  middle: Rgb;
  near: Rgb;
  ground: Rgb;
  edge: Rgb;
  /** The page background the ground melts into: `--tt-bg`. */
  field: Rgb;
  light: Rgb;
  lightHigh: Rgb;
  lightLow: Rgb;
  halo: Rgb;
  cloud: Rgb;
  cloudLow: Rgb;
  tree: Rgb;
  treeShade: Rgb;
  trunk: Rgb;
  snow?: Rgb;
  sea?: Rgb;
  seaHigh?: Rgb;
}

type HexPalette = {
  [K in keyof ScenePalette]: K extends 'sky' ? readonly string[] : string;
};

const MEADOW: Record<Mood, HexPalette> = {
  day: {
    sky: ['#b4dbe0', '#c6e5e1', '#dbefdf', '#f0f4da', '#f8f3d2'],
    far: '#cbe3be',
    middle: '#acd198',
    near: '#90c07c',
    ground: '#7db26a',
    edge: '#5c9455',
    field: '#e9f0da',
    light: '#ffd766',
    lightHigh: '#ffeba3',
    lightLow: '#f4b942',
    halo: '#fff6cf',
    cloud: '#f9fcf3',
    cloudLow: '#dcefea',
    tree: '#7daf78',
    treeShade: '#5f9862',
    trunk: '#8a7355',
  },
  evening: {
    sky: ['#b9c4de', '#d8cbd9', '#f1d0c2', '#f9ddb4', '#fcebbe'],
    far: '#d9cfa9',
    middle: '#b5c48b',
    near: '#95b277',
    ground: '#7fa667',
    edge: '#5f8a54',
    field: '#e9f0da',
    light: '#ff9f5a',
    lightHigh: '#ffc98a',
    lightLow: '#ee7f45',
    halo: '#ffe3b8',
    cloud: '#ffede0',
    cloudLow: '#efc5bc',
    tree: '#86a169',
    treeShade: '#6a8b58',
    trunk: '#80664c',
  },
  night: {
    sky: ['#0e1a31', '#13233f', '#1a3049', '#234150', '#2d5056'],
    far: '#24454c',
    middle: '#234a45',
    near: '#24513f',
    ground: '#2c5f45',
    edge: '#4b8561',
    field: '#16211e',
    light: '#f4efcf',
    lightHigh: '#fffdeb',
    lightLow: '#cfcbae',
    halo: '#24395a',
    cloud: '#27405a',
    cloudLow: '#1d3350',
    tree: '#1f4540',
    treeShade: '#1a3a37',
    trunk: '#1b3330',
  },
};

/** The same hand, another place: only what differs from the meadow. */
const OTHERS: Record<Exclude<Place, 'meadow'>, Record<'day' | 'night', Partial<HexPalette>>> = {
  forest: {
    day: {
      sky: ['#bcddd9', '#cbe6da', '#dceeda', '#eaf3d8', '#f3f3d6'],
      far: '#bedbc0',
      middle: '#a3cba2',
      near: '#8cbb86',
      ground: '#79ac70',
      edge: '#578f58',
      tree: '#5f9a6a',
      treeShade: '#467f58',
    },
    night: {
      far: '#21414a',
      middle: '#1f433f',
      near: '#1e4639',
      ground: '#27563f',
      edge: '#437a5a',
      tree: '#193b38',
      treeShade: '#15322f',
    },
  },
  mountains: {
    day: {
      sky: ['#afd3e4', '#c3dfe8', '#d7eae8', '#e9f2e6', '#f5f3df'],
      far: '#bacfd9',
      middle: '#a9cbb4',
      near: '#93c189',
      ground: '#80b475',
      snow: '#f6faf8',
    },
    night: {
      far: '#2b4460',
      middle: '#24474f',
      near: '#245043',
      ground: '#2c5f48',
      snow: '#3e5a75',
    },
  },
  coast: {
    day: {
      sky: ['#acd9e6', '#c2e4e9', '#d8ede6', '#eff4dc', '#fbf1d2'],
      far: '#a9cfc4',
      near: '#ebddb0',
      ground: '#e3cf98',
      edge: '#b79f66',
      tree: '#8db07a',
      treeShade: '#6b9668',
      sea: '#8cc7cf',
      seaHigh: '#cdebe8',
    },
    night: {
      far: '#223f4e',
      near: '#3f4a46',
      ground: '#44503f',
      edge: '#6a7359',
      sea: '#1d3f56',
      seaHigh: '#325d76',
    },
  },
};

const EVENING_LIGHT = rgb('#f3c79a');
const LIT_BY_EVENING = ['far', 'middle', 'near', 'ground', 'sea'] as const;
const SKY_OF_EVENING = [
  'sky',
  'light',
  'lightHigh',
  'lightLow',
  'halo',
  'cloud',
  'cloudLow',
] as const;

const toRgb = (hex: HexPalette): ScenePalette =>
  Object.fromEntries(
    Object.entries(hex).map(([key, value]) => [
      key,
      typeof value === 'string' ? rgb(value) : value.map(rgb),
    ]),
  ) as unknown as ScenePalette;

export function scenePalette(place: Place, mood: Mood): ScenePalette {
  if (place === 'meadow') return toRgb(MEADOW[mood]);
  const own = OTHERS[place];
  if (mood !== 'evening') return toRgb({ ...MEADOW[mood], ...own[mood] });
  const evening = Object.fromEntries(SKY_OF_EVENING.map((key) => [key, MEADOW.evening[key]]));
  const palette = toRgb({ ...MEADOW.day, ...own.day, ...evening });
  for (const key of LIT_BY_EVENING) {
    const color = palette[key];
    if (color) palette[key] = mixRgb(color, EVENING_LIGHT, 0.2);
  }
  return palette;
}

/**
 * The place for a choice of the student. The elephant's own one is the meadow. Autumn and snow
 * open with levels (UI-23); until then they are shown as the meadow.
 */
export function placeOf(backdrop: Backdrop): Place {
  return PLACES.find((place) => place === backdrop) ?? 'meadow';
}
