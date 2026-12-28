import { petManifest, type PetStage, type PetState } from '@tutor/pet';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
} from 'react';
import { useLanguage } from '../i18n/use-language';
import { cn } from '../lib';
import { useTheme } from '../theme/use-theme';
import type { Mood, Place } from './palettes';
import { artPixel, artSize, useArtPixel, useOnPixelGrid, usePixelRatio } from './pixel-scale';
import { drawCard, drawPlant, PLANT_SIZE, type PlantName } from './plants';
import type { Picture } from './raster';
import { drawClouds, drawScene, type SceneOptions } from './scene';

interface PixelArtProps {
  picture: Picture;
  /** CSS size of one art pixel. */
  px: number;
  className?: string | undefined;
  style?: CSSProperties | undefined;
  ref?: Ref<HTMLCanvasElement>;
}

/** Puts a picture on the screen. Drawn again only when the picture is another one. */
function PixelArt({ picture, px, className, style, ref }: PixelArtProps) {
  const own = useRef<HTMLCanvasElement | null>(null);
  useOnPixelGrid(own);
  useLayoutEffect(() => {
    // jsdom has no canvas.
    if (typeof ImageData === 'undefined' || picture.width === 0 || picture.height === 0) return;
    const { data, width, height } = picture;
    own.current?.getContext('2d')?.putImageData(new ImageData(data, width, height), 0, 0);
  }, [picture]);
  return (
    <canvas
      ref={(canvas) => {
        own.current = canvas;
        if (typeof ref === 'function') ref(canvas);
        else if (ref) ref.current = canvas;
      }}
      aria-hidden="true"
      width={picture.width}
      height={picture.height}
      className={cn('tt-art', className)}
      style={{ ...style, width: artSize(picture.width, px), height: artSize(picture.height, px) }}
    />
  );
}

export interface PetStillProps {
  stage: PetStage;
  state?: PetState;
  /** CSS size of one art pixel. */
  px: number;
  className?: string | undefined;
  style?: CSSProperties | undefined;
}

/** One standing frame of the pet, without motion (the living pet is PET-02). */
export function PetStill({ stage, state = 'idle', px, className, style }: PetStillProps) {
  const { t } = useLanguage();
  const box = useRef<HTMLDivElement>(null);
  useOnPixelGrid(box);
  const { url, frameWidth, frameHeight, durationsMs } = petManifest.stages[stage][state];
  return (
    <div
      ref={box}
      role="img"
      aria-label={t.pet[stage]}
      data-testid="pet"
      className={cn('tt-pet', className)}
      style={{
        ...style,
        width: artSize(frameWidth, px),
        height: artSize(frameHeight, px),
        backgroundImage: `url("${url}")`,
        backgroundSize: `${artSize(frameWidth * durationsMs.length, px)}px ${artSize(frameHeight, px)}px`,
      }}
    />
  );
}

/** Time a cloud needs for one art pixel. */
export const CLOUD_STEP_MS = 1500;

/** Whole art pixels the clouds have moved. They stand while `moving` is off or nobody looks. */
function useDrift(layer: { current: HTMLCanvasElement | null }, moving: boolean, scene: Scene) {
  const { width, px } = scene;
  const offset = useRef(0);
  useLayoutEffect(() => {
    const place = () => {
      const canvas = layer.current;
      if (canvas) canvas.style.translate = `${((offset.current % width) - width) * px}px`;
    };
    place();
    if (!moving) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      offset.current += 1;
      place();
    }, CLOUD_STEP_MS);
    return () => clearInterval(timer);
  }, [layer, moving, width, px]);
}

export interface Scene extends Omit<SceneOptions, 'place' | 'mood'> {
  /** CSS size of one art pixel. */
  px: number;
}

export interface LandscapeProps {
  scene: Scene;
  place: Place;
  mood: Mood;
  /** Whether the clouds move. */
  moving: boolean;
}

export interface ScenePreviewProps {
  place: Place;
  className?: string;
}

/** A small picture of a place, for the choice of the backdrop. */
export function ScenePreview({ place, className }: ScenePreviewProps) {
  const px = useArtPixel(1);
  const { mood } = useTheme();
  const picture = useMemo(
    () =>
      drawScene({
        ...{ place, mood, width: Math.ceil(PREVIEW_WIDTH / px), horizon: Math.round(48 / px) },
        ...{ fade: Math.round(30 / px), seed: 4, light: [0.3, 0.3] },
      }),
    [place, mood, px],
  );
  return (
    <span className={cn('block overflow-hidden', className)}>
      <PixelArt picture={picture} px={px} />
    </span>
  );
}
const PREVIEW_WIDTH = 320;

/** The landscape under the whole window. */
export function Landscape({ scene, place, mood, moving }: LandscapeProps) {
  const clouds = useRef<HTMLCanvasElement>(null);
  // The parts of the scene, not the object: a new object with the same numbers draws nothing.
  const { width, horizon, fade, seed, px } = scene;
  const [lightX, lightY] = scene.light;
  const [clearFrom, clearTo] = scene.clear ?? [0, 0];
  const [land, sky] = useMemo(() => {
    const options: SceneOptions = {
      ...{ width, horizon, fade, seed, place, mood },
      light: [lightX, lightY],
      clear: [clearFrom, clearTo],
    };
    return [drawScene(options), drawClouds(options)];
  }, [width, horizon, fade, seed, place, mood, lightX, lightY, clearFrom, clearTo]);
  useDrift(clouds, moving, scene);
  return (
    <div className="tt-landscape" data-testid="landscape" data-place={place} data-mood={mood}>
      <PixelArt picture={land} px={px} />
      <PixelArt ref={clouds} picture={sky} px={px} />
    </div>
  );
}

export interface PlantProps {
  name: PlantName;
  /** Wanted CSS size of one art pixel. */
  scale: number;
  className?: string;
}

/** A course's plant by itself, e.g. next to the course title. */
export function Plant({ name, scale, className }: PlantProps) {
  const px = useArtPixel(scale);
  const dark = useTheme().resolved === 'dark';
  const picture = useMemo(() => drawPlant(name, dark), [name, dark]);
  return (
    <span data-plant={name} className={cn('block flex-none', className)}>
      <PixelArt picture={picture} px={px} />
    </span>
  );
}

export interface PlantCardProps {
  name: PlantName;
  className?: string;
}

/** Cards higher than this have larger plants. */
const HIGH_CARD = 100;

/** The plant of a course in its own patch of the garden; fills the box its class gives. */
export function PlantCard({ name, className }: PlantCardProps) {
  const ratio = usePixelRatio();
  const dark = useTheme().resolved === 'dark';
  const box = useRef<HTMLSpanElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => {
      const { clientWidth, clientHeight } = element;
      setSize((old) =>
        old.width === clientWidth && old.height === clientHeight
          ? old
          : { width: clientWidth, height: clientHeight },
      );
    };
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const px = artPixel(height > HIGH_CARD ? 3 : 2, ratio);
  const columns = Math.ceil(width / px);
  const rows = Math.ceil(height / px);
  const picture = useMemo(
    () => (columns < PLANT_SIZE ? null : drawCard(name, columns, rows, dark)),
    [name, columns, rows, dark],
  );
  return (
    <span
      ref={box}
      aria-hidden="true"
      data-plant={name}
      className={cn('relative block flex-none overflow-hidden', className)}
    >
      {picture && <PixelArt picture={picture} px={px} className="absolute bottom-0 left-0" />}
    </span>
  );
}
