import { describe, expect, it } from 'vitest';
import { parseIpcRequest, parseIpcResponse } from './ipc.js';
import {
  DEFAULT_LESSON_LIST_LIMIT,
  LessonListRequest,
  LessonListResponse,
  LessonOpenResponse,
  LessonSummary,
  LessonSummaryStage,
  MAX_LESSON_LIST_LIMIT,
} from './lesson-history.js';

const TS_START = '2026-12-20T10:00:00.000Z';
const TS_END = '2026-12-20T10:45:00.000Z';

const unfinishedLesson: LessonSummary = {
  lessonId: 'lesson-1',
  courseId: 'course-1',
  title: 'Supply and demand',
  startedAt: TS_START,
  endedAt: null,
  state: 'unfinished',
  currentStage: { id: 'case', index: 2, count: 5 },
  solvedTasksCount: 3,
  hasSavedBoard: true,
};

const finishedLesson: LessonSummary = {
  lessonId: 'lesson-2',
  courseId: 'course-1',
  title: 'Elasticity',
  startedAt: TS_START,
  endedAt: TS_END,
  state: 'finished',
};

describe('lesson:list', () => {
  it('applies default limit and rejects out-of-range limits or unknown keys', () => {
    expect(LessonListRequest.parse({ courseId: 'course-1' })).toEqual({
      courseId: 'course-1',
      limit: DEFAULT_LESSON_LIST_LIMIT,
    });
    expect(parseIpcRequest('lesson:list', { courseId: 'course-1' }).ok).toBe(true);
    expect(
      parseIpcRequest('lesson:list', { courseId: 'course-1', limit: MAX_LESSON_LIST_LIMIT }).ok,
    ).toBe(true);
    for (const bad of [0, -1, 1.5, MAX_LESSON_LIST_LIMIT + 1]) {
      expect(LessonListRequest.safeParse({ courseId: 'course-1', limit: bad }).success).toBe(false);
    }
    expect(LessonListRequest.safeParse({ courseId: 'course-1', extra: true }).success).toBe(false);
  });

  it('validates summaries and rejects over-limit responses', () => {
    const stopped: LessonSummary = {
      ...finishedLesson,
      lessonId: 'lesson-3',
      state: 'stopped',
    };
    expect(
      parseIpcResponse('lesson:list', { lessons: [unfinishedLesson, finishedLesson, stopped] }).ok,
    ).toBe(true);

    const tooMany = Array.from({ length: MAX_LESSON_LIST_LIMIT + 1 }, (_, i) => ({
      ...finishedLesson,
      lessonId: `lesson-${i}`,
    }));
    expect(LessonListResponse.safeParse({ lessons: tooMany }).success).toBe(false);
  });

  it('enforces stage invariants and optional DB-derived fields', () => {
    expect(LessonSummaryStage.safeParse({ id: 'case' }).success).toBe(true);
    expect(LessonSummaryStage.safeParse({ id: 'case', index: 0, count: 5 }).success).toBe(true);
    expect(LessonSummaryStage.safeParse({ id: 'case', index: 0 }).success).toBe(false);
    expect(LessonSummaryStage.safeParse({ id: 'case', count: 5 }).success).toBe(false);
    expect(LessonSummaryStage.safeParse({ id: 'case', index: 5, count: 5 }).success).toBe(false);
    expect(LessonSummaryStage.safeParse({ id: 'case', index: 0, count: 5, extra: 1 }).success).toBe(
      false,
    );

    expect(
      LessonSummary.safeParse({ ...finishedLesson, currentStage: { id: 'case' } }).success,
    ).toBe(false);
    expect(
      LessonSummary.safeParse({
        ...finishedLesson,
        state: 'stopped',
        currentStage: { id: 'case' },
      }).success,
    ).toBe(false);
    expect(LessonSummary.safeParse({ ...unfinishedLesson, solvedTasksCount: -1 }).success).toBe(
      false,
    );
    expect(LessonSummary.safeParse({ ...unfinishedLesson, path: '/abs/file' }).success).toBe(false);
  });
});

describe('lesson:open', () => {
  it('returns a read-only summary without raw paths or thumbnails', () => {
    expect(parseIpcRequest('lesson:open', { lessonId: 'lesson-1' }).ok).toBe(true);
    expect(parseIpcRequest('lesson:open', { lessonId: 'lesson-1', extra: 1 }).ok).toBe(false);
    expect(
      parseIpcResponse('lesson:open', {
        lesson: unfinishedLesson,
        summaryText: 'Covered market equilibrium.',
      }).ok,
    ).toBe(true);
    expect(parseIpcResponse('lesson:open', { lesson: finishedLesson, summaryText: null }).ok).toBe(
      true,
    );
    expect(parseIpcResponse('lesson:open', { lesson: finishedLesson }).ok).toBe(true);
    expect(
      LessonOpenResponse.safeParse({
        lesson: finishedLesson,
        thumbnailPath: '/home/student/board.png',
      }).success,
    ).toBe(false);
    expect(
      LessonOpenResponse.safeParse({
        lesson: finishedLesson,
        thumbnail: 'data:image/png;base64,abc',
      }).success,
    ).toBe(false);
  });
});
