import { describe, expect, it } from 'vitest';
import { sampleLessonViewState } from './fixtures/lesson-view.js';
import { hintRefusal, type LessonHintRequest } from './hint.js';
import { parseIpcRequest, parseIpcResponse } from './ipc.js';
import { ipcJsonSchemas } from './json-schema.js';

// Three levels, the first one already opened.
const task = sampleLessonViewState.task!;
const request: LessonHintRequest = {
  lessonId: 'lesson-1',
  taskId: task.taskId,
  frameId: task.frameId,
  level: 'direction',
};
const response = {
  taskId: task.taskId,
  level: 'direction',
  text: 'Which curve moves?',
  hints: { ...task.hints, opened: 2 },
};

describe('lesson:hint', () => {
  it('opens the levels only one by one', () => {
    expect(hintRefusal(task, request)).toBeNull();
    expect(hintRefusal(task, { ...request, level: 'hint' })).toBe('hint_already_opened');
    expect(hintRefusal(task, { ...request, level: 'solved_step' })).toBe('hint_out_of_order');
  });

  it('refuses a stale or extra request with a code', () => {
    expect(hintRefusal(null, request)).toBe('no_task');
    expect(hintRefusal(task, { ...request, taskId: 'old' })).toBe('task_mismatch');
    expect(hintRefusal(task, { ...request, frameId: 'old' })).toBe('frame_mismatch');
    const none = { ...task, hints: { levels: [], opened: 0 } };
    expect(hintRefusal(none, request)).toBe('no_hints_left');
    const short = { ...task, hints: { levels: ['hint' as const], opened: 1 } };
    expect(hintRefusal(short, request)).toBe('no_hints_left');
  });

  it('rejects malformed requests', () => {
    const { level: _, ...withoutLevel } = request;
    for (const payload of [
      withoutLevel,
      { ...request, level: 'none' },
      { ...request, text: 'x' },
    ]) {
      const result = parseIpcRequest('lesson:hint', payload);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('invalid_request');
    }
  });

  it('returns one hint text and no part of the solution', () => {
    expect(parseIpcResponse('lesson:hint', response).ok).toBe(true);
    for (const extra of ['expectedAnswer', 'rubric', 'tolerance', 'steps']) {
      expect(parseIpcResponse('lesson:hint', { ...response, [extra]: 1 }).ok).toBe(false);
    }
    const channel = ipcJsonSchemas()['lesson:hint'];
    const text = JSON.stringify(channel.response);
    for (const word of ['expectedAnswer', 'rubric', 'tolerance']) expect(text).not.toContain(word);
  });
});
