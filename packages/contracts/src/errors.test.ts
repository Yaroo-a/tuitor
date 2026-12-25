import { describe, expect, it } from 'vitest';
import { IpcErrorCode, ipcErrorCodeOf } from './errors.js';

describe('IPC error codes', () => {
  it('lists every code once', () => {
    expect(new Set(IpcErrorCode.options).size).toBe(IpcErrorCode.options.length);
    expect(IpcErrorCode.options).toEqual(
      expect.arrayContaining(['internal', 'lesson_active', 'no_hints_left', 'course_limit']),
    );
  });

  it('reads the code Electron puts into the message', () => {
    const error = new Error(
      "Error invoking remote method 'lesson:start': IpcError: [lesson_active] a lesson is active",
    );
    expect(ipcErrorCodeOf(error)).toBe('lesson_active');
    expect(ipcErrorCodeOf('[internal] x')).toBe('internal');
    expect(ipcErrorCodeOf(new Error('[nope] x'))).toBeNull();
    expect(ipcErrorCodeOf(new Error('plain'))).toBeNull();
    expect(ipcErrorCodeOf(undefined)).toBeNull();
  });
});
