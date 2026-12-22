// Sprite animation format. The approved art ships as horizontal PNG strips plus one
// `animations.json` per growth stage (and one for the growth scenes); these schemas describe
// those files. Frame count is not stored separately: it is `durationsMs.length`.
import { PET_EVENT_TYPES } from '@tutor/contracts';
import { z } from 'zod';

/** Growth stages, youngest first. */
export const PET_STAGES = ['seedling', 'calf', 'teen', 'guardian'] as const;
export type PetStage = (typeof PET_STAGES)[number];

/** Animation states every stage has. */
export const PET_STATES = [
  'idle',
  'happy',
  'support',
  'thinking',
  'hint',
  'mastered',
  'lesson_done',
  'sad',
  'recover',
  'sleep',
] as const;
export type PetState = (typeof PET_STATES)[number];

/** Growth scenes, one per pair of neighbouring stages. */
export const PET_TRANSITIONS = ['seedling-to-calf', 'calf-to-teen', 'teen-to-guardian'] as const;
export type PetTransitionId = (typeof PET_TRANSITIONS)[number];

const FrameSize = z.int().positive();
const DurationsMs = z.array(z.int().positive()).min(1).readonly();
const SheetPath = z.string().regex(/^(?:[a-z_-]+\/)*[a-z_-]+\.png$/);

export const PetAnimationData = z
  .strictObject({
    event: z
      .enum(PET_EVENT_TYPES)
      .nullable()
      .describe('Bus event that plays this animation; null when no contract event exists.'),
    loop: z.boolean(),
    loopFrom: z.int().min(0).describe('Frame a looping animation returns to after the last one.'),
    sheet: SheetPath,
    durationsMs: DurationsMs,
  })
  .refine((a) => a.loopFrom < a.durationsMs.length, 'loopFrom must be an existing frame');
export type PetAnimationData = z.infer<typeof PetAnimationData>;

/** One stage's `animations.json`: all states, each of the 7 pet events bound exactly once. */
export const PetStageData = z
  .strictObject({
    frameWidth: FrameSize,
    frameHeight: FrameSize,
    animations: z.record(z.enum(PET_STATES), PetAnimationData),
  })
  .superRefine((stage, ctx) => {
    const bound = Object.values(stage.animations).map((a) => a.event);
    for (const event of PET_EVENT_TYPES) {
      const count = bound.filter((e) => e === event).length;
      if (count !== 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['animations'],
          message: `event "${event}" must have exactly one animation, found ${count}`,
        });
      }
    }
  });
export type PetStageData = z.infer<typeof PetStageData>;

export const PetTransitionData = z
  .strictObject({
    from: z.enum(PET_STAGES),
    to: z.enum(PET_STAGES),
    loop: z.literal(false),
    frameWidth: FrameSize,
    frameHeight: FrameSize,
    sheet: SheetPath,
    durationsMs: DurationsMs,
  })
  .refine(
    (t) => PET_STAGES.indexOf(t.to) === PET_STAGES.indexOf(t.from) + 1,
    'a transition must lead to the next stage',
  );
export type PetTransitionData = z.infer<typeof PetTransitionData>;

/** `evolve/animations.json`. */
export const PetTransitionsData = z.record(z.enum(PET_TRANSITIONS), PetTransitionData);
export type PetTransitionsData = z.infer<typeof PetTransitionsData>;
