import { petManifest, type PetStage, type PetState } from '@tutor/pet';
import { useMemo, type CSSProperties, type ReactNode } from 'react';
import { useLanguage } from '../i18n/use-language';
import { cn } from '../lib';
import { meadow, soilStrip, type Landscape } from './landscape';
import { useArtPixel, useCompact } from './pixel-scale';
import { PLANT_COLORS, PLANT_SIZE, plantRuns, type PlantName } from './plants';

const pixelVar = (px: number) => ({ '--px': `${px}px` }) as CSSProperties;

function LandscapeArt({ art, px }: { art: Landscape; px: number }) {
  return (
    <svg
      aria-hidden="true"
      className="tt-landscape"
      viewBox={`0 0 ${art.width} ${art.height}`}
      style={{ width: art.width * px, height: art.height * px }}
    >
      {art.layers.map(({ kind, d }) => (
        <path key={kind} className={`tt-art-${kind}`} d={d} />
      ))}
    </svg>
  );
}

export interface PetStillProps {
  stage: PetStage;
  state?: PetState;
  /** CSS size of one art pixel. */
  px: number;
}

/** One standing frame of the pet, without motion (the living pet is PET-02). */
export function PetStill({ stage, state = 'idle', px }: PetStillProps) {
  const { t } = useLanguage();
  const { url, frameWidth, frameHeight, durationsMs } = petManifest.stages[stage][state];
  return (
    <div
      role="img"
      aria-label={t.pet.calf}
      className="tt-pet"
      style={{
        right: `calc(50% - ${(frameWidth * px) / 2}px)`,
        width: frameWidth * px,
        height: frameHeight * px,
        backgroundImage: `url("${url}")`,
        backgroundSize: `${frameWidth * durationsMs.length * px}px ${frameHeight * px}px`,
      }}
    />
  );
}

/** Wider than any column of the app; the scene cuts the rest off. */
const SCENE_WIDTH = 480;
/** The calf's frame just fits; a compact scene is half the size and shows more sky. */
const SCENE_ROWS = { normal: 98, compact: 112, strip: 112 };

export interface MeadowProps {
  /** Growth stage of the pet that stands here. */
  pet: PetStage;
  /** `strip` is the folded column. */
  size?: 'scene' | 'strip';
  className?: string;
  /** Controls over the sky. */
  children?: ReactNode;
}

/** The pet's place: the meadow of the right column. */
export function Meadow({ pet, size = 'scene', className, children }: MeadowProps) {
  const px = useArtPixel(size);
  const compact = useCompact();
  const art = useMemo(
    () => meadow({ width: SCENE_WIDTH, height: 92, seed: size === 'strip' ? 4 : 1 }),
    [size],
  );
  const rows = SCENE_ROWS[size === 'strip' ? 'strip' : compact ? 'compact' : 'normal'];
  return (
    <div
      data-testid="pet-slot"
      className={cn('tt-scene', className)}
      style={{ ...pixelVar(px), height: rows * px }}
    >
      <LandscapeArt art={art} px={px} />
      <PetStill stage={pet} px={px} />
      {children}
    </div>
  );
}

/** Covers a 4K window at the smallest art pixel used for it. */
const WIDE_WIDTH = 2000;
const WIDE_ROWS = 100;

/** The meadow of a page with nothing planted yet. The pet stays at its own place. */
export function EmptyMeadow({ className }: { className?: string }) {
  const px = useArtPixel('scene');
  const art = useMemo(
    () => meadow({ width: WIDE_WIDTH, height: WIDE_ROWS, seed: 11, relief: 1.2 }),
    [],
  );
  return (
    <div
      aria-hidden="true"
      className={cn('relative flex-none overflow-hidden', className)}
      style={{ ...pixelVar(px), height: WIDE_ROWS * px }}
    >
      <LandscapeArt art={art} px={px} />
    </div>
  );
}

export interface PlantProps {
  name: PlantName;
  className?: string;
}

/** A course's plant by itself, e.g. next to the course title. */
export function Plant({ name, className }: PlantProps) {
  const side = PLANT_SIZE * useArtPixel('plant');
  const runs = useMemo(() => plantRuns(name), [name]);
  return (
    <svg
      aria-hidden="true"
      data-plant={name}
      className={cn('tt-plant', className)}
      viewBox={`0 0 ${PLANT_SIZE} ${PLANT_SIZE}`}
      style={{ width: side, height: side }}
    >
      {runs.map(({ x, y, width, color }) => (
        <rect key={`${x},${y}`} x={x} y={y} width={width} height={1} fill={PLANT_COLORS[color]} />
      ))}
    </svg>
  );
}

/** Wide enough for one course in the widest window. */
const SOIL_WIDTH = 960;
/** Soil rows under the plant's map: its trunk stands in the grass. */
const PLANT_BASE = 6;

export interface PlantStripProps {
  /** Absent: an empty bed. */
  plant?: PlantName;
  /** Neighbours with different seeds have different grass. */
  seed: number;
}

/** A strip of ground with the plant of a course on it. */
export function PlantStrip({ plant, seed }: PlantStripProps) {
  const soilPx = useArtPixel('soil');
  const plantPx = useArtPixel('plant');
  const art = useMemo(() => soilStrip(SOIL_WIDTH, seed), [seed]);
  return (
    <div
      aria-hidden="true"
      className="tt-bed"
      style={{ height: PLANT_SIZE * plantPx + PLANT_BASE * soilPx }}
    >
      {plant !== undefined && (
        <div className="absolute left-pad-x" style={{ bottom: PLANT_BASE * soilPx }}>
          <Plant name={plant} />
        </div>
      )}
      <LandscapeArt art={art} px={soilPx} />
    </div>
  );
}
