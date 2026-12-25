import { describe, expect, it } from 'vitest';
import { chatLessonTopic, ChatEventPayload, COURSE_CHAT_TOOL_NAMES } from './chat.js';
import { IPC_CHANNEL_NAMES, parseIpcRequest } from './ipc.js';
import { ipcJsonSchemas } from './json-schema.js';

const chatChannels = IPC_CHANNEL_NAMES.filter((c) => c.startsWith('chat:'));
const event = { conversationId: 'c1', courseId: 'course-1' };

describe('course chat', () => {
  it('has no way to start a session other than a message of the student', () => {
    expect(chatChannels).toEqual(['chat:send', 'chat:reset', 'chat:cancel', 'chat:event']);
    expect(parseIpcRequest('chat:send', { courseId: 'course-1', text: ' ' }).ok).toBe(false);
    expect(parseIpcRequest('chat:send', { courseId: 'course-1', text: 'Why?' }).ok).toBe(true);
  });

  it('takes text only', () => {
    const base = { courseId: 'course-1', text: 'Why?' };
    for (const extra of [{ blocks: [] }, { image: 'AA==' }, { frameId: 'f1' }]) {
      const result = parseIpcRequest('chat:send', { ...base, ...extra });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('invalid_request');
    }
  });

  it('carries nothing about the board, a verdict or mastery', () => {
    const schemas = chatChannels.map((c) => ipcJsonSchemas()[c]);
    const text = JSON.stringify(schemas, (key, value: unknown) =>
      key === 'description' ? undefined : value,
    );
    for (const word of ['frame', 'element', 'verdict', 'taskId', 'concept', 'understanding']) {
      expect(text).not.toContain(word);
    }
    expect(
      ChatEventPayload.safeParse({ ...event, type: 'verdict', status: 'correct' }).success,
    ).toBe(false);
  });

  it('gives the session only material reading tools', () => {
    expect(COURSE_CHAT_TOOL_NAMES).toEqual(['search_materials', 'read_material']);
  });

  it('references files by relative path only', () => {
    const finished = { ...event, type: 'finished', stopReason: 'end_turn' };
    const ref = (path: string) =>
      ChatEventPayload.safeParse({ ...finished, references: [{ path, page: 3 }] }).success;
    expect(ref('slides/week1.pdf')).toBe(true);
    for (const path of ['/home/s/a.pdf', 'C:\\a.pdf', '../a.pdf', 'file:a.pdf']) {
      expect(ref(path)).toBe(false);
    }
  });

  it('turns a question into a lesson topic that lesson:start accepts', () => {
    const title = chatLessonTopic(`  Поясни IS\n\nі ${'x'.repeat(400)}`);
    expect(title).toHaveLength(300);
    expect(title).not.toContain('\n');
    expect(parseIpcRequest('lesson:start', { courseId: 'course-1', title }).ok).toBe(true);
  });
});
