import { describe, expect, it } from 'vitest';
import { parseIpcResponse } from './ipc.js';
import { EXTERNAL_TOOL_IDS, ExternalToolStatus, type ExternalToolId } from './tools.js';

const missing = { state: 'unavailable', problem: 'not_installed' };
const all = Object.fromEntries(EXTERNAL_TOOL_IDS.map((id) => [id, missing])) as Record<
  ExternalToolId,
  unknown
>;

describe('tools:status', () => {
  it('answers about every tool, never about some of them', () => {
    const tools = { ...all, 'yt-dlp': { state: 'ready', version: '2026.12.08' } };
    expect(parseIpcResponse('tools:status', { tools }).ok).toBe(true);
    const { libreoffice: _, ...partial } = all;
    expect(parseIpcResponse('tools:status', { tools: partial }).ok).toBe(false);
    expect(parseIpcResponse('tools:status', { tools: { ...all, other: missing } }).ok).toBe(false);
  });

  it('has no place for paths or texts', () => {
    for (const status of [
      { state: 'ready', path: '/home/student/.local/bin/yt-dlp' },
      { state: 'ready', version: '/home/student/yt-dlp' },
      { state: 'unavailable', problem: 'ENOENT /home/student' },
      { ...missing, message: 'x' },
    ]) {
      expect(ExternalToolStatus.safeParse(status).success).toBe(false);
    }
  });
});
