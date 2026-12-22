import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { PET_EVENT_TYPES } from '@tutor/contracts';
import { describe, expect, it } from 'vitest';
import {
  PET_STAGES,
  PET_STATES,
  PET_TRANSITIONS,
  petManifest,
  type PetClip,
  type PetStage,
} from './index.js';
import { PetStageData, PetTransitionsData } from './schema.js';

type Image = { width: number; height: number; rgba: Uint8Array };

/** Minimal decoder for the only format the sheets use: 8-bit RGBA, non-interlaced. */
function decodePng(file: string): Image {
  const buf = readFileSync(file);
  expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  expect([...buf.subarray(24, 29)], 'bit depth, colour type, …, interlace').toEqual([
    8, 6, 0, 0, 0,
  ]);
  const idat: Buffer[] = [];
  for (let at = 8; at < buf.length;) {
    const size = buf.readUInt32BE(at);
    if (buf.toString('latin1', at + 4, at + 8) === 'IDAT') {
      idat.push(buf.subarray(at + 8, at + 8 + size));
    }
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  expect(raw.length).toBe((stride + 1) * height);
  const rgba = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const left = x >= 4 ? rgba[i - 4]! : 0;
      const up = y > 0 ? rgba[i - stride]! : 0;
      const corner = x >= 4 && y > 0 ? rgba[i - stride - 4]! : 0;
      const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter]!;
      rgba[i] = raw[y * (stride + 1) + 1 + x]! + predicted;
    }
  }
  return { width, height, rgba };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Visible pixels of one frame as `x,y -> rgb`, shifted by (dx, dy). */
function framePixels(clip: PetClip, index: number, dx = 0, dy = 0): Map<string, string> {
  const { width, rgba } = decodePng(fileURLToPath(clip.url));
  const out = new Map<string, string>();
  for (let y = 0; y < clip.frameHeight; y++) {
    for (let x = 0; x < clip.frameWidth; x++) {
      const i = (y * width + index * clip.frameWidth + x) * 4;
      if (rgba[i + 3] !== 0) out.set(`${x + dx},${y + dy}`, rgba.subarray(i, i + 3).join());
    }
  }
  return out;
}

const readData = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(`./assets/${path}`, import.meta.url), 'utf8'));

const clips: [string, PetClip][] = [
  ...PET_STAGES.flatMap((stage) =>
    PET_STATES.map((state): [string, PetClip] => [
      `${stage}/sheets/${state}.png`,
      petManifest.stages[stage][state],
    ]),
  ),
  ...PET_TRANSITIONS.map((id): [string, PetClip] => [
    `evolve/${id}.png`,
    petManifest.transitions[id],
  ]),
];

describe('pet manifest', () => {
  it('has 4 stages x 10 states and 3 growth scenes, with no stray sheets', () => {
    expect(PET_STAGES).toHaveLength(4);
    expect(PET_STATES).toHaveLength(10);
    expect(Object.keys(petManifest.stages)).toEqual([...PET_STAGES]);
    for (const stage of PET_STAGES) {
      expect(Object.keys(petManifest.stages[stage])).toEqual([...PET_STATES]);
    }
    expect(Object.keys(petManifest.transitions)).toEqual([...PET_TRANSITIONS]);
    const files = readdirSync(new URL('./assets/', import.meta.url), { recursive: true })
      .map((f) => String(f).replaceAll('\\', '/'))
      .filter((f) => f.endsWith('.png'));
    expect(files.sort()).toEqual(clips.map(([path]) => path).sort());
  });

  it.each(clips)('%s matches its animation data', (path, clip) => {
    expect(clip.url.endsWith(`/assets/${path}`)).toBe(true);
    const file = fileURLToPath(clip.url);
    expect(existsSync(file)).toBe(true);
    const { width, height, rgba } = decodePng(file);
    expect({ width, height }).toEqual({
      width: clip.durationsMs.length * clip.frameWidth,
      height: clip.frameHeight,
    });
    expect(clip.durationsMs.every((ms) => ms > 0)).toBe(true);
    expect(clip.loopFrom).toBeGreaterThanOrEqual(0);
    expect(clip.loopFrom).toBeLessThan(clip.durationsMs.length);
    const alphas = new Set(rgba.filter((_, i) => i % 4 === 3));
    expect([...alphas].sort((a, b) => a - b)).toEqual([0, 255]);
  });

  it.each(PET_STAGES)('%s: the data names the same sheets the URLs point to', (stage) => {
    const { animations } = PetStageData.parse(readData(`${stage}/animations.json`));
    for (const state of PET_STATES) expect(animations[state].sheet).toBe(`sheets/${state}.png`);
  });

  it('growth scenes: the data names the same sheets the URLs point to', () => {
    const data = PetTransitionsData.parse(readData('evolve/animations.json'));
    for (const id of PET_TRANSITIONS) expect(data[id].sheet).toBe(`${id}.png`);
  });

  it.each(PET_STAGES)('%s: each of the 7 pet events has exactly one animation', (stage) => {
    const bound = PET_STATES.map((s) => petManifest.stages[stage][s].event).filter(
      (e) => e !== null,
    );
    expect(PET_EVENT_TYPES).toHaveLength(7);
    expect(bound.sort()).toEqual([...PET_EVENT_TYPES].sort());
  });

  // PET-02 can swap clips without a jump: canvases are centred, feet on the same line.
  it.each(PET_TRANSITIONS)('%s starts on the old idle pose and ends on the new one', (id) => {
    const scene = petManifest.transitions[id];
    const idle = (stage: PetStage) => petManifest.stages[stage].idle;
    const from = idle(scene.from);
    const dx = Math.floor((scene.frameWidth - from.frameWidth) / 2);
    const dy = scene.frameHeight - from.frameHeight;
    expect(id).toBe(`${scene.from}-to-${scene.to}`);
    expect(framePixels(scene, 0)).toEqual(framePixels(from, 0, dx, dy));
    expect(framePixels(scene, scene.durationsMs.length - 1)).toEqual(
      framePixels(idle(scene.to), 0),
    );
  });
});

describe('pet data schemas', () => {
  type RawStage = { animations: Record<string, Record<string, unknown>> };
  const broken = (edit: (animations: RawStage['animations']) => void): unknown => {
    const raw = readData('calf/animations.json') as RawStage;
    edit(raw.animations);
    return raw;
  };

  it.each<[string, (a: RawStage['animations']) => void]>([
    ['a missing state', (a) => delete a['sleep']],
    ['an unknown state', (a) => (a['dance'] = { ...a['idle'] })],
    ['an unknown event', (a) => (a['idle']!['event'] = 'sync_done')],
    ['an event bound twice', (a) => (a['idle']!['event'] = 'stuck')],
    ['an unbound event', (a) => (a['thinking']!['event'] = null)],
    ['loopFrom past the last frame', (a) => (a['sad']!['loopFrom'] = 6)],
    ['a zero duration', (a) => (a['sad']!['durationsMs'] = [100, 0])],
    ['no frames', (a) => (a['sad']!['durationsMs'] = [])],
    ['a sheet outside the package', (a) => (a['sad']!['sheet'] = '../../x.png')],
  ])('rejects %s', (_, edit) => {
    expect(PetStageData.safeParse(broken(() => {})).success).toBe(true);
    expect(PetStageData.safeParse(broken(edit)).success).toBe(false);
  });

  it('rejects a growth scene that skips a stage', () => {
    const raw = readData('evolve/animations.json') as Record<string, Record<string, unknown>>;
    raw['seedling-to-calf']!['to'] = 'teen';
    expect(PetTransitionsData.safeParse(raw).success).toBe(false);
  });
});
