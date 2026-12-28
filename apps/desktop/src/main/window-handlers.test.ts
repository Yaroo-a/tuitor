import { describe, expect, it } from 'vitest';
import { WindowTextScale, createWindowHandlers } from './window-handlers.js';

describe('window:text-scale', () => {
  const ask = (scale: WindowTextScale) =>
    Promise.resolve(createWindowHandlers(scale)['window:text-scale']({}));

  it('answers a page that asked before the measurement, and again after a reload', async () => {
    const scale = new WindowTextScale();
    scale.startMeasuring();
    const early = ask(scale);
    scale.measured(1.359);
    scale.measured(1.7); // the shown window: the scale of the screen is in it already
    expect(await early).toEqual({ systemTextScale: 1.359 });
    expect(await ask(scale)).toEqual({ systemTextScale: 1.359 });
  });

  it.each([undefined, null, '1.36', NaN, Infinity, 0, -1, 40])('takes %s for 1', async (bad) => {
    const scale = new WindowTextScale();
    scale.startMeasuring();
    scale.measured(bad);
    expect(await ask(scale)).toEqual({ systemTextScale: 1 });
  });

  it('measures every window anew', async () => {
    const scale = new WindowTextScale();
    scale.startMeasuring();
    scale.measured(1.36);
    scale.startMeasuring();
    scale.measured(1);
    expect(await ask(scale)).toEqual({ systemTextScale: 1 });
  });
});
