import type { AgentSessionEvent } from '@tutor/contracts';
import { AgentSessionEvent as AgentSessionEventSchema } from '@tutor/contracts';
import { describe, expect, it } from 'vitest';
import { fakeSession, FakeSessionError, type ScenarioInput } from '../src/index.ts';

const scenario: ScenarioInput = {
  turns: [
    {
      when: { contains: ['Поясни'] },
      steps: [
        { do: 'think', text: 'plan' },
        { do: 'say', text: 'Привіт' },
        { do: 'tool', name: 'board_add_text', input: { frameId: 'f1' } },
        { do: 'tool', name: 'board_add_text', foreign: true },
        { do: 'usage', used: 10, size: 100 },
      ],
    },
    { steps: [{ do: 'hang' }] },
    { steps: [{ do: 'fail', code: -32603, message: 'Quota exceeded' }] },
  ],
};

describe('FakeAgentSession', () => {
  it('emits contract-valid events and logs prompts', async () => {
    const calls: string[] = [];
    const session = fakeSession(scenario, { onTool: (c) => calls.push(`${c.server}/${c.name}`) });
    const events: AgentSessionEvent[] = [];
    session.onEvent((e) => events.push(e));

    const result = await session.prompt([{ type: 'text', text: 'Поясни попит' }]);
    expect(result.stopReason).toBe('end_turn');
    for (const e of events) expect(AgentSessionEventSchema.safeParse(e).success).toBe(true);
    expect(events.map((e) => e.type)).toEqual([
      'thought_delta',
      'text_delta',
      'tool_call',
      'tool_call_update', // in_progress
      'tool_call_update', // completed
      'tool_call',
      'tool_call_update', // foreign: denied
      'usage_update',
    ]);
    expect(calls).toEqual(['tutor/board_add_text']);
    expect(session.promptTexts).toEqual(['Поясни попит']);
    expect(events[5]).toMatchObject({ type: 'tool_call', identity: null });
    expect(events[6]).toMatchObject({ status: 'failed' });
  });

  it('ends a hung turn on cancel() and reports fail steps', async () => {
    const session = fakeSession(scenario);
    await session.prompt([{ type: 'text', text: 'Поясни' }]);
    const pending = session.prompt([{ type: 'text', text: 'x' }]);
    await session.cancel();
    expect((await pending).stopReason).toBe('cancelled');
    expect(session.cancelCount).toBe(1);

    const failed = await session.prompt([{ type: 'text', text: 'y' }]);
    expect(failed).toEqual({ stopReason: 'error', errorMessage: 'Quota exceeded' });
  });

  it('fails loudly when the scenario is exhausted or a turn does not match', async () => {
    const session = fakeSession({ turns: [{ when: { contains: ['a'] }, steps: [] }] });
    await expect(session.prompt([{ type: 'text', text: 'b' }])).rejects.toBeInstanceOf(
      FakeSessionError,
    );
    await expect(session.prompt([{ type: 'text', text: 'a' }])).rejects.toThrow(/no turn 1/);
  });

  it('counts images in prompts', async () => {
    const session = fakeSession({ turns: [{ steps: [] }] });
    await session.prompt([
      { type: 'text', text: 'Перевір' },
      { type: 'image', mimeType: 'image/png', data: 'AAAA' },
    ]);
    expect(session.imageCount).toBe(1);
  });
});
