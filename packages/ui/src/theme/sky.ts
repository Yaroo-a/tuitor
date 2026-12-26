// What the hour changes: the theme «by the clock» and the warm sky of the evening.
import { useEffect, useState } from 'react';
import type { ThemeSchedule } from '@tutor/contracts';
import type { Mood } from '../pixel/palettes';
import type { ResolvedTheme } from './theme';

/** The warm sky of the light theme starts here (QUESTIONS п.40). */
export const EVENING_FROM = '17:00';

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
export const minuteOfDay = (now: Date) => now.getHours() * 60 + now.getMinutes();

/** Light from `lightFrom` to `darkFrom`, also when the night does not cross midnight. */
export function themeByClock(
  { darkFrom, lightFrom }: ThemeSchedule,
  minute: number,
): ResolvedTheme {
  const dark = minutes(darkFrom);
  const light = minutes(lightFrom);
  const day = light < dark ? minute >= light && minute < dark : minute >= light || minute < dark;
  return day ? 'light' : 'dark';
}

export function moodOf(theme: ResolvedTheme, eveningSky: boolean, minute: number): Mood {
  if (theme === 'dark') return 'night';
  return eveningSky && minute >= minutes(EVENING_FROM) ? 'evening' : 'day';
}

/** The last of the moments that has passed today, as a minute of the day; 0 before the first. */
export function lastMoment(moments: readonly string[], minute: number): number {
  return Math.max(0, ...moments.map(minutes).filter((moment) => moment <= minute));
}

const CHECK_MS = 60_000;

/**
 * `lastMoment` of now. The caller is drawn again only when one of the moments comes. The clock is
 * read every minute, so sleep and a changed time are noticed too.
 */
export function useLastMoment(moments: readonly string[]): number {
  const key = moments.join();
  const [last, setLast] = useState(() => lastMoment(moments, minuteOfDay(new Date())));
  useEffect(() => {
    const check = () => setLast(lastMoment(key.split(','), minuteOfDay(new Date())));
    check();
    const timer = setInterval(check, CHECK_MS);
    return () => clearInterval(timer);
  }, [key]);
  return last;
}
