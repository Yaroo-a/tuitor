import { describe, expect, it } from 'vitest';
import {
  BOARD_SAVE_REFUSALS,
  LessonBoardLoadResponse,
  LessonBoardSaveRequest,
  LessonBoardSaveResponse,
  MAX_BOARD_SAVE_CHARS,
} from './board-save.js';
import { parseIpcRequest, parseIpcResponse } from './ipc.js';

const save = { lessonId: 'lesson-1', json: '{"format":"tutor-board"}', skippedCount: 0 };

describe('lesson:board-save', () => {
  it('takes any text: whether it is a board is not for main to say', () => {
    expect(parseIpcRequest('lesson:board-save', save).ok).toBe(true);
    expect(parseIpcRequest('lesson:board-save', { ...save, json: 'not json' }).ok).toBe(true);
    expect(parseIpcRequest('lesson:board-save', { ...save, json: '' }).ok).toBe(false);
    expect(parseIpcRequest('lesson:board-save', { ...save, json: {} }).ok).toBe(false);
  });

  it('lets a save over the limit through, so that main can answer `too_large`', () => {
    const json = 'x'.repeat(MAX_BOARD_SAVE_CHARS + 1);
    expect(LessonBoardSaveRequest.safeParse({ ...save, json }).success).toBe(true);
    expect(LessonBoardSaveResponse.safeParse({ saved: false, reason: 'too_large' }).success).toBe(
      true,
    );
  });

  it('accepts no path and says how much was left out', () => {
    for (const extra of [{ path: 'lessons/a.json' }, { skippedCount: -1 }]) {
      expect(parseIpcRequest('lesson:board-save', { ...save, ...extra }).ok).toBe(false);
    }
  });

  it('every refusal has a reason, a success has none', () => {
    for (const reason of BOARD_SAVE_REFUSALS) {
      expect(parseIpcResponse('lesson:board-save', { saved: false, reason }).ok).toBe(true);
      expect(parseIpcResponse('lesson:board-save', { saved: true, reason }).ok).toBe(false);
    }
    expect(parseIpcResponse('lesson:board-save', { saved: false }).ok).toBe(false);
  });
});

describe('lesson:board-load', () => {
  it('asks for the current or the previous copy only', () => {
    const load = { lessonId: 'lesson-1' };
    expect(parseIpcRequest('lesson:board-load', load).ok).toBe(true);
    expect(parseIpcRequest('lesson:board-load', { ...load, copy: 'previous' }).ok).toBe(true);
    expect(parseIpcRequest('lesson:board-load', { ...load, copy: 'oldest' }).ok).toBe(false);
  });

  it('a board that is not there differs from one that cannot be read', () => {
    for (const state of ['none', 'unknown_lesson'] as const) {
      expect(LessonBoardLoadResponse.safeParse({ state }).success).toBe(true);
      expect(LessonBoardLoadResponse.safeParse({ state, hasPrevious: true }).success).toBe(false);
    }
    for (const state of ['damaged', 'too_large', 'read_failed'] as const) {
      expect(LessonBoardLoadResponse.safeParse({ state, hasPrevious: true }).success).toBe(true);
      expect(LessonBoardLoadResponse.safeParse({ state }).success).toBe(false);
    }
  });

  it('returns the text only with a loaded board, and nothing about the file', () => {
    const loaded = { state: 'loaded', json: '{}', hasPrevious: false };
    expect(parseIpcResponse('lesson:board-load', loaded).ok).toBe(true);
    expect(parseIpcResponse('lesson:board-load', { ...loaded, json: '' }).ok).toBe(false);
    expect(parseIpcResponse('lesson:board-load', { ...loaded, path: '/home/a' }).ok).toBe(false);
    expect(
      parseIpcResponse('lesson:board-load', { state: 'damaged', json: '{}', hasPrevious: true }).ok,
    ).toBe(false);
  });
});

describe('last save before the window closes', () => {
  it('the answer names the request and says whether changes are still unsaved', () => {
    expect(parseIpcRequest('lesson:board-flush', { requestId: 'f-1' }).ok).toBe(true);
    const answer = { requestId: 'f-1', unsaved: true };
    expect(parseIpcRequest('lesson:board-flushed', answer).ok).toBe(true);
    expect(parseIpcRequest('lesson:board-flushed', { requestId: 'f-1' }).ok).toBe(false);
    expect(parseIpcResponse('lesson:board-flushed', { accepted: false }).ok).toBe(true);
  });
});
