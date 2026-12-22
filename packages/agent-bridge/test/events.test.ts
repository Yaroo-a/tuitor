// Unit tests: ACP session/update -> AgentSessionEvent mapping and the event stream helper.
import { describe, expect, it } from 'vitest';
import { antigravityIdentity, type AgentSessionEvent } from '@tutor/contracts';
import {
  mapQuotaStatus,
  mapSessionUpdate,
  SessionEventHub,
  sessionEventStream,
} from '../src/index.js';

describe('mapQuotaStatus', () => {
  it('maps the plan pool meters to five_hour / seven_day', () => {
    expect(
      mapQuotaStatus({
        pools: [
          {
            poolId: 'plan',
            label: 'Plan',
            url: 'https://example.invalid/usage',
            meters: [
              {
                meterId: 'five_hour',
                usedPercent: 42.5,
                resetsAt: '2026-12-21T18:00:00Z',
                status: 'ok',
              },
              { meterId: 'seven_day', usedPercent: 101, status: 'exceeded' },
            ],
          },
          { poolId: 'extra_usage', state: 'unavailable', meters: [] },
        ],
      }),
    ).toEqual({
      five_hour: { usedPercent: 42.5, resetsAt: '2026-12-21T18:00:00Z', status: 'ok' },
      seven_day: { usedPercent: 100, status: 'exhausted' },
      extraUsageEnabled: false,
    });
  });

  it('derives usedPercent from used/limit and ignores unknown statuses', () => {
    expect(
      mapQuotaStatus({
        pools: [
          { poolId: 'other', meters: [{ meterId: 'five_hour', used: 1, limit: 4, status: 'odd' }] },
        ],
      }),
    ).toEqual({ five_hour: { usedPercent: 25 } });
  });

  it('returns null when nothing is usable', () => {
    expect(mapQuotaStatus({ pools: [] })).toBeNull();
    expect(
      mapQuotaStatus({ pools: [{ poolId: 'plan', meters: [{ meterId: 'five_hour' }] }] }),
    ).toBeNull();
  });
});

describe('SessionEventHub quota replay', () => {
  it('replays the latest quota_update to a late listener', () => {
    const hub = new SessionEventHub();
    hub.emit({ type: 'quota_update', quota: { five_hour: { usedPercent: 1 } } });
    hub.emit({ type: 'quota_update', quota: { five_hour: { usedPercent: 2 } } });
    hub.emit({ type: 'text_delta', text: 'x' });
    const seen: AgentSessionEvent[] = [];
    hub.on((e) => seen.push(e));
    expect(seen).toEqual([{ type: 'quota_update', quota: { five_hour: { usedPercent: 2 } } }]);
  });
});

describe('mapSessionUpdate', () => {
  it('maps text and thought chunks, drops non-text content', () => {
    expect(
      mapSessionUpdate(
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } },
        antigravityIdentity,
      ),
    ).toEqual([{ type: 'text_delta', text: 'hi' }]);
    expect(
      mapSessionUpdate(
        { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } },
        antigravityIdentity,
      ),
    ).toEqual([{ type: 'thought_delta', text: 'hmm' }]);
    expect(
      mapSessionUpdate(
        {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'image', mimeType: 'image/png', data: 'AA==' },
        },
        antigravityIdentity,
      ),
    ).toEqual([]);
  });

  it('truncates a long session title to the contract limit', () => {
    const [info] = mapSessionUpdate(
      { sessionUpdate: 'session_info_update', title: 'x'.repeat(900) },
      antigravityIdentity,
    );
    expect((info as { title: string }).title).toHaveLength(500);
  });

  it('drops tool_call_update without status, invalid usage and unrelated updates', () => {
    expect(
      mapSessionUpdate(
        { sessionUpdate: 'tool_call_update', toolCallId: 'c1', title: 'new title' },
        antigravityIdentity,
      ),
    ).toEqual([]);
    expect(
      mapSessionUpdate({ sessionUpdate: 'usage_update', used: 10, size: 0 }, antigravityIdentity),
    ).toEqual([]);
    expect(
      mapSessionUpdate(
        { sessionUpdate: 'available_commands_update', availableCommands: [] },
        antigravityIdentity,
      ),
    ).toEqual([]);
  });
});

describe('SessionEventHub process_exit replay', () => {
  it('replays process_exit (after the quota) to a late listener and ends its stream', async () => {
    const hub = new SessionEventHub();
    hub.emit({ type: 'quota_update', quota: { five_hour: { usedPercent: 1 } } });
    hub.emit({ type: 'process_exit', code: 3, signal: null });
    const seen: AgentSessionEvent[] = [];
    hub.on((e) => seen.push(e));
    expect(seen.map((e) => e.type)).toEqual(['quota_update', 'process_exit']);

    const streamed: string[] = [];
    for await (const e of sessionEventStream({ onEvent: (l) => hub.on(l) })) streamed.push(e.type);
    expect(streamed).toEqual(['quota_update', 'process_exit']);
  });
});

describe('SessionEventHub', () => {
  it('isolates a throwing listener and supports unsubscribe', () => {
    const hub = new SessionEventHub();
    const seen: string[] = [];
    hub.on(() => {
      throw new Error('broken consumer');
    });
    const off = hub.on((e) => seen.push(e.type));
    hub.emit({ type: 'text_delta', text: 'a' });
    off();
    hub.emit({ type: 'text_delta', text: 'b' });
    expect(seen).toEqual(['text_delta']);
  });
});

describe('sessionEventStream', () => {
  it('buffers events and stops on abort', async () => {
    const hub = new SessionEventHub();
    const controller = new AbortController();
    const stream = sessionEventStream({ onEvent: (l) => hub.on(l) }, controller.signal);
    const received: AgentSessionEvent[] = [];
    const consumer = (async () => {
      for await (const e of stream) received.push(e);
    })();
    hub.emit({ type: 'text_delta', text: 'a' });
    hub.emit({ type: 'text_delta', text: 'b' });
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await consumer;
    hub.emit({ type: 'text_delta', text: 'late' });
    expect(received.map((e) => (e.type === 'text_delta' ? e.text : e.type))).toEqual(['a', 'b']);
  });
});
