import { describe, expect, it } from 'vitest';
import {
  APP_EVENT_TYPES,
  AppEvent,
  ConceptFadingEvent,
  ConceptMasteredEvent,
  ConfigLoadFailedEvent,
  HintUsedEvent,
  LessonDoneEvent,
  LessonStageChangedEvent,
  LimitReachedEvent,
  MoodleReloginRequiredEvent,
  PET_EVENT_TYPES,
  PetEvent,
  PlanUpdatedEvent,
  SERVICE_EVENT_TYPES,
  ServiceEvent,
  StuckEvent,
  SyncDoneEvent,
  TaskCorrectEvent,
  TaskWrongEvent,
  isPetEvent,
  isServiceEvent,
} from './events.js';

const TS = '2026-12-21T10:00:00.000Z';

const petSamples: readonly PetEvent[] = [
  {
    type: 'task_correct',
    timestamp: TS,
    courseId: 'course-1',
    lessonId: 'lesson-1',
    taskId: 'task-1',
    conceptId: 'concept-a',
    checkedBy: 'code',
    confidence: 'confident',
    attempt: 1,
    hintLevel: 'none',
  },
  {
    type: 'task_wrong',
    timestamp: TS,
    courseId: 'course-1',
    taskId: 'task-2',
    conceptId: 'concept-a',
    checkedBy: 'model',
    confidence: 'confident',
    attempt: 1,
    hintLevel: 'none',
    misconceptionRecorded: true,
  },
  {
    type: 'stuck',
    timestamp: TS,
    courseId: 'course-1',
    lessonId: 'lesson-1',
    taskId: 'task-2',
    conceptId: 'concept-a',
    consecutiveWrong: 3,
    hintLevel: 'direction',
  },
  {
    type: 'hint_used',
    timestamp: TS,
    courseId: 'course-1',
    lessonId: 'lesson-1',
    taskId: 'task-2',
    conceptId: 'concept-a',
    level: 'hint',
  },
  {
    type: 'concept_mastered',
    timestamp: TS,
    courseId: 'course-1',
    conceptId: 'concept-a',
    understanding: 85,
    retrievability: 0.92,
    lessonId: 'lesson-1',
  },
  {
    type: 'concept_fading',
    timestamp: TS,
    courseId: 'course-1',
    conceptId: 'concept-a',
    understanding: 70,
    retrievability: 0.78,
    nextReviewDate: '2026-12-22',
  },
  {
    type: 'lesson_done',
    timestamp: TS,
    courseId: 'course-1',
    lessonId: 'lesson-1',
    mode: 'standard',
    tasksCorrect: 4,
    tasksTotal: 5,
    durationMs: 900_000,
  },
];

const serviceSamples: readonly ServiceEvent[] = [
  {
    type: 'sync_done',
    timestamp: TS,
    courseId: 'course-1',
    downloadedCount: 2,
    updatedCount: 1,
    missingTranscriptsCount: 0,
    deadlinesCount: 3,
    errorCount: 0,
  },
  {
    type: 'limit_reached',
    timestamp: TS,
    providerId: 'antigravity',
    lessonId: 'lesson-1',
    sessionId: 'sess-1',
    saved: true,
    resetsAt: '2026-12-21T15:00:00.000Z',
    reason: 'quota exhausted',
  },
  {
    type: 'lesson_stage_changed',
    timestamp: TS,
    courseId: 'course-1',
    lessonId: 'lesson-1',
    stageId: 'case',
    stageIndex: 2,
    stageCount: 5,
    previousStageId: 'overview',
  },
  {
    type: 'plan_updated',
    timestamp: TS,
    courseId: 'course-1',
    version: 2,
    source: 'agent',
    lockedCount: 1,
    changedItemsCount: 3,
  },
  {
    type: 'moodle_relogin_required',
    timestamp: TS,
    courseId: 'course-1',
    reason: 'session expired',
  },
  {
    type: 'config_load_failed',
    timestamp: TS,
    reason: 'config_invalid_json',
    backupWritten: false,
  },
];

describe('event type catalogues', () => {
  it('defines the 7 SPEC pet events and 6 service events without overlap', () => {
    expect([...PET_EVENT_TYPES]).toEqual([
      'task_correct',
      'task_wrong',
      'stuck',
      'hint_used',
      'concept_mastered',
      'concept_fading',
      'lesson_done',
    ]);
    expect([...SERVICE_EVENT_TYPES]).toEqual([
      'sync_done',
      'limit_reached',
      'lesson_stage_changed',
      'plan_updated',
      'moodle_relogin_required',
      'config_load_failed',
    ]);
    expect(APP_EVENT_TYPES).toHaveLength(13);
    expect(new Set(APP_EVENT_TYPES).size).toBe(13);
  });
});

describe('valid events and type guards', () => {
  it('parses all 7 pet events and classifies them with isPetEvent', () => {
    for (const sample of petSamples) {
      const pet = PetEvent.parse(sample);
      const app = AppEvent.parse(sample);
      expect(app).toEqual(pet);
      expect(isPetEvent(app)).toBe(true);
      expect(isServiceEvent(app)).toBe(false);
    }
  });

  it('parses all service events and classifies them with isServiceEvent', () => {
    for (const sample of serviceSamples) {
      const svc = ServiceEvent.parse(sample);
      const app = AppEvent.parse(sample);
      expect(app).toEqual(svc);
      expect(isServiceEvent(app)).toBe(true);
      expect(isPetEvent(app)).toBe(false);
    }
  });

  it('defaults optional sync_done counters to 0', () => {
    const parsed = SyncDoneEvent.parse({
      type: 'sync_done',
      timestamp: TS,
      downloadedCount: 1,
      updatedCount: 0,
    });
    expect(parsed.missingTranscriptsCount).toBe(0);
    expect(parsed.deadlinesCount).toBe(0);
    expect(parsed.errorCount).toBe(0);
  });
});

describe('invalid events', () => {
  it('rejects unknown event types and extra keys', () => {
    expect(AppEvent.safeParse({ type: 'unknown', timestamp: TS }).success).toBe(false);
    expect(
      TaskCorrectEvent.safeParse({
        ...petSamples[0],
        extra: true,
      }).success,
    ).toBe(false);
  });

  it('rejects non-ISO timestamps', () => {
    expect(
      MoodleReloginRequiredEvent.safeParse({
        type: 'moodle_relogin_required',
        timestamp: '2026-12-21',
      }).success,
    ).toBe(false);
  });

  it('rejects hint_used with level "none"', () => {
    expect(
      HintUsedEvent.safeParse({
        type: 'hint_used',
        timestamp: TS,
        courseId: 'course-1',
        taskId: 'task-1',
        conceptId: 'concept-a',
        level: 'none',
      }).success,
    ).toBe(false);
  });

  it('rejects invalid ranges and cross-field invariants', () => {
    expect(
      TaskWrongEvent.safeParse({
        ...petSamples[1],
        attempt: 0,
      }).success,
    ).toBe(false);
    expect(
      StuckEvent.safeParse({
        ...petSamples[2],
        consecutiveWrong: 0,
      }).success,
    ).toBe(false);
    expect(
      ConceptMasteredEvent.safeParse({
        ...petSamples[4],
        understanding: 101,
      }).success,
    ).toBe(false);
    expect(
      ConceptFadingEvent.safeParse({
        ...petSamples[5],
        retrievability: 1.5,
      }).success,
    ).toBe(false);
    expect(
      LessonDoneEvent.safeParse({
        ...petSamples[6],
        tasksCorrect: 6,
        tasksTotal: 5,
      }).success,
    ).toBe(false);
    expect(
      LessonStageChangedEvent.safeParse({
        ...serviceSamples[2],
        stageIndex: 5,
        stageCount: 5,
      }).success,
    ).toBe(false);
    expect(
      LimitReachedEvent.safeParse({
        ...serviceSamples[1],
        providerId: 'not-a-provider',
      }).success,
    ).toBe(false);
    expect(
      PlanUpdatedEvent.safeParse({
        ...serviceSamples[3],
        version: 0,
      }).success,
    ).toBe(false);
  });

  it('validates config_load_failed reasons and rejects sensitive extra keys', () => {
    for (const reason of [
      'config_unreadable',
      'config_invalid_json',
      'config_invalid_schema',
    ] as const) {
      expect(
        ConfigLoadFailedEvent.safeParse({
          type: 'config_load_failed',
          timestamp: TS,
          reason,
        }).success,
      ).toBe(true);
      expect(
        ConfigLoadFailedEvent.safeParse({
          type: 'config_load_failed',
          timestamp: TS,
          reason,
          backupWritten: true,
        }).success,
      ).toBe(true);
    }
    expect(
      ConfigLoadFailedEvent.safeParse({
        type: 'config_load_failed',
        timestamp: TS,
        reason: 'unknown_reason',
      }).success,
    ).toBe(false);
    expect(
      ConfigLoadFailedEvent.safeParse({
        type: 'config_load_failed',
        timestamp: TS,
        reason: 'config_invalid_json',
        backupWritten: 'yes',
      }).success,
    ).toBe(false);
    for (const extra of [
      { path: '/home/user/.config/tutor/config.json' },
      { paths: ['dataSources.fredApiKey'] },
      { message: 'Unexpected token at position 0' },
      { content: '{"fredApiKey":"secret"}' },
    ]) {
      expect(
        ConfigLoadFailedEvent.safeParse({
          type: 'config_load_failed',
          timestamp: TS,
          reason: 'config_invalid_json',
          ...extra,
        }).success,
      ).toBe(false);
    }
  });
});
