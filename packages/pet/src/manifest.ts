// Validated manifest of the pet art: animation data joined with sheet URLs.
import type { PetEventType } from '@tutor/contracts';
import calf from './assets/calf/animations.json';
import evolve from './assets/evolve/animations.json';
import guardian from './assets/guardian/animations.json';
import seedling from './assets/seedling/animations.json';
import teen from './assets/teen/animations.json';
import {
  PET_STATES,
  PET_TRANSITIONS,
  PetStageData,
  PetTransitionsData,
  type PetStage,
  type PetState,
  type PetTransitionId,
} from './schema.js';

/** Everything needed to play a strip: frame `i` starts at `x = i * frameWidth`. */
export type PetClip = {
  /** Sheet URL for `<img>` / CSS / canvas. Small sheets are `data:` URLs in production builds. */
  readonly url: string;
  readonly frameWidth: number;
  readonly frameHeight: number;
  /** One entry per frame. */
  readonly durationsMs: readonly number[];
  readonly loop: boolean;
  /** Frame a looping clip returns to; frames before it are a one-time intro. */
  readonly loopFrom: number;
};

export type PetAnimation = PetClip & {
  /** Bus event that plays this animation, or null when it has none. */
  readonly event: PetEventType | null;
};

/** Growth scene. Drawn on the `to` stage's canvas and ends on its first idle frame. */
export type PetTransition = PetClip & { readonly from: PetStage; readonly to: PetStage };

export type PetManifest = {
  readonly stages: Readonly<Record<PetStage, Readonly<Record<PetState, PetAnimation>>>>;
  readonly transitions: Readonly<Record<PetTransitionId, PetTransition>>;
};

// Vite resolves `new URL(<template>, import.meta.url)` at build time by globbing the template,
// so both templates must stay inline literals; do not build the path elsewhere.
const stageSheetUrl = (stage: PetStage, state: PetState): string =>
  new URL(`./assets/${stage}/sheets/${state}.png`, import.meta.url).href;
const transitionSheetUrl = (id: PetTransitionId): string =>
  new URL(`./assets/evolve/${id}.png`, import.meta.url).href;

function mapKeys<K extends string, V>(keys: readonly K[], value: (key: K) => V): Record<K, V> {
  return Object.fromEntries(keys.map((key) => [key, value(key)])) as Record<K, V>;
}

function loadStage(stage: PetStage, raw: unknown): Record<PetState, PetAnimation> {
  const { frameWidth, frameHeight, animations } = PetStageData.parse(raw);
  return mapKeys(PET_STATES, (state) => {
    const { event, loop, loopFrom, durationsMs } = animations[state];
    const url = stageSheetUrl(stage, state);
    return { url, frameWidth, frameHeight, durationsMs, loop, loopFrom, event };
  });
}

function loadTransitions(raw: unknown): Record<PetTransitionId, PetTransition> {
  const data = PetTransitionsData.parse(raw);
  return mapKeys(PET_TRANSITIONS, (id) => {
    const { from, to, frameWidth, frameHeight, durationsMs, loop } = data[id];
    const url = transitionSheetUrl(id);
    return { url, frameWidth, frameHeight, durationsMs, loop, loopFrom: 0, from, to };
  });
}

export const petManifest: PetManifest = {
  stages: {
    seedling: loadStage('seedling', seedling),
    calf: loadStage('calf', calf),
    teen: loadStage('teen', teen),
    guardian: loadStage('guardian', guardian),
  },
  transitions: loadTransitions(evolve),
};
