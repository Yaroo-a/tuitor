// @vitest-environment jsdom
import { fakeSession, type FakeAgentSession } from '@tutor/testkit';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { IpcRequest, PromptResult } from '@tutor/contracts';
import type { TutorApi } from '../theme/bridge';
import { ChatPanel } from './chat-panel';
import { ChatStore } from './chat-store';

afterEach(cleanup);

type Listener = (payload: IpcRequest<'agent:event'>) => void;

/** `window.tutor` backed by the testkit fake session. */
function bridge(session?: FakeAgentSession) {
  const listeners = new Set<Listener>();
  const calls: { channel: string; request: unknown }[] = [];
  const push = (payload: IpcRequest<'agent:event'>) =>
    act(() => {
      for (const l of listeners) l(payload);
    });
  session?.onEvent((event) => {
    for (const l of listeners) l({ sessionId: session.sessionId, event });
  });
  let reject: Error | undefined;
  let during: IpcRequest<'agent:event'> | undefined;
  const api = {
    on: (_channel: string, listener: Listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invoke: async (channel: string, request: unknown): Promise<unknown> => {
      calls.push({ channel, request });
      if (reject) {
        const error = reject;
        reject = undefined;
        // An event of somebody else's turn arriving before the refusal.
        if (during) for (const l of listeners) l(during);
        throw error;
      }
      if (channel === 'agent:cancel') {
        await session?.cancel();
        return { cancelled: true };
      }
      const { blocks } = request as IpcRequest<'agent:prompt'>;
      return (await session?.prompt(blocks)) satisfies PromptResult | undefined;
    },
  } as unknown as TutorApi;
  const prompts = () =>
    calls
      .filter((c) => c.channel === 'agent:prompt')
      .map((c) => (c.request as IpcRequest<'agent:prompt'>).blocks[0]?.text);
  return {
    api,
    calls,
    prompts,
    push,
    listeners,
    failNext: (error: Error, event?: IpcRequest<'agent:event'>) => {
      reject = error;
      during = event;
    },
  };
}

const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Повідомлення' });
const ask = (text: string) => userEvent.type(input(), `${text}{Enter}`);

describe('ChatPanel', () => {
  it('builds the streamed answer from chunks', async () => {
    const session = fakeSession({
      turns: [
        {
          steps: [
            { do: 'think', text: 'secret thought' },
            { do: 'say', text: 'Попит **спад' },
            { do: 'say', text: 'ає**.' },
          ],
        },
      ],
    });
    const { api, prompts } = bridge(session);
    render(<ChatPanel api={api} sessionId={session.sessionId} />);
    await ask('Що з попитом?');
    await waitFor(() => expect(screen.getByText('спадає').tagName).toBe('STRONG'));
    expect(prompts()).toEqual(['Що з попитом?']);
    expect(screen.queryByText(/secret thought/)).toBeNull();
    expect(screen.getByRole('log').getAttribute('aria-live')).toBe('polite');
    expect(input().value).toBe('');
  });

  it('a question can be written and sent while a turn is still running', async () => {
    const session = fakeSession({
      turns: [
        { steps: [{ do: 'say', text: 'Малюю графік' }, { do: 'hang' }] },
        { steps: [{ do: 'say', text: 'Друга відповідь' }] },
      ],
    });
    const { api, prompts } = bridge(session);
    render(<ChatPanel api={api} sessionId={session.sessionId} />);
    await ask('перше');
    await screen.findByText('Малюю графік');

    expect(input().disabled).toBe(false);
    await ask('друге');
    // queued, not lost and not sent over the running turn
    expect(screen.getByRole('list', { name: 'Черга повідомлень' }).textContent).toContain('друге');
    expect(prompts()).toEqual(['перше']);

    await userEvent.click(screen.getByRole('button', { name: 'Зупинити' }));
    await screen.findByText('Друга відповідь');
    expect(session.cancelCount).toBe(1);
    expect(prompts()).toEqual(['перше', 'друге']);
    expect(screen.getByText('Відповідь зупинено.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Зупинити' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Черга повідомлень' })).toBeNull();
  });

  it('cancel calls agent:cancel for the session; a queued message can be removed', async () => {
    const session = fakeSession({ turns: [{ steps: [{ do: 'hang' }] }] });
    const { api, calls, prompts } = bridge(session);
    render(<ChatPanel api={api} sessionId={session.sessionId} />);
    await ask('перше');
    await ask('зайве');
    await userEvent.click(screen.getByRole('button', { name: 'Прибрати' }));
    await userEvent.click(screen.getByRole('button', { name: 'Зупинити' }));
    await screen.findByText('Відповідь зупинено.');
    expect(calls).toContainEqual({
      channel: 'agent:cancel',
      request: { sessionId: session.sessionId },
    });
    expect(prompts()).toEqual(['перше']);
  });

  it('shows tool calls collapsed, without payloads and without secrets', async () => {
    const { api, push } = bridge();
    render(<ChatPanel api={api} sessionId="s1" />);
    push({
      sessionId: 's1',
      event: {
        type: 'tool_call',
        callId: 'c1',
        identity: { serverName: 'tutor', toolName: 'add_element' },
      },
    });
    push({
      sessionId: 's1',
      event: {
        type: 'tool_call_update',
        callId: 'c1',
        status: 'failed',
        detail: 'boom api_key=abc123 Authorization: Bearer abcdefgh12345678',
      },
    });
    const tool = screen.getByTestId<HTMLDetailsElement>('tool-call');
    expect(tool.open).toBe(false);
    expect(tool.querySelector('summary')?.textContent).toBe('tutor/add_element · помилка');
    expect(tool.textContent).not.toContain('boom');
    expect(tool.textContent).not.toContain('abc123');
    expect(tool.textContent).not.toContain('abcdefgh12345678');
    const summary = tool.querySelector('summary');
    expect(summary).not.toBeNull();
    if (summary) await userEvent.click(summary);
    expect(tool.open).toBe(true);
    expect(tool.textContent).toContain('Без подробиць.');
    expect(tool.textContent).not.toContain('boom');
    expect(tool.textContent).not.toContain('abc123');
    expect(tool.textContent).not.toContain('abcdefgh12345678');
  });

  it('drops tool title and detail payloads from state and DOM for all tools', async () => {
    const secrets = ['73.1945', 'secret-opt-7f3', 'Підказка: звір еластичність попиту'] as const;
    const payload = secrets.join(' | ');
    const events: IpcRequest<'agent:event'>[] = [
      {
        sessionId: 's1',
        event: {
          type: 'tool_call',
          callId: 'with-id',
          identity: { serverName: 'tutor', toolName: 'lesson_set_micro_task' },
          title: payload,
        },
      },
      {
        sessionId: 's1',
        event: {
          type: 'tool_call_update',
          callId: 'with-id',
          status: 'completed',
          detail: payload,
        },
      },
      {
        sessionId: 's1',
        event: {
          type: 'tool_call',
          callId: 'no-id',
          identity: null,
          title: payload,
        },
      },
      {
        sessionId: 's1',
        event: {
          type: 'tool_call_update',
          callId: 'no-id',
          status: 'failed',
          detail: payload,
        },
      },
      {
        sessionId: 's1',
        event: {
          type: 'tool_call_update',
          callId: 'unknown-completed',
          status: 'completed',
          detail: payload,
        },
      },
      {
        sessionId: 's1',
        event: {
          type: 'tool_call_update',
          callId: 'unknown-failed',
          status: 'failed',
          detail: payload,
        },
      },
    ];

    const { api, push } = bridge();
    const store = new ChatStore(api);
    const disconnect = store.connect();
    store.setSessionId('s1');
    const { container } = render(<ChatPanel api={api} sessionId="s1" />);

    for (const event of events) push(event);

    const serializedState = JSON.stringify(store.getState());
    const toolItems = store.getState().items.filter((item) => item.kind === 'tool');
    expect(toolItems).toHaveLength(4);
    for (const item of toolItems) {
      expect(Object.keys(item).sort()).toEqual(['callId', 'id', 'kind', 'name', 'status']);
    }
    for (const secret of secrets) {
      expect(serializedState).not.toContain(secret);
      expect(container.innerHTML).not.toContain(secret);
    }

    const tools = screen.getAllByTestId<HTMLDetailsElement>('tool-call');
    expect(tools.map((tool) => tool.querySelector('summary')?.textContent)).toEqual([
      'tutor/lesson_set_micro_task · готово',
      'інструмент · помилка',
      'інструмент · готово',
      'інструмент · помилка',
    ]);
    for (const tool of tools) {
      expect(tool.open).toBe(false);
    }

    for (const tool of tools) {
      const summary = tool.querySelector('summary');
      expect(summary).not.toBeNull();
      if (summary) await userEvent.click(summary);
      expect(tool.open).toBe(true);
      expect(tool.textContent).toContain('Без подробиць.');
    }
    for (const secret of secrets) {
      expect(container.innerHTML).not.toContain(secret);
    }

    disconnect();
  });

  it('does not execute or load anything from the model markdown', () => {
    const { api, push } = bridge();
    const { container } = render(<ChatPanel api={api} sessionId="s1" />);
    push({
      sessionId: 's1',
      event: {
        type: 'text_delta',
        text: [
          '<script>window.__xss = 1</script>',
          '<img src=x onerror="window.__xss = 2">',
          '[click](javascript:window.__xss=3)',
          '![pic](https://example.com/x.png)',
          '$\\href{javascript:alert(1)}{x}$',
        ].join('\n\n'),
      },
    });
    expect(container.querySelector('script, img, a, iframe, [onerror]')).toBeNull();
    expect(container.innerHTML).not.toContain('href="javascript:');
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
  });

  it('renders inline and display formulas and keeps code as code', () => {
    const { api, push } = bridge();
    const { container } = render(<ChatPanel api={api} sessionId="s1" />);
    push({
      sessionId: 's1',
      event: {
        type: 'text_delta',
        text: 'Нехай $Q = a - bP$.\n\n$$\n\\frac{dQ}{dP}\n$$\n\n$$E_d$$\n\n```js\nconst a = "$x$";\n```',
      },
    });
    expect(container.querySelectorAll('.katex')).toHaveLength(3);
    expect(container.querySelectorAll('.katex-display')).toHaveLength(2);
    expect(container.querySelector('pre code')?.textContent).toContain('"$x$"');
  });

  it('keeps messages written before a session exists and follows the event stream', async () => {
    const session = fakeSession({ turns: [{ steps: [{ do: 'say', text: 'ok' }] }] });
    const { api, prompts, push, listeners } = bridge(session);
    const view = render(<ChatPanel api={api} />);
    await ask('рано');
    expect(prompts()).toEqual([]);
    push({ sessionId: session.sessionId, event: { type: 'session_info' } });
    await screen.findByText('ok');
    expect(prompts()).toEqual(['рано']);
    view.unmount();
    expect(listeners.size).toBe(0);
  });

  it('ignores other sessions when the session is given', () => {
    const { api, push } = bridge();
    render(<ChatPanel api={api} sessionId="s1" />);
    push({ sessionId: 'old', event: { type: 'text_delta', text: 'stale' } });
    expect(screen.queryByText('stale')).toBeNull();
  });

  it('keeps a refused message and retries it', async () => {
    const session = fakeSession({ turns: [{ steps: [{ do: 'say', text: 'ok' }] }] });
    const { api, prompts, failNext } = bridge(session);
    render(<ChatPanel api={api} sessionId={session.sessionId} />);
    failNext(new Error('a turn is already in progress in this session'));
    await ask('питання');
    expect((await screen.findByRole('alert')).textContent).toContain('already in progress');
    expect(screen.getByRole('list', { name: 'Черга повідомлень' }).textContent).toContain(
      'питання',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Повторити' }));
    await screen.findByText('ok');
    expect(prompts()).toEqual(['питання', 'питання']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps a refused message even if another turn streamed meanwhile', async () => {
    const { api, prompts, failNext } = bridge();
    render(<ChatPanel api={api} sessionId="s1" />);
    failNext(new Error('a turn is already in progress'), {
      sessionId: 's1',
      event: { type: 'text_delta', text: 'перевіряю відповідь' },
    });
    await ask('питання');
    await screen.findByRole('alert');
    expect(screen.getByText('перевіряю відповідь')).toBeTruthy();
    expect(screen.getByRole('log').textContent).not.toContain('питання');
    expect(screen.getByRole('list', { name: 'Черга повідомлень' }).textContent).toContain(
      'питання',
    );
    expect(screen.getByRole('button', { name: 'Повторити' })).toBeTruthy();
    expect(prompts()).toEqual(['питання']);
  });

  it('Shift+Enter adds a line instead of sending', async () => {
    const { api, prompts } = bridge();
    render(<ChatPanel api={api} sessionId="s1" />);
    await userEvent.type(input(), 'a{Shift>}{Enter}{/Shift}b');
    expect(input().value).toBe('a\nb');
    expect(prompts()).toEqual([]);
  });
});
