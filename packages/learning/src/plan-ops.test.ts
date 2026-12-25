// Unit tests for pure course plan operations (PLAN-01).
import { CoursePlanFile, type PlanLesson, type PlanTopic } from '@tutor/contracts';
import { samplePlanFile } from '@tutor/contracts/fixtures';
import { describe, expect, it } from 'vitest';
import {
  PlanError,
  completeLesson,
  completeTopic,
  moveLesson,
  moveTopic,
  reorderLessons,
  reorderTopics,
  skipLesson,
  skipTopic,
  unskipLesson,
  unskipTopic,
} from './index.js';

function clonePlan(plan: CoursePlanFile): CoursePlanFile {
  return structuredClone(plan);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    if (Array.isArray(value)) {
      const items: readonly unknown[] = value;
      for (const item of items) {
        deepFreeze(item);
      }
    } else {
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        deepFreeze(record[key]);
      }
    }
  }
  return value;
}

function expectDoneImpliesLocked(plan: CoursePlanFile): void {
  for (const topic of plan.topics) {
    if (topic.status === 'done') {
      expect(topic.locked, `topic ${topic.id}`).toBe(true);
    }
    for (const lesson of topic.lessons) {
      if (lesson.status === 'done') {
        expect(lesson.locked, `lesson ${lesson.id}`).toBe(true);
      }
    }
  }
}

function collectLockedSnapshot(plan: CoursePlanFile): {
  readonly topics: readonly PlanTopic[];
  readonly lessons: readonly PlanLesson[];
} {
  const topics: PlanTopic[] = [];
  const lessons: PlanLesson[] = [];
  for (const topic of plan.topics) {
    if (topic.locked) {
      topics.push(structuredClone(topic));
    }
    for (const lesson of topic.lessons) {
      if (lesson.locked) {
        lessons.push(structuredClone(lesson));
      }
    }
  }
  return { topics, lessons };
}

function assertLockedSnapshotUnchanged(
  before: ReturnType<typeof collectLockedSnapshot>,
  afterPlan: CoursePlanFile,
): void {
  const topicById = new Map(afterPlan.topics.map((t) => [t.id, t]));
  for (const lockedTopic of before.topics) {
    expect(topicById.get(lockedTopic.id)).toEqual(lockedTopic);
  }
  const lessonById = new Map<string, PlanLesson>();
  for (const topic of afterPlan.topics) {
    for (const lesson of topic.lessons) {
      lessonById.set(lesson.id, lesson);
    }
  }
  for (const lockedLesson of before.lessons) {
    expect(lessonById.get(lockedLesson.id)).toEqual(lockedLesson);
  }
}

function expectPlanError(fn: () => unknown, code: PlanError['code']): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(PlanError);
  if (caught instanceof PlanError) {
    expect(caught.code).toBe(code);
  }
}

function richPlan(): CoursePlanFile {
  return {
    schemaVersion: 1,
    courseId: 'course-1',
    version: 3,
    syllabusPath: 'syllabus.pdf',
    deadlines: [
      {
        id: 'dl-1',
        title: 'Assignment 1',
        kind: 'assignment',
        source: 'moodle',
        dueDate: '2027-01-10',
      },
    ],
    topics: [
      {
        id: 'topic-locked',
        title: 'Locked Topic',
        conceptIds: ['concept-a'],
        order: 0,
        status: 'done',
        locked: true,
        lessons: [
          {
            id: 'lesson-locked-1',
            title: 'Locked Lesson 1',
            conceptIds: ['concept-a'],
            order: 0,
            status: 'done',
            locked: true,
            materialRefs: ['slides/l1.pdf'],
            lessonId: 'inst-1',
          },
          {
            id: 'lesson-locked-2',
            title: 'Locked Lesson 2',
            conceptIds: ['concept-a'],
            order: 1,
            status: 'skipped',
            locked: true,
          },
        ],
      },
      {
        id: 'topic-mixed',
        title: 'Mixed Topic',
        conceptIds: ['concept-b', 'concept-c'],
        order: 2,
        status: 'pending',
        locked: false,
        deadlineId: 'dl-1',
        lessons: [
          {
            id: 'lesson-pending-a',
            title: 'Pending A',
            conceptIds: ['concept-b'],
            order: 0,
            status: 'pending',
            locked: false,
          },
          {
            id: 'lesson-done-in-mixed',
            title: 'Done In Mixed',
            conceptIds: ['concept-b'],
            order: 2,
            status: 'done',
            locked: true,
            lessonId: 'inst-2',
          },
          {
            id: 'lesson-skipped-b',
            title: 'Skipped B',
            conceptIds: ['concept-c'],
            order: 5,
            status: 'skipped',
            locked: false,
          },
          {
            id: 'lesson-pending-c',
            title: 'Pending C',
            conceptIds: ['concept-c'],
            order: 7,
            status: 'pending',
            locked: false,
          },
        ],
      },
      {
        id: 'topic-empty',
        title: 'Empty Topic',
        conceptIds: [],
        order: 5,
        status: 'pending',
        locked: false,
        lessons: [],
      },
      {
        id: 'topic-skipped',
        title: 'Skipped Topic',
        conceptIds: ['concept-c'],
        order: 8,
        status: 'skipped',
        locked: false,
        skippedReason: 'Optional.',
        lessons: [],
      },
    ],
  };
}

describe('locked item preservation (table-driven)', () => {
  const cases: readonly {
    readonly name: string;
    readonly run: (plan: CoursePlanFile) => CoursePlanFile;
    readonly expectedError?: PlanError['code'];
  }[] = [
    {
      name: 'skipTopic on locked topic',
      run: (p) => skipTopic(p, 'topic-locked', 'Nope'),
      expectedError: 'locked_item',
    },
    {
      name: 'unskipTopic on locked topic',
      run: (p) => unskipTopic(p, 'topic-locked'),
      expectedError: 'locked_item',
    },
    {
      name: 'completeTopic on locked topic (no-op)',
      run: (p) => completeTopic(p, 'topic-locked'),
    },
    {
      name: 'skipLesson on locked done lesson',
      run: (p) => skipLesson(p, 'lesson-locked-1'),
      expectedError: 'locked_item',
    },
    {
      name: 'skipLesson on locked skipped lesson (no-op)',
      run: (p) => skipLesson(p, 'lesson-locked-2'),
    },
    {
      name: 'unskipLesson on locked skipped lesson',
      run: (p) => unskipLesson(p, 'lesson-locked-2'),
      expectedError: 'locked_item',
    },
    {
      name: 'unskipLesson on locked done lesson',
      run: (p) => unskipLesson(p, 'lesson-done-in-mixed'),
      expectedError: 'locked_item',
    },
    {
      name: 'completeLesson on locked done lesson with new lessonId (no-op)',
      run: (p) => completeLesson(p, 'lesson-done-in-mixed', { lessonId: 'inst-override' }),
    },
    {
      name: 'completeLesson on locked skipped lesson inside locked topic',
      run: (p) => completeLesson(p, 'lesson-locked-2'),
      expectedError: 'locked_item',
    },
    {
      name: 'skipTopic on mixed topic with a locked lesson',
      run: (p) => skipTopic(p, 'topic-mixed', 'Defer'),
    },
    {
      name: 'reorderTopics keeping locked topic slot',
      run: (p) => reorderTopics(p, ['topic-locked', 'topic-skipped', 'topic-mixed', 'topic-empty']),
    },
    {
      name: 'reorderTopics attempting to move locked topic',
      run: (p) => reorderTopics(p, ['topic-mixed', 'topic-locked', 'topic-empty', 'topic-skipped']),
      expectedError: 'locked_item',
    },
    {
      name: 'reorderLessons inside locked topic',
      run: (p) => reorderLessons(p, 'topic-locked', ['lesson-locked-2', 'lesson-locked-1']),
      expectedError: 'locked_item',
    },
    {
      name: 'reorderLessons keeping locked lesson slot',
      run: (p) =>
        reorderLessons(p, 'topic-mixed', [
          'lesson-pending-c',
          'lesson-done-in-mixed',
          'lesson-pending-a',
          'lesson-skipped-b',
        ]),
    },
    {
      name: 'reorderLessons attempting to move locked lesson',
      run: (p) =>
        reorderLessons(p, 'topic-mixed', [
          'lesson-done-in-mixed',
          'lesson-pending-a',
          'lesson-skipped-b',
          'lesson-pending-c',
        ]),
      expectedError: 'locked_item',
    },
    {
      name: 'completeLesson on unlocked pending lesson in mixed topic',
      run: (p) => completeLesson(p, 'lesson-pending-a', { lessonId: 'inst-new' }),
    },
    {
      name: 'completeTopic on empty unlocked topic',
      run: (p) => completeTopic(p, 'topic-empty'),
    },
    {
      name: 'unskipTopic on skipped unlocked topic',
      run: (p) => unskipTopic(p, 'topic-skipped'),
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      const input = deepFreeze(richPlan());
      const lockedBefore = collectLockedSnapshot(input);
      if (testCase.expectedError !== undefined) {
        expectPlanError(() => testCase.run(input), testCase.expectedError);
        assertLockedSnapshotUnchanged(lockedBefore, input);
      } else {
        const result = testCase.run(input);
        expect(CoursePlanFile.safeParse(result).success).toBe(true);
        assertLockedSnapshotUnchanged(lockedBefore, result);
        expectDoneImpliesLocked(result);
      }
    });
  }
});

describe('reorderTopics and reorderLessons (fixed-slot rule)', () => {
  it('permutes unlocked items across sparse slots while keeping locked order and gaps', () => {
    const input = deepFreeze(richPlan());
    const reordered = reorderLessons(input, 'topic-mixed', [
      'lesson-pending-c',
      'lesson-done-in-mixed',
      'lesson-pending-a',
      'lesson-skipped-b',
    ]);

    expect(reordered).not.toBe(input);
    expect(reordered.version).toBe(input.version + 1);
    const mixed = reordered.topics.find((t) => t.id === 'topic-mixed');
    expect(mixed?.lessons.map((l) => [l.id, l.order, l.locked])).toEqual([
      ['lesson-pending-c', 0, false],
      ['lesson-done-in-mixed', 2, true],
      ['lesson-pending-a', 5, false],
      ['lesson-skipped-b', 7, false],
    ]);
  });

  it('returns the exact same reference when order is unchanged (even for locked topic)', () => {
    const input = deepFreeze(richPlan());
    expect(
      reorderTopics(input, ['topic-locked', 'topic-mixed', 'topic-empty', 'topic-skipped']),
    ).toBe(input);
    expect(reorderLessons(input, 'topic-locked', ['lesson-locked-1', 'lesson-locked-2'])).toBe(
      input,
    );
  });

  it('reorders samplePlanFile unlocked topics while keeping locked topic-1 at order 0', () => {
    const input = deepFreeze(clonePlan(samplePlanFile));
    const next = reorderTopics(input, ['topic-1', 'topic-3', 'topic-2']);
    expect(next.version).toBe(samplePlanFile.version + 1);
    expect(next.topics.map((t) => [t.id, t.order, t.locked])).toEqual([
      ['topic-1', 0, true],
      ['topic-3', 1, false],
      ['topic-2', 2, false],
    ]);
  });

  it('rejects duplicate, missing, or unknown ids with invalid_order', () => {
    const input = deepFreeze(richPlan());
    expectPlanError(
      () => reorderTopics(input, ['topic-locked', 'topic-mixed', 'topic-empty']),
      'invalid_order',
    );
    expectPlanError(
      () => reorderTopics(input, ['topic-locked', 'topic-mixed', 'topic-empty', 'topic-extra']),
      'invalid_order',
    );
    expectPlanError(
      () => reorderTopics(input, ['topic-locked', 'topic-locked', 'topic-empty', 'topic-skipped']),
      'invalid_order',
    );
    expectPlanError(
      () => reorderLessons(input, 'topic-locked', ['lesson-locked-1']),
      'invalid_order',
    );
    expectPlanError(() => reorderLessons(input, 'no-such-topic', []), 'item_not_found');
  });
});

describe('skip/unskip and complete operations', () => {
  it('supports skip/unskip round-trip without touching lessons', () => {
    const input = deepFreeze(richPlan());
    const skipped = skipTopic(input, 'topic-mixed', 'Will revisit');
    expect(skipped.version).toBe(input.version + 1);
    const mixedSkipped = skipped.topics.find((t) => t.id === 'topic-mixed');
    expect(mixedSkipped?.status).toBe('skipped');
    expect(mixedSkipped?.skippedReason).toBe('Will revisit');
    expect(mixedSkipped?.lessons).toEqual(
      input.topics.find((t) => t.id === 'topic-mixed')?.lessons,
    );

    expect(skipTopic(skipped, 'topic-mixed')).toBe(skipped);
    expect(skipTopic(skipped, 'topic-mixed', 'Will revisit')).toBe(skipped);

    const updatedReason = skipTopic(skipped, 'topic-mixed', 'New reason');
    expect(updatedReason.version).toBe(skipped.version + 1);
    expect(updatedReason.topics.find((t) => t.id === 'topic-mixed')?.skippedReason).toBe(
      'New reason',
    );

    const unskipped = unskipTopic(updatedReason, 'topic-mixed');
    expect(unskipped.version).toBe(updatedReason.version + 1);
    const mixedBack = unskipped.topics.find((t) => t.id === 'topic-mixed');
    expect(mixedBack?.status).toBe('pending');
    expect(mixedBack !== undefined && 'skippedReason' in mixedBack).toBe(false);
    expect(unskipTopic(unskipped, 'topic-mixed')).toBe(unskipped);
  });

  it('supports skipLesson/unskipLesson idempotently', () => {
    const input = deepFreeze(richPlan());
    const skipped = skipLesson(input, 'lesson-pending-a');
    expect(skipped.version).toBe(input.version + 1);
    expect(skipLesson(skipped, 'lesson-pending-a')).toBe(skipped);

    const topicAfterSkip = skipped.topics.find((t) => t.id === 'topic-mixed');
    expect(topicAfterSkip?.status).toBe('pending');

    const unskipped = unskipLesson(skipped, 'lesson-pending-a');
    expect(unskipped.version).toBe(skipped.version + 1);
    expect(unskipLesson(unskipped, 'lesson-pending-a')).toBe(unskipped);
    expectDoneImpliesLocked(unskipped);
  });

  it('completes lessons and auto-completes + locks parent topic when all non-skipped lessons are done', () => {
    const input = deepFreeze(clonePlan(samplePlanFile));
    const afterFirst = completeLesson(input, 'plan-lesson-2', { lessonId: 'lesson-2' });
    expect(afterFirst.version).toBe(input.version + 1);
    expect(completeLesson(afterFirst, 'plan-lesson-2')).toBe(afterFirst);

    const t3First = afterFirst.topics.find((t) => t.id === 'topic-3');
    expect(t3First?.status).toBe('pending');
    expect(t3First?.locked).toBe(false);
    expect(t3First?.lessons.find((l) => l.id === 'plan-lesson-2')).toMatchObject({
      status: 'done',
      locked: true,
      lessonId: 'lesson-2',
    });

    const skippedLast = skipLesson(afterFirst, 'plan-lesson-3');
    const topicAfterSkip = skippedLast.topics.find((t) => t.id === 'topic-3');
    expect(topicAfterSkip?.status).toBe('pending');

    const completedLast = completeLesson(afterFirst, 'plan-lesson-3', { lessonId: 'lesson-3' });
    const t3Done = completedLast.topics.find((t) => t.id === 'topic-3');
    expect(t3Done?.status).toBe('done');
    expect(t3Done?.locked).toBe(true);
    expectDoneImpliesLocked(completedLast);
  });

  it('auto-completes a skipped topic and removes skippedReason when its last non-skipped lesson is completed', () => {
    const input = deepFreeze(richPlan());
    const s1 = skipTopic(input, 'topic-mixed', 'Deferred');
    const s2 = completeLesson(s1, 'lesson-pending-a');
    const s3 = completeLesson(s2, 'lesson-pending-c');
    const topic = s3.topics.find((t) => t.id === 'topic-mixed');
    expect(topic?.status).toBe('done');
    expect(topic?.locked).toBe(true);
    expect(topic !== undefined && 'skippedReason' in topic).toBe(false);
    expectDoneImpliesLocked(s3);
  });

  it('handles completeTopic for empty topics, topics with only skipped/done lessons, and rejects pending lessons', () => {
    const input = deepFreeze(richPlan());
    expectPlanError(() => completeTopic(input, 'topic-mixed'), 'unfinished_lessons');

    const doneEmpty = completeTopic(input, 'topic-empty');
    expect(doneEmpty.version).toBe(input.version + 1);
    expect(doneEmpty.topics.find((t) => t.id === 'topic-empty')).toMatchObject({
      status: 'done',
      locked: true,
    });
    expect(completeTopic(doneEmpty, 'topic-empty')).toBe(doneEmpty);

    const onlyASkipped = skipLesson(input, 'lesson-pending-a');
    expectPlanError(() => completeTopic(onlyASkipped, 'topic-mixed'), 'unfinished_lessons');

    const allNonDoneSkipped = skipLesson(onlyASkipped, 'lesson-pending-c');
    const doneMixed = completeTopic(allNonDoneSkipped, 'topic-mixed');
    expect(doneMixed.topics.find((t) => t.id === 'topic-mixed')).toMatchObject({
      status: 'done',
      locked: true,
    });

    const noPending: CoursePlanFile = {
      ...clonePlan(samplePlanFile),
      topics: [
        {
          id: 't-only-skipped',
          title: 'Only skipped',
          conceptIds: [],
          order: 0,
          status: 'skipped',
          locked: false,
          skippedReason: 'Known',
          lessons: [
            {
              id: 'l-skip',
              title: 'Skipped',
              conceptIds: [],
              order: 0,
              status: 'skipped',
              locked: false,
            },
          ],
        },
      ],
    };
    const completed = completeTopic(deepFreeze(noPending), 't-only-skipped');
    const topic = completed.topics[0];
    expect(topic?.status).toBe('done');
    expect(topic?.locked).toBe(true);
    expect(topic !== undefined && 'skippedReason' in topic).toBe(false);
  });

  it('reports item_not_found for unknown topic or lesson ids', () => {
    const input = deepFreeze(richPlan());
    expectPlanError(() => skipTopic(input, 'missing'), 'item_not_found');
    expectPlanError(() => unskipTopic(input, 'missing'), 'item_not_found');
    expectPlanError(() => completeTopic(input, 'missing'), 'item_not_found');
    expectPlanError(() => skipLesson(input, 'missing'), 'item_not_found');
    expectPlanError(() => unskipLesson(input, 'missing'), 'item_not_found');
    expectPlanError(() => completeLesson(input, 'missing'), 'item_not_found');
    expectPlanError(() => moveTopic(input, 'missing', 0), 'item_not_found');
    expectPlanError(() => moveLesson(input, 'missing', 0), 'item_not_found');
  });

  it('rejects reorderLessons, skipLesson, and moveLesson on unlocked lessons inside a locked topic', () => {
    const plan: CoursePlanFile = deepFreeze({
      schemaVersion: 1,
      courseId: 'course-1',
      version: 1,
      deadlines: [],
      topics: [
        {
          id: 'topic-locked',
          title: 'Locked topic with unlocked lessons',
          conceptIds: [],
          order: 0,
          status: 'done',
          locked: true,
          lessons: [
            {
              id: 'unlocked-1',
              title: 'Unlocked 1',
              conceptIds: [],
              order: 0,
              status: 'pending',
              locked: false,
            },
            {
              id: 'unlocked-2',
              title: 'Unlocked 2',
              conceptIds: [],
              order: 1,
              status: 'pending',
              locked: false,
            },
          ],
        },
      ],
    });

    expectPlanError(() => skipLesson(plan, 'unlocked-1'), 'locked_item');
    expectPlanError(
      () => reorderLessons(plan, 'topic-locked', ['unlocked-2', 'unlocked-1']),
      'locked_item',
    );
    expectPlanError(() => moveLesson(plan, 'unlocked-1', 1), 'locked_item');
    // Unchanged order remains a no-op.
    expect(reorderLessons(plan, 'topic-locked', ['unlocked-1', 'unlocked-2'])).toBe(plan);
    expect(moveLesson(plan, 'unlocked-1', 0)).toBe(plan);
  });
});

describe('moveTopic and moveLesson', () => {
  function planWithLockedBetween(): CoursePlanFile {
    return {
      schemaVersion: 1,
      courseId: 'course-1',
      version: 1,
      deadlines: [],
      topics: [
        {
          id: 't-a',
          title: 'Topic A',
          conceptIds: [],
          order: 0,
          status: 'pending',
          locked: false,
          lessons: [
            { id: 'l-a', title: 'L A', conceptIds: [], order: 0, status: 'pending', locked: false },
            { id: 'l-l1', title: 'L L1', conceptIds: [], order: 2, status: 'done', locked: true },
            { id: 'l-b', title: 'L B', conceptIds: [], order: 4, status: 'pending', locked: false },
            { id: 'l-l2', title: 'L L2', conceptIds: [], order: 7, status: 'done', locked: true },
            { id: 'l-c', title: 'L C', conceptIds: [], order: 9, status: 'skipped', locked: false },
          ],
        },
        {
          id: 't-l1',
          title: 'Topic Locked 1',
          conceptIds: [],
          order: 3,
          status: 'done',
          locked: true,
          lessons: [],
        },
        {
          id: 't-b',
          title: 'Topic B',
          conceptIds: [],
          order: 5,
          status: 'pending',
          locked: false,
          lessons: [],
        },
        {
          id: 't-l2',
          title: 'Topic Locked 2',
          conceptIds: [],
          order: 8,
          status: 'done',
          locked: true,
          lessons: [],
        },
        {
          id: 't-c',
          title: 'Topic C',
          conceptIds: [],
          order: 10,
          status: 'skipped',
          locked: false,
          lessons: [],
        },
      ],
    };
  }

  it('moves unlocked topics across locked topics while keeping locked slots and sparse orders fixed', () => {
    const input = deepFreeze(planWithLockedBetween());
    const lockedBefore = collectLockedSnapshot(input);

    const movedForward = moveTopic(input, 't-a', 4);
    expect(movedForward.version).toBe(input.version + 1);
    expect(movedForward.topics.map((t) => [t.id, t.order, t.locked])).toEqual([
      ['t-b', 0, false],
      ['t-l1', 3, true],
      ['t-c', 5, false],
      ['t-l2', 8, true],
      ['t-a', 10, false],
    ]);
    assertLockedSnapshotUnchanged(lockedBefore, movedForward);

    const movedBack = moveTopic(movedForward, 't-a', 0);
    expect(movedBack.topics.map((t) => [t.id, t.order, t.locked])).toEqual([
      ['t-a', 0, false],
      ['t-l1', 3, true],
      ['t-b', 5, false],
      ['t-l2', 8, true],
      ['t-c', 10, false],
    ]);
    assertLockedSnapshotUnchanged(lockedBefore, movedBack);

    const movedToMiddle = moveTopic(input, 't-c', 2);
    expect(movedToMiddle.topics.map((t) => [t.id, t.order, t.locked])).toEqual([
      ['t-a', 0, false],
      ['t-l1', 3, true],
      ['t-c', 5, false],
      ['t-l2', 8, true],
      ['t-b', 10, false],
    ]);
    assertLockedSnapshotUnchanged(lockedBefore, movedToMiddle);
  });

  it('moves unlocked lessons across locked lessons while keeping locked slots and sparse orders fixed', () => {
    const input = deepFreeze(planWithLockedBetween());
    const lockedBefore = collectLockedSnapshot(input);

    const movedForward = moveLesson(input, 'l-a', 4);
    expect(movedForward.version).toBe(input.version + 1);
    expect(movedForward.topics[0]?.lessons.map((l) => [l.id, l.order, l.locked])).toEqual([
      ['l-b', 0, false],
      ['l-l1', 2, true],
      ['l-c', 4, false],
      ['l-l2', 7, true],
      ['l-a', 9, false],
    ]);
    assertLockedSnapshotUnchanged(lockedBefore, movedForward);

    const movedBack = moveLesson(movedForward, 'l-a', 2);
    expect(movedBack.topics[0]?.lessons.map((l) => [l.id, l.order, l.locked])).toEqual([
      ['l-b', 0, false],
      ['l-l1', 2, true],
      ['l-a', 4, false],
      ['l-l2', 7, true],
      ['l-c', 9, false],
    ]);
    assertLockedSnapshotUnchanged(lockedBefore, movedBack);
  });

  it('returns the exact same reference when moving to the current index', () => {
    const input = deepFreeze(planWithLockedBetween());
    expect(moveTopic(input, 't-a', 0)).toBe(input);
    expect(moveTopic(input, 't-l1', 1)).toBe(input);
    expect(moveLesson(input, 'l-a', 0)).toBe(input);
    expect(moveLesson(input, 'l-l1', 1)).toBe(input);
  });

  it('rejects locked source/target slots with locked_item and out-of-range indices with invalid_order', () => {
    const input = deepFreeze(planWithLockedBetween());
    expectPlanError(() => moveTopic(input, 't-a', 1), 'locked_item');
    expectPlanError(() => moveTopic(input, 't-l1', 2), 'locked_item');
    expectPlanError(() => moveTopic(input, 't-a', -1), 'invalid_order');
    expectPlanError(() => moveTopic(input, 't-a', 5), 'invalid_order');
    expectPlanError(() => moveTopic(input, 't-a', 1.5), 'invalid_order');

    expectPlanError(() => moveLesson(input, 'l-a', 1), 'locked_item');
    expectPlanError(() => moveLesson(input, 'l-l2', 2), 'locked_item');
    expectPlanError(() => moveLesson(input, 'l-a', -1), 'invalid_order');
    expectPlanError(() => moveLesson(input, 'l-a', 5), 'invalid_order');
    expectPlanError(() => moveLesson(input, 'l-a', 2.2), 'invalid_order');
  });
});
