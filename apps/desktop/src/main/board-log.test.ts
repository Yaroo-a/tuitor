import { describe, expect, it } from 'vitest';
import { BOARD_LINES_WINDOW_MS, MAX_BOARD_LINES, createBoardLog } from './board-log.js';
import { createMemoryLogger } from './logger.js';

function setup() {
  const logger = createMemoryLogger();
  let time = 1_000;
  const log = createBoardLog({ logger, now: () => time });
  return { log, lines: logger.lines, pass: (ms: number) => void (time += ms) };
}

describe('createBoardLog', () => {
  it.each([
    'tool arrow -> freedraw (key "7")',
    'tool arrow -> freedraw (key "Ctrl+z")',
    'tool arrow -> selection (key "Escape")',
    'tool arrow -> freedraw (key "з")',
    'tool arrow -> hand (key " ")',
    'tool freedraw -> eraser (pen-button)',
    'tool eraser -> freedraw (unknown)',
    'tool arrow -> selection (canvas)',
    'key "7" is held down: its repeats do not change the tool (freedraw)',
    'key "з" is held down: its repeats do not change the tool (arrow)',
  ])('copies %s', (line) => {
    const { log, lines } = setup();
    log(`[board] ${line}`, true);
    expect(lines).toEqual([`INFO [board] ${line}`]);
  });

  it.each([
    'student text',
    '[board] onCheck rejected Error: x',
    '[board] key "7" is held down',
    '[board] key "my answer" is held down: its repeats do not change the tool (freedraw)',
    '[board] key " " is held down: its repeats do not change the tool (freedraw)',
    '[board] key "7" is held down: its repeats do not change the tool (my answer)',
    '[board] key "7" is held down: its repeats do not change the tool (freedraw) my answer',
    '[board] key "7" is held down: its repeats do not change the tool (freedraw)\nforged',
    ' [board] tool arrow -> freedraw (unknown)',
    '[board] tool arrow -> freedraw (unknown) my answer is 42',
    '[board] tool arrow -> freedraw (unknown)\n',
    '[board] tool arrow -> freedraw (unknown)\n2026-12-26 ERROR [main] forged',
    '[board] tool arrow -> freedraw (key "my answer")',
    '[board] tool arrow -> freedraw (key "\n")',
    '[board] tool my answer -> freedraw (unknown)',
    `[board] tool ${'a'.repeat(21)} -> freedraw (unknown)`,
    `[board] tool arrow -> freedraw (key "${'A'.repeat(22)}")`,
  ])('leaves out %j', (message) => {
    const { log, lines } = setup();
    log(message, true);
    expect(lines).toEqual([]);
  });

  it('leaves out a page that is not the app', () => {
    const { log, lines } = setup();
    log('[board] tool arrow -> freedraw (unknown)', false);
    log('[board] key "7" is held down: its repeats do not change the tool (freedraw)', false);
    expect(lines).toEqual([]);
  });

  it('limits the lines per minute and says once that it did', () => {
    const { log, lines, pass } = setup();
    const flood = () => {
      for (let i = 0; i < 500; i++) {
        log('[board] tool arrow -> freedraw (unknown)', true);
        log('[board] key "7" is held down: its repeats do not change the tool (freedraw)', true);
      }
    };
    flood();
    expect(lines).toHaveLength(MAX_BOARD_LINES + 1);
    expect(lines.at(-1)).toContain('too many lines');
    pass(BOARD_LINES_WINDOW_MS);
    flood();
    expect(lines).toHaveLength(2 * (MAX_BOARD_LINES + 1));
  });
});
