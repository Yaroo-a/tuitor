import { describe, expect, it } from 'vitest';
import { parseIpcRequest, parseIpcResponse } from './ipc.js';
import {
  DEFAULT_LESSON_LIST_LIMIT,
  lessonHistoryState,
  LessonListRequest,
  LessonListResponse,
  LessonSummary,
  LessonSummaryStage,
  MAX_BOARD_THUMBNAIL_BASE64_CHARS,
  MAX_LESSON_LIST_LIMIT,
} from './lesson-history.js';
import { LESSON_STATUSES } from './lesson.js';

const TS_START = '2026-12-20T10:00:00.000Z';
const TS_END = '2026-12-20T10:45:00.000Z';

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';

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
    expect(
      parseIpcResponse('lesson:list', { lessons: [unfinishedLesson, finishedLesson] }).ok,
    ).toBe(true);
    expect(LessonSummary.safeParse({ ...finishedLesson, state: 'stopped' }).success).toBe(false);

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
    expect(LessonSummary.safeParse({ ...unfinishedLesson, solvedTasksCount: -1 }).success).toBe(
      false,
    );
    expect(LessonSummary.safeParse({ ...unfinishedLesson, path: '/abs/file' }).success).toBe(false);
  });
});

describe('lessonHistoryState', () => {
  it('covers every status of the database; a stopped lesson can be continued', () => {
    expect(LESSON_STATUSES.map((status) => [status, lessonHistoryState(status)])).toEqual([
      ['active', 'unfinished'],
      ['paused', 'unfinished'],
      ['completed', 'finished'],
    ]);
  });
});

describe('lesson:open', () => {
  it('returns a read-only summary and a bounded board picture, never a path', () => {
    expect(parseIpcRequest('lesson:open', { lessonId: 'lesson-1' }).ok).toBe(true);
    expect(parseIpcRequest('lesson:open', { lessonId: 'lesson-1', extra: 1 }).ok).toBe(false);
    const open = (extra: object) =>
      parseIpcResponse('lesson:open', { lesson: finishedLesson, ...extra }).ok;
    const picture = (data: string, mimeType = 'image/png') => ({
      boardThumbnail: { mimeType, data },
    });
    expect(open({})).toBe(true);
    expect(open({ summaryText: 'Covered market equilibrium.' })).toBe(true);
    expect(open(picture(PNG))).toBe(true);
    // A path and a JPEG can be valid base64 too.
    for (const other of ['/home/student/bo', '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD', '']) {
      expect(open(picture(other))).toBe(false);
    }
    expect(open(picture(PNG, 'image/svg+xml'))).toBe(false);
    const unpadded = PNG.replace(/=+$/, '').slice(0, 88);
    const long = (chars: number) => picture(unpadded.padEnd(chars, 'A'));
    expect(open(long(MAX_BOARD_THUMBNAIL_BASE64_CHARS))).toBe(true);
    expect(open(long(MAX_BOARD_THUMBNAIL_BASE64_CHARS + 4))).toBe(false);
    expect(open({ thumbnailPath: '/home/student/board.png' })).toBe(false);
  });
});
