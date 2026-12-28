// What the page cannot find out about its window (SHELL-22, ADR 0022).
import { z } from 'zod';

/** Used when the scale is unknown or makes no sense. */
export const DEFAULT_SYSTEM_TEXT_SCALE = 1;

export const WindowTextScaleRequest = z.strictObject({});
export type WindowTextScaleRequest = z.infer<typeof WindowTextScaleRequest>;

export const WindowTextScaleResponse = z.strictObject({
  systemTextScale: z
    .number()
    .min(0.5)
    .max(4)
    .describe(
      'How much the text size of the system enlarges the whole page: 1 when it does not or when it is unknown. Measured once per window. Not the `textScale` setting of the app.',
    ),
});
export type WindowTextScaleResponse = z.infer<typeof WindowTextScaleResponse>;
