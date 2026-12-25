// Pure, immutable operations on a validated `CoursePlanFile` (PLAN-01).
//
// Invariants:
// - Input objects are never mutated; unchanged operations return the exact same plan reference.
// - Changed operations return a new `CoursePlanFile`-validated object with `version + 1`.
// - `status === 'done'` always implies `locked === true`.
// - Locked items are never modified (fields, status, lessons, or `order`).
//
// Locked reorder rule (fixed-slot reorder):
// When sorting items by current `order` ascending, every locked item stays fixed at its exact
// slot index and keeps its exact `order` value, relative position, and object reference.
// Unlocked items may be reordered across locked items; they are permuted among the unlocked slots
// and receive the original `order` values of those slots (preserving any sparse gaps).
import { CoursePlanFile, type PlanLesson, type PlanTopic } from '@tutor/contracts';
import { mapZodIssues } from './file-io.internal.js';
import { PlanError } from './plan-types.js';
import { formatValidationIssues } from './types.js';

export interface CompleteLessonOptions {
  /** Optional id of the saved/active lesson instance to attach when completing the lesson. */
  readonly lessonId?: string | undefined;
}

interface OrderableItem {
  readonly id: string;
  readonly order: number;
  readonly locked: boolean;
}

interface LocatedTopic {
  readonly topicIndex: number;
  readonly topic: PlanTopic;
}

interface LocatedLesson {
  readonly topicIndex: number;
  readonly lessonIndex: number;
  readonly topic: PlanTopic;
  readonly lesson: PlanLesson;
}

function finalizePlan(original: CoursePlanFile, topics: readonly PlanTopic[]): CoursePlanFile {
  const candidate: CoursePlanFile = {
    ...original,
    version: original.version + 1,
    topics: [...topics],
  };
  const parsed = CoursePlanFile.safeParse(candidate);
  if (!parsed.success) {
    const issues = mapZodIssues(parsed.error.issues);
    throw new PlanError(
      'invalid_schema',
      `Updated plan failed validation: ${formatValidationIssues(issues)}`,
      { issues },
    );
  }
  return parsed.data;
}

function withoutSkippedReason(topic: PlanTopic): Omit<PlanTopic, 'skippedReason'> {
  const { skippedReason: _removed, ...rest } = topic;
  return rest;
}

function findTopic(plan: CoursePlanFile, topicId: string): LocatedTopic {
  const topicIndex = plan.topics.findIndex((topic) => topic.id === topicId);
  const topic = topicIndex !== -1 ? plan.topics[topicIndex] : undefined;
  if (topic === undefined) {
    throw new PlanError('item_not_found', `Topic "${topicId}" does not exist in plan.`, {
      itemId: topicId,
    });
  }
  return { topicIndex, topic };
}

function findLesson(plan: CoursePlanFile, lessonItemId: string): LocatedLesson {
  for (let topicIndex = 0; topicIndex < plan.topics.length; topicIndex++) {
    const topic = plan.topics[topicIndex];
    if (topic === undefined) continue;
    const lessonIndex = topic.lessons.findIndex((lesson) => lesson.id === lessonItemId);
    if (lessonIndex !== -1) {
      const lesson = topic.lessons[lessonIndex];
      if (lesson !== undefined) {
        return { topicIndex, lessonIndex, topic, lesson };
      }
    }
  }
  throw new PlanError('item_not_found', `Lesson "${lessonItemId}" does not exist in plan.`, {
    itemId: lessonItemId,
  });
}

function replaceTopicAt(
  topics: readonly PlanTopic[],
  index: number,
  nextTopic: PlanTopic,
): PlanTopic[] {
  return topics.map((topic, i) => (i === index ? nextTopic : topic));
}

function replaceLessonAt(
  lessons: readonly PlanLesson[],
  index: number,
  nextLesson: PlanLesson,
): PlanLesson[] {
  return lessons.map((lesson, i) => (i === index ? nextLesson : lesson));
}

function assertExactPermutation(
  current: readonly OrderableItem[],
  orderedIds: readonly string[],
  label: string,
): Map<string, number> {
  const indexById = new Map<string, number>();
  for (let i = 0; i < current.length; i++) {
    const item = current[i];
    if (item !== undefined) {
      indexById.set(item.id, i);
    }
  }

  const seen = new Set<string>();
  const duplicates: string[] = [];
  const unknown: string[] = [];

  for (const id of orderedIds) {
    if (!indexById.has(id)) {
      unknown.push(id);
    } else if (seen.has(id)) {
      duplicates.push(id);
    }
    seen.add(id);
  }

  const missing: string[] = [];
  for (const item of current) {
    if (!seen.has(item.id)) {
      missing.push(item.id);
    }
  }

  if (
    orderedIds.length !== current.length ||
    unknown.length > 0 ||
    duplicates.length > 0 ||
    missing.length > 0
  ) {
    const details: string[] = [];
    if (missing.length > 0) details.push(`missing: ${missing.join(', ')}`);
    if (unknown.length > 0) details.push(`unknown: ${unknown.join(', ')}`);
    if (duplicates.length > 0) details.push(`duplicates: ${duplicates.join(', ')}`);
    throw new PlanError(
      'invalid_order',
      `Ordered ${label} ids must exactly match existing ids (${details.join('; ')}).`,
    );
  }

  return indexById;
}

function reorderByFixedLockedSlots<T extends OrderableItem>(
  items: readonly T[],
  orderedIds: readonly string[],
  label: string,
): { readonly changed: boolean; readonly items: readonly T[] } {
  const current = [...items].sort((a, b) => a.order - b.order);
  const indexById = assertExactPermutation(current, orderedIds, label);

  let matchesCurrent = true;
  for (let i = 0; i < current.length; i++) {
    const item = current[i];
    if (item === undefined || orderedIds[i] !== item.id) {
      matchesCurrent = false;
      break;
    }
  }
  if (matchesCurrent) {
    return { changed: false, items };
  }

  for (let i = 0; i < current.length; i++) {
    const item = current[i];
    if (item !== undefined && item.locked && orderedIds[i] !== item.id) {
      throw new PlanError(
        'locked_item',
        `Cannot move locked ${label} "${item.id}" from slot ${String(i)} (order ${String(item.order)}).`,
        { itemId: item.id },
      );
    }
  }

  const nextItems: T[] = [];
  for (let i = 0; i < current.length; i++) {
    const targetSlot = current[i];
    const requestedId = orderedIds[i];
    if (targetSlot === undefined || requestedId === undefined) continue;
    const sourceIndex = indexById.get(requestedId);
    const sourceItem = sourceIndex !== undefined ? current[sourceIndex] : undefined;
    if (sourceItem === undefined) continue;
    if (sourceItem.locked || sourceItem.order === targetSlot.order) {
      nextItems.push(sourceItem);
    } else {
      nextItems.push({ ...sourceItem, order: targetSlot.order });
    }
  }

  return { changed: true, items: nextItems };
}

function buildMovedOrder<T extends OrderableItem>(
  items: readonly T[],
  itemId: string,
  toIndex: number,
  label: 'topic' | 'lesson',
): readonly string[] {
  const current = [...items].sort((a, b) => a.order - b.order);
  const fromIndex = current.findIndex((item) => item.id === itemId);
  if (fromIndex === -1) {
    throw new PlanError('item_not_found', `Item "${itemId}" does not exist in plan.`, { itemId });
  }
  if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= current.length) {
    throw new PlanError(
      'invalid_order',
      `Target ${label} index ${String(toIndex)} is out of range (0..${String(current.length - 1)}).`,
    );
  }
  const source = current[fromIndex];
  const target = current[toIndex];
  if (source === undefined || target === undefined) {
    throw new PlanError('item_not_found', `Item "${itemId}" does not exist in plan.`, { itemId });
  }
  if (fromIndex === toIndex) {
    return current.map((item) => item.id);
  }
  if (source.locked) {
    throw new PlanError(
      'locked_item',
      `Cannot move locked ${label} "${source.id}" from slot ${String(fromIndex)} (order ${String(source.order)}).`,
      { itemId: source.id },
    );
  }
  if (target.locked) {
    throw new PlanError(
      'locked_item',
      `Cannot move ${label} "${source.id}" to slot ${String(toIndex)} held by locked ${label} "${target.id}".`,
      { itemId: target.id },
    );
  }

  const unlockedIds: string[] = [];
  let fromUnlockedPos = -1;
  let toUnlockedPos = -1;
  for (let i = 0; i < current.length; i++) {
    const item = current[i];
    if (item === undefined || item.locked) continue;
    if (i === fromIndex) fromUnlockedPos = unlockedIds.length;
    if (i === toIndex) toUnlockedPos = unlockedIds.length;
    unlockedIds.push(item.id);
  }

  const movedId = unlockedIds.splice(fromUnlockedPos, 1)[0];
  if (movedId === undefined) {
    throw new PlanError('item_not_found', `Item "${itemId}" does not exist in plan.`, { itemId });
  }
  unlockedIds.splice(toUnlockedPos, 0, movedId);

  let cursor = 0;
  return current.map((item) => {
    if (item.locked) {
      return item.id;
    }
    const nextId = unlockedIds[cursor];
    cursor += 1;
    return nextId ?? item.id;
  });
}

/**
 * Reorders topics using the fixed-slot rule: locked topics keep their exact `order` value,
 * slot index, and object reference; unlocked topics are permuted across the remaining slots.
 */
export function reorderTopics(
  plan: CoursePlanFile,
  orderedTopicIds: readonly string[],
): CoursePlanFile {
  const result = reorderByFixedLockedSlots(plan.topics, orderedTopicIds, 'topic');
  if (!result.changed) {
    return plan;
  }
  return finalizePlan(plan, result.items);
}

/**
 * Moves a topic to `toIndex` (0-based in `order`-ascending order), keeping every locked topic
 * fixed at its index and shifting only unlocked topics. Delegates to `reorderTopics`.
 */
export function moveTopic(plan: CoursePlanFile, topicId: string, toIndex: number): CoursePlanFile {
  findTopic(plan, topicId);
  const orderedIds = buildMovedOrder(plan.topics, topicId, toIndex, 'topic');
  return reorderTopics(plan, orderedIds);
}

/**
 * Reorders lessons within one topic using the fixed-slot rule. Locked topics cannot have their
 * lessons reordered (a no-op id list still returns `plan` unchanged).
 */
export function reorderLessons(
  plan: CoursePlanFile,
  topicId: string,
  orderedLessonIds: readonly string[],
): CoursePlanFile {
  const { topicIndex, topic } = findTopic(plan, topicId);

  const result = reorderByFixedLockedSlots(topic.lessons, orderedLessonIds, 'lesson');
  if (!result.changed) {
    return plan;
  }
  if (topic.locked) {
    throw new PlanError('locked_item', `Cannot reorder lessons of locked topic "${topicId}".`, {
      itemId: topicId,
    });
  }

  const nextTopic: PlanTopic = { ...topic, lessons: [...result.items] };
  return finalizePlan(plan, replaceTopicAt(plan.topics, topicIndex, nextTopic));
}

/**
 * Moves a lesson within its topic to `toIndex` (0-based in `order`-ascending order), keeping
 * every locked lesson fixed at its index and shifting only unlocked lessons. Delegates to
 * `reorderLessons`.
 */
export function moveLesson(
  plan: CoursePlanFile,
  lessonItemId: string,
  toIndex: number,
): CoursePlanFile {
  const { topic } = findLesson(plan, lessonItemId);
  const orderedIds = buildMovedOrder(topic.lessons, lessonItemId, toIndex, 'lesson');
  return reorderLessons(plan, topic.id, orderedIds);
}

/**
 * Marks a topic as `skipped` (optionally setting `skippedReason`). Leaves nested lessons
 * untouched so locked lessons are never changed and unskipping is lossless.
 */
export function skipTopic(plan: CoursePlanFile, topicId: string, reason?: string): CoursePlanFile {
  const { topicIndex, topic } = findTopic(plan, topicId);

  if (topic.status === 'skipped') {
    if (reason === undefined || reason.trim() === topic.skippedReason) {
      return plan;
    }
  }
  if (topic.locked || topic.status === 'done') {
    throw new PlanError('locked_item', `Cannot skip locked topic "${topicId}".`, {
      itemId: topicId,
    });
  }

  const nextTopic: PlanTopic =
    reason !== undefined
      ? { ...topic, status: 'skipped', skippedReason: reason }
      : { ...topic, status: 'skipped' };
  return finalizePlan(plan, replaceTopicAt(plan.topics, topicIndex, nextTopic));
}

/** Restores a skipped topic to `pending`, removing `skippedReason`. */
export function unskipTopic(plan: CoursePlanFile, topicId: string): CoursePlanFile {
  const { topicIndex, topic } = findTopic(plan, topicId);

  if (topic.status === 'pending') {
    return plan;
  }
  if (topic.locked || topic.status === 'done') {
    throw new PlanError('locked_item', `Cannot unskip locked topic "${topicId}".`, {
      itemId: topicId,
    });
  }

  const nextTopic: PlanTopic = { ...withoutSkippedReason(topic), status: 'pending' };
  return finalizePlan(plan, replaceTopicAt(plan.topics, topicIndex, nextTopic));
}

/** Marks a lesson as `skipped`. Repeating on an already-skipped lesson is a no-op. */
export function skipLesson(plan: CoursePlanFile, lessonItemId: string): CoursePlanFile {
  const { topicIndex, lessonIndex, topic, lesson } = findLesson(plan, lessonItemId);
  if (lesson.status === 'skipped') {
    return plan;
  }
  if (lesson.locked || lesson.status === 'done') {
    throw new PlanError('locked_item', `Cannot skip locked lesson "${lessonItemId}".`, {
      itemId: lessonItemId,
    });
  }
  if (topic.locked) {
    throw new PlanError(
      'locked_item',
      `Cannot modify lesson "${lessonItemId}" inside locked topic "${topic.id}".`,
      { itemId: topic.id },
    );
  }

  const nextLesson: PlanLesson = { ...lesson, status: 'skipped' };
  const nextTopic: PlanTopic = {
    ...topic,
    lessons: replaceLessonAt(topic.lessons, lessonIndex, nextLesson),
  };
  return finalizePlan(plan, replaceTopicAt(plan.topics, topicIndex, nextTopic));
}

/** Restores a skipped lesson to `pending`. Repeating on a pending lesson is a no-op. */
export function unskipLesson(plan: CoursePlanFile, lessonItemId: string): CoursePlanFile {
  const { topicIndex, lessonIndex, topic, lesson } = findLesson(plan, lessonItemId);
  if (lesson.status === 'pending') {
    return plan;
  }
  if (lesson.locked || lesson.status === 'done') {
    throw new PlanError('locked_item', `Cannot unskip locked lesson "${lessonItemId}".`, {
      itemId: lessonItemId,
    });
  }
  if (topic.locked) {
    throw new PlanError(
      'locked_item',
      `Cannot modify lesson "${lessonItemId}" inside locked topic "${topic.id}".`,
      { itemId: topic.id },
    );
  }

  const nextLesson: PlanLesson = { ...lesson, status: 'pending' };
  const nextTopic: PlanTopic = {
    ...topic,
    lessons: replaceLessonAt(topic.lessons, lessonIndex, nextLesson),
  };
  return finalizePlan(plan, replaceTopicAt(plan.topics, topicIndex, nextTopic));
}

/**
 * Marks a lesson as `done` and `locked: true`. When every non-skipped lesson in its topic is
 * `done` (and at least one non-skipped lesson exists), the parent topic becomes `done` and
 * `locked: true` as well.
 */
export function completeLesson(
  plan: CoursePlanFile,
  lessonItemId: string,
  options: CompleteLessonOptions = {},
): CoursePlanFile {
  const { topicIndex, lessonIndex, topic, lesson } = findLesson(plan, lessonItemId);
  if (lesson.status === 'done' && lesson.locked) {
    return plan;
  }
  if (lesson.status !== 'done' && lesson.locked) {
    throw new PlanError('locked_item', `Cannot complete locked lesson "${lessonItemId}".`, {
      itemId: lessonItemId,
    });
  }
  if (topic.locked) {
    throw new PlanError(
      'locked_item',
      `Cannot modify lesson "${lessonItemId}" inside locked topic "${topic.id}".`,
      { itemId: topic.id },
    );
  }

  const nextLesson: PlanLesson =
    lesson.status === 'done'
      ? { ...lesson, locked: true }
      : options.lessonId !== undefined
        ? { ...lesson, status: 'done', locked: true, lessonId: options.lessonId }
        : { ...lesson, status: 'done', locked: true };

  const nextLessons = replaceLessonAt(topic.lessons, lessonIndex, nextLesson);
  const nonSkipped = nextLessons.filter((item) => item.status !== 'skipped');
  const allNonSkippedDone =
    nonSkipped.length > 0 && nonSkipped.every((item) => item.status === 'done');

  const nextTopic: PlanTopic = allNonSkippedDone
    ? { ...withoutSkippedReason(topic), status: 'done', locked: true, lessons: nextLessons }
    : { ...topic, lessons: nextLessons };

  return finalizePlan(plan, replaceTopicAt(plan.topics, topicIndex, nextTopic));
}

/**
 * Marks a topic without unfinished (`pending`) lessons as `done` and `locked: true`.
 * Throws `unfinished_lessons` if any lesson inside the topic is still `pending`.
 */
export function completeTopic(plan: CoursePlanFile, topicId: string): CoursePlanFile {
  const { topicIndex, topic } = findTopic(plan, topicId);

  if (topic.status === 'done') {
    if (topic.locked) {
      return plan;
    }
    const nextTopic: PlanTopic = { ...topic, locked: true };
    return finalizePlan(plan, replaceTopicAt(plan.topics, topicIndex, nextTopic));
  }
  if (topic.locked) {
    throw new PlanError('locked_item', `Cannot complete locked topic "${topicId}".`, {
      itemId: topicId,
    });
  }
  if (topic.lessons.some((lesson) => lesson.status === 'pending')) {
    throw new PlanError(
      'unfinished_lessons',
      `Cannot complete topic "${topicId}" while it has pending lessons.`,
      { itemId: topicId },
    );
  }

  const nextTopic: PlanTopic = {
    ...withoutSkippedReason(topic),
    status: 'done',
    locked: true,
  };
  return finalizePlan(plan, replaceTopicAt(plan.topics, topicIndex, nextTopic));
}
