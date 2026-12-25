import { describe, expect, it } from 'vitest';
import { AppConfig, AppConfigPatch, DEFAULT_APP_CONFIG, redactConfigSecrets } from './config.js';
import {
  invalidLessonViewStates,
  sampleLessonViewState,
  sampleLessonViewStateIdle,
} from './fixtures/lesson-view.js';
import { ipcChannels, parseIpcRequest } from './ipc.js';
import { ipcJsonSchemas, lessonJsonSchemas } from './json-schema.js';
import { LessonViewState } from './lesson-view.js';

/** Every property name declared anywhere in a JSON Schema, and every object left open. */
function inspect(root: unknown): { keys: Set<string>; open: number } {
  const keys = new Set<string>();
  let open = 0;
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    if (obj.type === 'object' && obj.additionalProperties !== false) open += 1;
    if (obj.properties) Object.keys(obj.properties).forEach((key) => keys.add(key));
    Object.values(obj).forEach(walk);
  };
  walk(root);
  return { keys, open };
}

describe('lesson:state', () => {
  it('accepts a lesson with and without a task', () => {
    for (const state of [sampleLessonViewState, sampleLessonViewStateIdle]) {
      expect(parseIpcRequest('lesson:state', state)).toEqual({ ok: true, data: state });
    }
  });

  it.each(Object.entries(invalidLessonViewStates))('rejects %s with a code', (_name, payload) => {
    expect(LessonViewState.safeParse(payload).success).toBe(false);
    const result = parseIpcRequest('lesson:state', payload);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('invalid_request');
  });

  it('declares no field that could carry a solution, at any depth', () => {
    for (const schema of [
      ipcJsonSchemas()['lesson:state'].request,
      lessonJsonSchemas().LessonViewState,
    ]) {
      const { keys, open } = inspect(schema);
      expect(open).toBe(0);
      expect(keys).toContain('taskId');
      for (const secret of ['expectedAnswer', 'tolerance', 'rubric', 'text', 'value', 'prompt']) {
        expect(keys).not.toContain(secret);
      }
    }
  });
});

describe('check from the chat', () => {
  const { task, lessonId } = sampleLessonViewState;
  const request = {
    lessonId,
    taskId: task!.taskId,
    frameId: task!.frameId,
    confidence: 'unsure',
    answer: { check: 'direction', value: 'left' },
  };

  it('is built from the current task plus the confidence click', () => {
    expect(ipcChannels['lesson:check'].kind).toBe('invoke');
    expect(parseIpcRequest('lesson:check', request).ok).toBe(true);
    expect(parseIpcRequest('lesson:check', { ...request, answer: null }).ok).toBe(true);
  });

  it('refuses a check without confidence, with extra fields or on an unknown channel', () => {
    const { confidence: _, ...withoutConfidence } = request;
    for (const payload of [withoutConfidence, { ...request, checkButton: 'frame' }]) {
      const result = parseIpcRequest('lesson:check', payload);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('invalid_request');
    }
    const unknown = parseIpcRequest('lesson:confidence', request);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('unknown_channel');
  });
});

describe('penless config', () => {
  it('is off by default and in a config written before the field existed', () => {
    expect(DEFAULT_APP_CONFIG.penless).toBe(false);
    expect(AppConfig.parse({ schemaVersion: 1, theme: 'dark' }).penless).toBe(false);
  });

  it('reaches the renderer and can be patched', () => {
    expect(redactConfigSecrets(AppConfig.parse({ penless: true })).penless).toBe(true);
    expect(AppConfigPatch.parse({ penless: true })).toEqual({ penless: true });
    expect(AppConfigPatch.parse({})).toEqual({});
    expect(AppConfig.safeParse({ penless: 'yes' }).success).toBe(false);
  });
});
