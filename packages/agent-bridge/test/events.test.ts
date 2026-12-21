// Unit tests: ACP session/update -> AgentSessionEvent mapping and the event stream helper.
import { describe, expect, it } from 'vitest';
import type { AgentSessionEvent } from '@tutor/contracts';
import {
  antigravityIdentity,
  mapSessionUpdate,
  SessionEventHub,
  sessionEventStream,
} from '../src/index.js';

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

  it('truncates long titles and details to contract limits', () => {
    const [call] = mapSessionUpdate(
      { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'x'.repeat(900) },
      antigravityIdentity,
    );
    expect(call).toMatchObject({ type: 'tool_call', identity: null });
    expect((call as { title: string }).title).toHaveLength(500);
    const [upd] = mapSessionUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c1',
        status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: 'e'.repeat(5000) } }],
      },
      antigravityIdentity,
    );
    expect((upd as { detail: string }).detail).toHaveLength(2000);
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
