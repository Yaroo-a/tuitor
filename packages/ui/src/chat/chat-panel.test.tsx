// @vitest-environment jsdom
import { fakeSession, type FakeAgentSession } from '@tutor/testkit';
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentTurnPayload, IpcRequest, PromptResult } from '@tutor/contracts';
import type { TutorApi } from '../theme/bridge';
import { ChatPanel } from './chat-panel';
import { ChatStore } from './chat-store';
import { formatPromptError } from '../i18n/errors';
import { uk } from '../i18n/uk';

afterEach(cleanup);

type AnyListener = (payload: never) => void;

/** `window.tutor` backed by the testkit fake session, routing push listeners by channel. */
function bridge(session?: FakeAgentSession) {
  const byChannel = new Map<string, Set<AnyListener>>();
  const calls: { channel: string; request: unknown }[] = [];
  const getSet = (channel: string) => {
    let set = byChannel.get(channel);
    if (!set) {
      set = new Set();
      byChannel.set(channel, set);
    }
    return set;
  };
  const emit = (channel: string, payload: unknown) => {
    const set = byChannel.get(channel);
    if (!set) return;
    for (const listener of set) listener(payload as never);
  };
  const push = (payload: IpcRequest<'agent:event'>) =>
    act(() => {
      emit('agent:event', payload);
    });
  const pushTurn = (payload: AgentTurnPayload) =>
    act(() => {
      emit('agent:turn', payload);
    });
  const listenerCount = (channel?: string) => {
    if (channel !== undefined) return byChannel.get(channel)?.size ?? 0;
    let total = 0;
    for (const set of byChannel.values()) total += set.size;
    return total;
  };
  session?.onEvent((event) => {
    emit('agent:event', { sessionId: session.sessionId, event });
  });
  let reject: Error | undefined;
  let during: IpcRequest<'agent:event'> | undefined;
  const api = {
    on: (channel: string, listener: AnyListener) => {
      const set = getSet(channel);
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
    invoke: async (channel: string, request: unknown): Promise<unknown> => {
      calls.push({ channel, request });
      if (reject) {
        const error = reject;
        reject = undefined;
        // An event of somebody else's turn arriving before the refusal.
        if (during) emit('agent:event', during);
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
    pushTurn,
    listenerCount,
    failNext: (error: Error, event?: IpcRequest<'agent:event'>) => {
      reject = error;
      during = event;
    },
  };
}

const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Повідомлення' });
const ask = (text: string) => userEvent.type(input(), `${text}{Enter}`);

describe('ChatPanel', () => {
  it('the last message stays in view when the log gets lower, unless the student reads above', () => {
    const resized = new Map<Element, () => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(readonly run: () => void) {}
        observe(element: Element) {
          resized.set(element, this.run);
        }
        disconnect() {}
      },
    );
    render(<ChatPanel api={bridge().api} />);
    const log = screen.getByRole('log');
    Object.defineProperties(log, {
      scrollHeight: { value: 900 },
      clientHeight: { value: 300 },
    });
    resized.get(log)!();
    expect(log.scrollTop).toBe(900);
    log.scrollTop = 100;
    fireEvent.scroll(log);
    resized.get(log)!();
    expect(log.scrollTop).toBe(100);
    vi.unstubAllGlobals();
  });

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
    const { api, prompts, push, listenerCount } = bridge(session);
    const view = render(<ChatPanel api={api} />);
    await ask('рано');
    expect(prompts()).toEqual([]);
    push({ sessionId: session.sessionId, event: { type: 'session_info' } });
    await screen.findByText('ok');
    expect(prompts()).toEqual(['рано']);
    view.unmount();
    expect(listenerCount()).toBe(0);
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
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(uk.errors.prompt.unknown);
    expect(alert.textContent).not.toContain('already in progress');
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

  it('shows busy on stage/check turns, queues messages, and cancels running turn', async () => {
    const session = fakeSession({ turns: [{ steps: [{ do: 'say', text: 'відповідь чату' }] }] });
    const { api, calls, prompts, pushTurn } = bridge(session);
    render(<ChatPanel api={api} sessionId={session.sessionId} />);

    // Stage turn starts -> busy, queue waits, stop calls agent:cancel
    pushTurn({ sessionId: session.sessionId, turnId: 't-stage', kind: 'stage', state: 'started' });
    expect(screen.getByRole('log').getAttribute('aria-busy')).toBe('true');
    await ask('під час етапу');
    expect(prompts()).toEqual([]);
    expect(screen.getByRole('list', { name: 'Черга повідомлень' }).textContent).toContain(
      'під час етапу',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Зупинити' }));
    expect(calls).toContainEqual({
      channel: 'agent:cancel',
      request: { sessionId: session.sessionId },
    });

    // Stage turn ends -> queued chat message is sent
    pushTurn({
      sessionId: session.sessionId,
      turnId: 't-stage',
      kind: 'stage',
      state: 'finished',
      stopReason: 'end_turn',
      taskReady: true,
    });
    await screen.findByText('відповідь чату');
    expect(prompts()).toEqual(['під час етапу']);
    expect(screen.getByRole('log').getAttribute('aria-busy')).toBe('false');

    // Check turn starts -> busy again, stop calls agent:cancel
    pushTurn({ sessionId: session.sessionId, turnId: 't-check', kind: 'check', state: 'started' });
    expect(screen.getByRole('log').getAttribute('aria-busy')).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'Зупинити' }));
    expect(calls.filter((c) => c.channel === 'agent:cancel').length).toBe(2);
    pushTurn({
      sessionId: session.sessionId,
      turnId: 't-check',
      kind: 'check',
      state: 'finished',
      stopReason: 'end_turn',
    });
    expect(screen.getByRole('log').getAttribute('aria-busy')).toBe('false');
  });

  it('never merges assistant text across different turns', () => {
    const { api, push, pushTurn } = bridge();
    const store = new ChatStore(api);
    const disconnect = store.connect();
    store.setSessionId('s1');

    pushTurn({ sessionId: 's1', turnId: 't1', kind: 'stage', state: 'started' });
    push({ sessionId: 's1', event: { type: 'text_delta', text: 'Перший ' } });
    push({ sessionId: 's1', event: { type: 'text_delta', text: 'хід' } });
    pushTurn({
      sessionId: 's1',
      turnId: 't1',
      kind: 'stage',
      state: 'finished',
      stopReason: 'end_turn',
      taskReady: true,
    });

    pushTurn({ sessionId: 's1', turnId: 't2', kind: 'check', state: 'started' });
    push({ sessionId: 's1', event: { type: 'text_delta', text: 'Другий хід' } });
    pushTurn({
      sessionId: 's1',
      turnId: 't2',
      kind: 'check',
      state: 'finished',
      stopReason: 'end_turn',
    });

    // Even if finished was missed, started closes the previous assistant message
    push({ sessionId: 's1', event: { type: 'text_delta', text: 'Третій' } });
    pushTurn({ sessionId: 's1', turnId: 't3', kind: 'stage', state: 'started' });
    push({ sessionId: 's1', event: { type: 'text_delta', text: 'Четвертий' } });

    const assistantTexts = store
      .getState()
      .items.filter((i) => i.kind === 'assistant')
      .map((i) => i.text);
    expect(assistantTexts).toEqual(['Перший хід', 'Другий хід', 'Третій', 'Четвертий']);
    disconnect();
  });

  it('emits one notice per non-end_turn turn and never duplicates for chat turns', async () => {
    let resolvePrompt!: (result: PromptResult) => void;
    const listenersByChannel = new Map<string, Set<AnyListener>>();
    const api = {
      on: (channel: string, listener: AnyListener) => {
        const set = listenersByChannel.get(channel) ?? new Set<AnyListener>();
        set.add(listener);
        listenersByChannel.set(channel, set);
        return () => set.delete(listener);
      },
      invoke: () =>
        new Promise<PromptResult>((resolve) => {
          resolvePrompt = resolve;
        }),
    } as unknown as TutorApi;
    const emitTurn = (payload: AgentTurnPayload) => {
      for (const l of listenersByChannel.get('agent:turn') ?? []) l(payload as never);
    };

    const store = new ChatStore(api);
    const disconnect = store.connect();
    store.setSessionId('s1');

    // Stage turn ends with limit_reached and taskReady: false
    emitTurn({
      sessionId: 's1',
      turnId: 'st1',
      kind: 'stage',
      state: 'finished',
      stopReason: 'limit_reached',
      taskReady: false,
    });
    expect(
      store
        .getState()
        .items.filter((i) => i.kind === 'notice')
        .map((i) => i.text(uk)),
    ).toEqual(['Досягнуто ліміт провайдера.', uk.turn.noTask]);

    // Check turn ends with timeout -> one notice
    emitTurn({
      sessionId: 's1',
      turnId: 'ch1',
      kind: 'check',
      state: 'finished',
      stopReason: 'timeout',
    });
    expect(
      store
        .getState()
        .items.filter((i) => i.kind === 'notice')
        .map((i) => i.text(uk)),
    ).toEqual(['Досягнуто ліміт провайдера.', uk.turn.noTask, 'Агент не відповів вчасно.']);

    // Chat turn: agent:turn finished arrives before prompt resolves -> only one notice
    store.send('привіт');
    emitTurn({ sessionId: 's1', turnId: 'chat1', kind: 'chat', state: 'started' });
    emitTurn({
      sessionId: 's1',
      turnId: 'chat1',
      kind: 'chat',
      state: 'finished',
      stopReason: 'cancelled',
    });
    expect(
      store
        .getState()
        .items.filter((i) => i.kind === 'notice' && i.text(uk) === 'Відповідь зупинено.'),
    ).toHaveLength(0);
    resolvePrompt({ stopReason: 'cancelled' });
    await waitFor(() =>
      expect(
        store
          .getState()
          .items.filter((i) => i.kind === 'notice' && i.text(uk) === 'Відповідь зупинено.'),
      ).toHaveLength(1),
    );

    // Chat turn: prompt resolves before agent:turn finished arrives -> still only one notice
    store.send('ще раз');
    emitTurn({ sessionId: 's1', turnId: 'chat2', kind: 'chat', state: 'started' });
    resolvePrompt({ stopReason: 'error', errorMessage: 'boom' });
    await waitFor(() =>
      expect(
        store
          .getState()
          .items.filter((i) => i.kind === 'notice' && i.text(uk).startsWith('Помилка')),
      ).toHaveLength(1),
    );
    emitTurn({
      sessionId: 's1',
      turnId: 'chat2',
      kind: 'chat',
      state: 'finished',
      stopReason: 'error',
    });
    expect(
      store.getState().items.filter((i) => i.kind === 'notice' && i.text(uk).startsWith('Помилка')),
    ).toHaveLength(1);

    disconnect();
  });

  it('retry sends a refused message once without duplicating the question in the log', async () => {
    let rejectFirst = true;
    const sent: string[] = [];
    let resolveSecond!: (result: PromptResult) => void;
    const api = {
      on: () => () => undefined,
      invoke: (_channel: string, req: IpcRequest<'agent:prompt'>) => {
        sent.push(req.blocks[0]?.text ?? '');
        if (rejectFirst) {
          rejectFirst = false;
          return Promise.reject(new Error('[invalid_session] session_ended'));
        }
        return new Promise<PromptResult>((resolve) => {
          resolveSecond = resolve;
        });
      },
    } as unknown as TutorApi;

    const store = new ChatStore(api);
    store.setSessionId('s1');
    store.send('єдине питання');
    await waitFor(() => expect(store.getState().sendError).not.toBeNull());
    expect(store.getState().items.filter((i) => i.kind === 'user')).toHaveLength(0);
    expect(store.getState().queue.map((m) => m.text)).toEqual(['єдине питання']);

    // Double retry while sending sends only one request
    store.retry();
    store.retry();
    expect(sent).toEqual(['єдине питання', 'єдине питання']);
    expect(store.getState().items.filter((i) => i.kind === 'user')).toHaveLength(1);
    expect(store.getState().queue).toHaveLength(0);

    resolveSecond({ stopReason: 'end_turn' });
    await waitFor(() => expect(store.getState().busy).toBe(false));
    expect(store.getState().items.filter((i) => i.kind === 'user')).toHaveLength(1);
  });

  it('keeps queued and session_ended messages on session change without auto-send', async () => {
    const sent: { sessionId: string; text: string }[] = [];
    let rejectInFlight!: (error: Error) => void;
    const listenersByChannel = new Map<string, Set<AnyListener>>();
    const api = {
      on: (channel: string, listener: AnyListener) => {
        const set = listenersByChannel.get(channel) ?? new Set<AnyListener>();
        set.add(listener);
        listenersByChannel.set(channel, set);
        return () => set.delete(listener);
      },
      invoke: (_channel: string, req: IpcRequest<'agent:prompt'>) => {
        const text = req.blocks[0]?.text ?? '';
        sent.push({ sessionId: req.sessionId, text });
        if (req.sessionId === 's1') {
          return new Promise<PromptResult>((_resolve, reject) => {
            rejectInFlight = reject;
          });
        }
        return Promise.resolve<PromptResult>({ stopReason: 'end_turn' });
      },
    } as unknown as TutorApi;
    const emitEvent = (payload: IpcRequest<'agent:event'>) => {
      for (const l of listenersByChannel.get('agent:event') ?? []) l(payload as never);
    };

    const store = new ChatStore(api);
    const disconnect = store.connect();
    store.setSessionId('s1');

    // First message is in flight on s1; second message waits in queue
    store.send('в польоті');
    store.send('у черзі');
    expect(sent).toEqual([{ sessionId: 's1', text: 'в польоті' }]);
    expect(store.getState().queue.map((m) => m.text)).toEqual(['у черзі']);

    // Session switches to s2 before s1's prompt rejects
    store.setSessionId('s2');
    expect(store.getState().queue.map((m) => m.text)).toEqual(['у черзі']);
    expect(store.getState().sendError).not.toBeNull();
    // Not sent automatically to s2
    expect(sent).toEqual([{ sessionId: 's1', text: 'в польоті' }]);

    // Late session_ended rejection from s1 returns the first message to the queue too
    rejectInFlight(new Error('[invalid_session] the agent session has ended'));
    await waitFor(() =>
      expect(store.getState().queue.map((m) => m.text)).toEqual(['в польоті', 'у черзі']),
    );
    // Still NOT sent automatically to s2
    expect(sent).toEqual([{ sessionId: 's1', text: 'в польоті' }]);

    // Events from retired session s1 are ignored
    emitEvent({ sessionId: 's1', event: { type: 'text_delta', text: 'запізнілий' } });
    expect(store.getState().items.some((i) => i.kind === 'assistant')).toBe(false);

    // Retry explicitly sends them to s2
    store.retry();
    await waitFor(() =>
      expect(sent).toEqual([
        { sessionId: 's1', text: 'в польоті' },
        { sessionId: 's2', text: 'в польоті' },
        { sessionId: 's2', text: 'у черзі' },
      ]),
    );
    disconnect();
  });

  it('unsubscribes agent:event and agent:turn cleanly under StrictMode and unmount', () => {
    const { api, listenerCount } = bridge();
    const view = render(
      <StrictMode>
        <ChatPanel api={api} sessionId="s1" />
      </StrictMode>,
    );
    expect(listenerCount('agent:event')).toBe(1);
    expect(listenerCount('agent:turn')).toBe(1);
    view.unmount();
    expect(listenerCount()).toBe(0);
  });
});

/** A bridge whose `agent:prompt` / `agent:cancel` calls are settled by the test. */
function manualBridge() {
  const sent: { sessionId: string; text: string }[] = [];
  const pending: {
    resolve: (result: PromptResult) => void;
    reject: (error: Error) => void;
  }[] = [];
  const listeners = new Map<string, AnyListener>();
  const api = {
    on: (channel: string, listener: AnyListener) => {
      listeners.set(channel, listener);
      return () => listeners.delete(channel);
    },
    invoke: (_channel: string, request: Partial<IpcRequest<'agent:prompt'>>) => {
      sent.push({ sessionId: request.sessionId ?? '', text: request.blocks?.[0]?.text ?? '' });
      return new Promise<PromptResult>((resolve, reject) => pending.push({ resolve, reject }));
    },
  } as unknown as TutorApi;
  const store = new ChatStore(api);
  store.connect();
  const turn = (payload: AgentTurnPayload) => listeners.get('agent:turn')?.(payload as never);
  const event = (payload: IpcRequest<'agent:event'>) =>
    listeners.get('agent:event')?.(payload as never);
  const bubbles = () => store.getState().items.filter((i) => i.kind === 'user');
  const queued = () => store.getState().queue.map((m) => m.text);
  const notices = () =>
    store
      .getState()
      .items.filter((i) => i.kind === 'notice')
      .map((i) => i.text(uk));
  return { store, sent, pending, turn, event, bubbles, queued, notices };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const RAW = "Error invoking remote method 'agent:prompt': IpcError:";

describe('ChatStore around «Стоп» and between lessons', () => {
  it('holds the queue while stopping: a killed turn finishing first sends nothing', () => {
    const { store, sent, turn, queued } = manualBridge();
    store.setSessionId('s1');
    turn({ sessionId: 's1', turnId: 'st', kind: 'stage', state: 'started' });
    store.send('з черги');
    store.holdSending();
    turn({
      sessionId: 's1',
      turnId: 'st',
      kind: 'stage',
      state: 'finished',
      stopReason: 'killed',
    });
    expect(sent).toEqual([]);
    store.retireSession();
    expect(sent).toEqual([]);
    expect(queued()).toEqual(['з черги']);
    expect(store.getState().sendError?.(uk)).toBe(uk.turn.lessonStopped);
  });

  it('sends the queue on when the stop fails', () => {
    const { store, sent, turn } = manualBridge();
    store.setSessionId('s1');
    turn({ sessionId: 's1', turnId: 'st', kind: 'stage', state: 'started' });
    store.send('з черги');
    store.holdSending();
    turn({
      sessionId: 's1',
      turnId: 'st',
      kind: 'stage',
      state: 'finished',
      stopReason: 'cancelled',
    });
    expect(sent).toEqual([]);
    store.resumeSending();
    expect(sent).toEqual([{ sessionId: 's1', text: 'з черги' }]);
  });

  it('a message written between lessons waits for «Повторити», also in the new session', () => {
    const { store, sent, queued } = manualBridge();
    store.setSessionId('s1');
    store.retireSession();
    store.send('між уроками');
    expect(sent).toEqual([]);
    expect(queued()).toEqual(['між уроками']);
    expect(store.getState().sendError?.(uk)).toBe(uk.turn.lessonStopped);
    store.retry();
    expect(sent).toEqual([]);
    expect(store.getState().sendError?.(uk)).toBe(uk.turn.lessonStopped);

    store.setSessionId('s2');
    expect(sent).toEqual([]);
    expect(store.getState().sendError?.(uk)).toBe(uk.turn.sessionChanged);
    store.retry();
    expect(sent).toEqual([{ sessionId: 's2', text: 'між уроками' }]);
  });

  it('a dead CLI keeps messages back and says to press «Стоп»', () => {
    const { store, sent, event, queued } = manualBridge();
    store.setSessionId('s1');
    event({ sessionId: 's1', event: { type: 'process_exit', code: 1, signal: null } });
    store.send('після падіння');
    expect(sent).toEqual([]);
    expect(queued()).toEqual(['після падіння']);
    expect(store.getState().sendError?.(uk)).toBe(uk.errors.prompt.sessionEnded);
  });

  it.each([
    ['retired, session gone', false, `${RAW} [invalid_session] sessionId does not match`],
    ['retired, other refusal', false, `${RAW} [internal] internal error in "agent:prompt"`],
    ['replaced, other refusal', true, `${RAW} [invalid_request] withdrawn`],
  ])('a late refusal leaves no duplicate (%s)', async (_name, replaced, message) => {
    const { store, sent, pending, bubbles, queued } = manualBridge();
    store.setSessionId('s1');
    store.send('одне');
    if (replaced) store.setSessionId('s2');
    else store.retireSession();
    pending[0]?.reject(new Error(message));
    await tick();
    expect(bubbles()).toEqual([]);
    expect(queued()).toEqual(['одне']);
    expect(store.getState().sendError?.(uk)).toBe(
      replaced ? uk.turn.sessionChanged : uk.turn.lessonStopped,
    );
    if (!replaced) store.setSessionId('s2');
    store.retry();
    store.retry();
    expect(sent.slice(1)).toEqual([{ sessionId: 's2', text: 'одне' }]);
    expect(bubbles()).toHaveLength(1);
    expect(queued()).toEqual([]);
  });

  it.each([
    ['invalid_session', uk.errors.prompt.sessionEnded],
    ['invalid_request', uk.errors.prompt.invalid_request],
    ['invalid_response', uk.errors.codes.invalid_response],
    ['untrusted_sender', uk.errors.codes.untrusted_sender],
    ['internal', uk.errors.codes.internal],
    ['something_new', uk.errors.prompt.unknown],
  ])('shows a fixed line for a refusal with [%s]', async (code, line) => {
    const { store, pending } = manualBridge();
    store.setSessionId('s1');
    store.send('питання');
    pending[0]?.reject(new Error(`${RAW} [${code}] /home/x/secret.ts:1 at foo`));
    await tick();
    expect(store.getState().sendError?.(uk)).toBe(line);
  });

  it('never shows the text of an unknown error, a failed stop or a provider message', async () => {
    expect(formatPromptError('boom at /home/x')(uk)).toBe(uk.errors.prompt.unknown);
    for (const [code, line] of [
      ['internal', uk.errors.cancel.unknown],
      ['invalid_session', uk.errors.cancel.sessionEnded],
    ]) {
      const { store, pending, turn, notices } = manualBridge();
      store.setSessionId('s1');
      turn({ sessionId: 's1', turnId: 't', kind: 'stage', state: 'started' });
      store.cancel();
      pending[0]?.reject(new Error(`${RAW} [${code}] /home/x`));
      await tick();
      expect(notices()).toEqual([line]);
    }
    const { store, pending, notices } = manualBridge();
    store.setSessionId('s1');
    store.send('питання');
    pending[0]?.resolve({ stopReason: 'error', errorMessage: 'ENOENT /home/x/agent' });
    await tick();
    expect(notices()).toEqual(['Помилка агента.']);
  });

  it('one notice when the answer arrives before both turn events', async () => {
    const { store, pending, turn, notices } = manualBridge();
    store.setSessionId('s1');
    store.send('перше');
    pending[0]?.resolve({ stopReason: 'cancelled' });
    await tick();
    store.send('друге');
    turn({ sessionId: 's1', turnId: 'c1', kind: 'chat', state: 'started' });
    turn({
      sessionId: 's1',
      turnId: 'c1',
      kind: 'chat',
      state: 'finished',
      stopReason: 'cancelled',
    });
    expect(notices()).toEqual(['Відповідь зупинено.']);

    // The next prompt still owns its own turn.
    turn({ sessionId: 's1', turnId: 'c2', kind: 'chat', state: 'started' });
    turn({
      sessionId: 's1',
      turnId: 'c2',
      kind: 'chat',
      state: 'finished',
      stopReason: 'max_tokens',
    });
    pending[1]?.resolve({ stopReason: 'max_tokens' });
    await tick();
    expect(notices()).toHaveLength(2);
    expect(store.getState().busy).toBe(false);
  });
});
