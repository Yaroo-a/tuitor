import { describe, expect, it } from 'vitest';
import { lastMoment, moodOf, themeByClock } from './sky';

describe('what the hour changes', () => {
  it.each([
    [{ darkFrom: '20:00', lightFrom: '07:00' }, 7 * 60, 'light'],
    [{ darkFrom: '20:00', lightFrom: '07:00' }, 20 * 60, 'dark'],
    [{ darkFrom: '20:00', lightFrom: '07:00' }, 60, 'dark'],
    [{ darkFrom: '01:00', lightFrom: '09:00' }, 30, 'light'],
    [{ darkFrom: '01:00', lightFrom: '09:00' }, 5 * 60, 'dark'],
  ] as const)('%o at minute %i is %s', (schedule, minute, theme) => {
    expect(themeByClock(schedule, minute)).toBe(theme);
  });

  it('the evening warms only the light theme, and only when wanted', () => {
    const five = 17 * 60;
    expect(moodOf('light', true, five - 1)).toBe('day');
    expect(moodOf('light', true, five)).toBe('evening');
    expect(moodOf('light', false, five)).toBe('day');
    expect(moodOf('dark', true, 12 * 60)).toBe('night');
  });

  it('the last moment that has come', () => {
    expect(lastMoment(['17:00', '07:00'], 6 * 60)).toBe(0);
    expect(lastMoment(['17:00', '07:00'], 8 * 60)).toBe(7 * 60);
    expect(lastMoment(['17:00', '07:00'], 23 * 60)).toBe(17 * 60);
  });
});
