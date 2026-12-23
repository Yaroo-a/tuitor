import {
  AgentTurnPayload,
  type AgentSession,
  type AgentSessionEvent,
  type PromptContentBlock,
  type PromptResult,
  type SessionEventListener,
} from '@tutor/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryLogger } from './logger.js';
import type { PushTarget } from './ipc.js';
import { createAgentTurnPusher } from './service-host.js';
import {
  DEFAULT_FAILURE_PAUSE_MS,
  DEFAULT_TURN_SETTLE_MS,
  SessionTurns,
  TurnNotStartedError,
} from './session-turns.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const text = (value: string): PromptContentBlock[] => [{ type: 'text', text: value }];
const image: PromptContentBlock = { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' };
const flush = () => vi.advanceTimersByTimeAsync(0);

/** Like `AcpAgentSession`: one turn at a time; each turn is finished by the test. */
class ManualSession implements AgentSession {
  readonly sessionId = 's1';
  readonly providerId = 'antigravity' as const;
  readonly capabilities = {} as AgentSession['capabilities'];
  readonly received: string[] = [];
  readonly listeners = new Set<SessionEventListener>();
  #settle: { resolve(r: PromptResult): void; reject(e: unknown): void } | null = null;

  prompt(blocks: readonly PromptContentBlock[]): Promise<PromptResult> {
    if (this.#settle) return Promise.reject(new Error('a turn is already in progress'));
    this.received.push(blocks.map((b) => (b.type === 'text' ? b.text : '[image]')).join(''));
    return new Promise((resolve, reject) => {
      this.#settle = { resolve, reject };
    });
  }
  end(result: PromptResult = { stopReason: 'end_turn' }): Promise<void> {
    const settle = this.#settle;
    this.#settle = null;
    settle?.resolve(result);
    return flush().then(() => undefined);
  }
  fail(error: unknown): Promise<void> {
    const settle = this.#settle;
    this.#settle = null;
    settle?.reject(error);
    return flush().then(() => undefined);
  }
  cancel = vi.fn(() => this.end({ stopReason: 'cancelled' }));
  kill = vi.fn(() => Promise.resolve());
  onEvent(listener: SessionEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: AgentSessionEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }
}

function setup(pushTurn?: (payload: AgentTurnPayload) => void) {
  const session = new ManualSession();
  const logger = createMemoryLogger();
  const pushed: AgentTurnPayload[] = [];
  let n = 0;
  const turns = new SessionTurns({
    session,
    logger,
    pushTurn:
      pushTurn ??
      ((payload) => {
        expect(AgentTurnPayload.safeParse(payload).success).toBe(true);
        pushed.push(payload);
      }),
    createTurnId: () => `t${++n}`,
  });
  const states = () => pushed.map((p) => `${p.turnId}:${p.kind}:${p.state}`);
  return { session, logger, pushed, turns, states };
}

describe('SessionTurns', () => {
  it('runs concurrent turns of every kind one after another, one event pair each', async () => {
    const { session, turns, pushed, states } = setup();
    const stage = turns.stageSession().prompt(text('stage'));
    const chat = turns.run({ kind: 'chat', blocks: text('chat') });
    const check = turns.run({ kind: 'check', blocks: text('check') });
    expect(session.received).toEqual(['stage']);
    expect(turns.current).toEqual({ turnId: 't1', kind: 'stage' });

    await session.end();
    await expect(stage).resolves.toEqual({ stopReason: 'end_turn' });
    expect(session.received).toEqual(['stage', 'chat']);
    await session.end({ stopReason: 'limit_reached', errorMessage: 'usage limit reached' });
    await expect(chat).resolves.toMatchObject({ stopReason: 'limit_reached' });
    await session.end();
    await check;

    expect(session.received).toEqual(['stage', 'chat', 'check']);
    expect(states()).toEqual([
      't1:stage:started',
      't1:stage:finished',
      't2:chat:started',
      't2:chat:finished',
      't3:check:started',
      't3:check:finished',
    ]);
    expect(pushed[3]).toEqual({
      sessionId: 's1',
      turnId: 't2',
      kind: 'chat',
      state: 'finished',
      stopReason: 'limit_reached',
    });
    expect(turns.current).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancelling the running turn lets the queue go on', async () => {
    const { session, turns } = setup();
    const first = turns.run({ kind: 'check', blocks: text('a') });
    const second = turns.run({ kind: 'chat', blocks: text('b') });
    await session.cancel();
    await expect(first).resolves.toEqual({ stopReason: 'cancelled' });
    expect(session.received).toEqual(['a', 'b']);
    await session.end();
    await expect(second).resolves.toEqual({ stopReason: 'end_turn' });
  });

  it('a throwing or invalid prompt still finishes the turn as a result, without its text', async () => {
    const { session, turns, states, logger } = setup();
    const thrown = turns.run({ kind: 'chat', blocks: text('a') });
    await session.fail(new Error('secret prompt text'));
    await expect(thrown).resolves.toEqual({ stopReason: 'error', errorMessage: 'turn failed' });

    await vi.advanceTimersByTimeAsync(DEFAULT_FAILURE_PAUSE_MS);
    const invalid = turns.run({ kind: 'chat', blocks: text('b') });
    await session.end({ stopReason: 'secret prompt text' } as unknown as PromptResult);
    await expect(invalid).resolves.toMatchObject({ stopReason: 'error' });

    expect(states()).toEqual([
      't1:chat:started',
      't1:chat:finished',
      't2:chat:started',
      't2:chat:finished',
    ]);
    expect(logger.lines).toHaveLength(2);
    expect(logger.lines.join('\n')).not.toContain('secret prompt text');
  });

  it('taskReady is read at the end of a stage turn only', async () => {
    const { session, turns, pushed, logger } = setup();
    let ready = false;
    void turns.stageSession({ taskReady: () => ready }).prompt(text('a'));
    ready = true;
    await session.end();
    expect(pushed[1]).toMatchObject({ kind: 'stage', state: 'finished', taskReady: true });

    void turns
      .stageSession({
        taskReady: () => {
          throw new Error('secret');
        },
      })
      .prompt(text('b'));
    await session.end();
    expect(pushed[3]).toMatchObject({ state: 'finished' });
    expect(pushed[3]).not.toHaveProperty('taskReady');
    expect(logger.lines.join('\n')).not.toContain('secret');
  });

  it('close rejects waiting turns without events; the running one keeps its own result', async () => {
    const { session, turns, states } = setup();
    const running = turns.run({ kind: 'chat', blocks: text('a') });
    const waiting = [
      turns.stageSession().prompt(text('b')),
      turns.run({ kind: 'check', blocks: text('c') }),
    ];
    turns.close();
    for (const turn of waiting) {
      await expect(turn).rejects.toMatchObject({
        name: 'TurnNotStartedError',
        code: 'session_ended',
      });
    }
    await expect(turns.run({ kind: 'chat', blocks: text('d') })).rejects.toBeInstanceOf(
      TurnNotStartedError,
    );
    const finishing = turns.finishCurrent({ stopReason: 'error' });
    await session.end({ stopReason: 'timeout' });
    await finishing;
    await expect(running).resolves.toEqual({ stopReason: 'timeout' });
    expect(session.received).toEqual(['a']);
    expect(states()).toEqual(['t1:chat:started', 't1:chat:finished']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('finishCurrent bounds a turn the session never settles; the late result is ignored', async () => {
    const { session, turns, states } = setup();
    const running = turns.run({ kind: 'chat', blocks: text('a') });
    turns.close();
    const finishing = turns.finishCurrent({ stopReason: 'killed' });
    await vi.advanceTimersByTimeAsync(DEFAULT_TURN_SETTLE_MS);
    await finishing;
    await expect(running).resolves.toEqual({ stopReason: 'killed' });
    await session.end();
    expect(states()).toEqual(['t1:chat:started', 't1:chat:finished']);
  });

  it('a failed turn pauses the queue, so an exit reported slightly later rejects it', async () => {
    const { session, turns, states } = setup();
    void turns.run({ kind: 'chat', blocks: text('a') });
    const next = turns.run({ kind: 'chat', blocks: text('b') });
    await session.end({ stopReason: 'error' }); // the pipe closed first
    expect(session.received).toEqual(['a']);
    turns.close(); // process_exit
    await expect(next).rejects.toBeInstanceOf(TurnNotStartedError);
    await vi.runAllTimersAsync();
    expect(session.received).toEqual(['a']);
    expect(states()).toEqual(['t1:chat:started', 't1:chat:finished']);
  });

  it('a failed turn of a living session does not stop the queue', async () => {
    const { session, turns } = setup();
    void turns.run({ kind: 'chat', blocks: text('a') });
    const next = turns.run({ kind: 'chat', blocks: text('b') });
    await session.end({ stopReason: 'error' });
    await vi.advanceTimersByTimeAsync(DEFAULT_FAILURE_PAUSE_MS);
    expect(session.received).toEqual(['a', 'b']);
    await session.end();
    await expect(next).resolves.toEqual({ stopReason: 'end_turn' });
  });

  it('refuses an image for an agent without image support before the turn starts', async () => {
    const { session, turns, states } = setup();
    await expect(turns.run({ kind: 'check', blocks: [image] })).rejects.toMatchObject({
      code: 'images_not_supported',
    });
    expect(session.received).toEqual([]);
    expect(states()).toEqual([]);
  });

  it('the stage session hears only its own turn and process_exit', async () => {
    const { session, turns } = setup();
    const heard: string[] = [];
    const stage = turns.stageSession();
    void turns.run({ kind: 'chat', blocks: text('chat') });
    const off = stage.onEvent((e) => heard.push(e.type === 'text_delta' ? e.text : e.type));
    void stage.prompt(text('stage'));
    session.emit({ type: 'text_delta', text: 'chat answer' });
    await session.end();
    session.emit({ type: 'text_delta', text: 'stage answer' });
    await session.end();
    session.emit({ type: 'process_exit', code: 0, signal: null });
    expect(heard).toEqual(['stage answer', 'process_exit']);
    off();
    expect(session.listeners.size).toBe(0);
  });

  it('cancel of the stage session stops only its own running turn', async () => {
    const { session, turns } = setup();
    const stageSession = turns.stageSession();
    const chat = turns.run({ kind: 'chat', blocks: text('chat') });
    const stage = stageSession.prompt(text('stage'));
    await stageSession.cancel(); // the chat turn runs, the stage still waits
    expect(session.cancel).not.toHaveBeenCalled();
    await session.end();
    await expect(chat).resolves.toEqual({ stopReason: 'end_turn' });

    expect(turns.current?.kind).toBe('stage');
    await turns.stageSession().cancel(); // another stage session does not own this turn
    expect(session.cancel).not.toHaveBeenCalled();
    await stageSession.cancel();
    await expect(stage).resolves.toEqual({ stopReason: 'cancelled' });
    await stageSession.cancel(); // idle
    expect(session.cancel).toHaveBeenCalledTimes(1);
  });

  it('a handle knows its own running turn and takes back only a waiting one', async () => {
    const { session, turns, states } = setup();
    const first = turns.enqueue({ kind: 'check', blocks: text('a') });
    const second = turns.enqueue({ kind: 'check', blocks: text('b') });
    const third = turns.enqueue({ kind: 'chat', blocks: text('c') });
    expect([first, second, third].map((t) => t.turnId)).toEqual(['t1', 't2', 't3']);
    expect([first.isRunning(), second.isRunning()]).toEqual([true, false]);

    expect(first.withdraw()).toBe(false);
    expect(second.withdraw()).toBe(true);
    expect(second.withdraw()).toBe(false);
    await expect(second.result).rejects.toMatchObject({
      name: 'TurnNotStartedError',
      code: 'withdrawn',
    });

    session.cancel.mockResolvedValueOnce(undefined); // the agent needs time to stop
    await turns.cancelCurrent();
    expect(turns.current?.turnId).toBe('t1');
    expect(first.isRunning()).toBe(false);
    await session.end({ stopReason: 'cancelled' });
    await expect(first.result).resolves.toEqual({ stopReason: 'cancelled' });
    expect(third.isRunning()).toBe(true);
    await session.end();
    expect(session.received).toEqual(['a', 'c']);
    expect(states().filter((s) => s.startsWith('t2'))).toEqual([]);
  });

  it('a failing push does not break the turn', async () => {
    const { session, turns, logger } = setup(() => {
      throw new Error('secret payload');
    });
    const turn = turns.run({ kind: 'chat', blocks: text('a') });
    await session.end();
    await expect(turn).resolves.toEqual({ stopReason: 'end_turn' });
    expect(logger.lines).toHaveLength(2);
    expect(logger.lines.join('\n')).not.toContain('secret payload');
  });

  it('a renderer that missed `started` still gets a complete `finished`', async () => {
    const sent: Array<[string, unknown]> = [];
    let target: PushTarget | null = null;
    const { session, turns } = setup(createAgentTurnPusher(() => target));
    void turns.run({ kind: 'chat', blocks: text('a') });
    target = {
      isDestroyed: () => false,
      send: (channel, payload) => sent.push([channel, payload]),
    };
    await session.end();
    expect(sent).toEqual([
      [
        'agent:turn',
        {
          sessionId: 's1',
          turnId: 't1',
          kind: 'chat',
          state: 'finished',
          stopReason: 'end_turn',
        },
      ],
    ]);
  });
});
