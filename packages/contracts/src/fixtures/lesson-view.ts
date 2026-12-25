// Fixtures for the lesson screen state (CONTRACT-10).
import type { LessonViewState } from '../lesson-view.js';

export const sampleLessonViewState: LessonViewState = {
  lessonId: 'lesson-1',
  courseId: 'course-1',
  stages: [
    { id: 'recap', title: 'Recap', status: 'done' },
    { id: 'overview', title: 'Загальна картина', shortTitle: 'Картина', status: 'done' },
    { id: 'case', title: 'Наскрізний кейс крок за кроком', shortTitle: 'Кейс', status: 'current' },
    { id: 'summary', title: 'Підсумок', status: 'upcoming' },
  ],
  step: { current: 3, total: 6 },
  task: {
    taskId: 'task-1',
    frameId: 'frame-1',
    check: 'direction',
    hints: { levels: ['hint', 'direction', 'solved_step'], opened: 1 },
  },
};

/** Between tasks: no steps, nothing to check. */
export const sampleLessonViewStateIdle: LessonViewState = {
  ...sampleLessonViewState,
  step: null,
  task: null,
};

const task = sampleLessonViewState.task!;

export const invalidLessonViewStates: Record<string, unknown> = {
  'expectedAnswer at the root': {
    ...sampleLessonViewState,
    expectedAnswer: { check: 'direction', value: 'left' },
  },
  'expectedAnswer in a stage': {
    ...sampleLessonViewState,
    stages: [{ id: 'case', title: 'Case', status: 'current', expectedAnswer: 1 }],
  },
  'expectedAnswer in the step': {
    ...sampleLessonViewState,
    step: { current: 1, total: 2, expectedAnswer: 1 },
  },
  'expectedAnswer in the task': {
    ...sampleLessonViewState,
    task: { ...task, expectedAnswer: { check: 'direction', value: 'left' } },
  },
  'expectedAnswer in the hints': {
    ...sampleLessonViewState,
    task: { ...task, hints: { ...task.hints, expectedAnswer: 1 } },
  },
  'rubric in the task': { ...sampleLessonViewState, task: { ...task, rubric: 'text' } },
  'hint text instead of a level': {
    ...sampleLessonViewState,
    task: { ...task, hints: { levels: [{ level: 'hint', text: 'x' }], opened: 1 } },
  },
  'two current stages': {
    ...sampleLessonViewState,
    stages: sampleLessonViewState.stages.map((s) => ({ ...s, status: 'current' })),
  },
  'duplicate stage id': {
    ...sampleLessonViewState,
    stages: [sampleLessonViewState.stages[0], sampleLessonViewState.stages[0]],
  },
  'step without a current stage': {
    ...sampleLessonViewState,
    stages: [{ id: 'case', title: 'Case', status: 'done' }],
  },
  'step past the total': { ...sampleLessonViewState, step: { current: 7, total: 6 } },
  'hints out of order': {
    ...sampleLessonViewState,
    task: { ...task, hints: { levels: ['direction', 'hint'], opened: 0 } },
  },
  'more hints opened than exist': {
    ...sampleLessonViewState,
    task: { ...task, hints: { levels: ['hint'], opened: 2 } },
  },
  'missing task field': { ...sampleLessonViewState, task: undefined },
};
