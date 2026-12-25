// Functional chat only: minimal neutral look from the tokens, no decisions about placement
// (QUESTIONS п.20: the human designs the screen). It fills whatever slot it is put into.
import { MAX_RENDERER_PROMPT_TEXT_CHARS } from '@tutor/contracts';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Button } from '../components/button';
import { cn } from '../lib';
import { getTutorApi, type TutorApi } from '../theme/bridge';
import { ChatStore, type ChatItem, type ToolStatus } from './chat-store';
import { Markdown } from './markdown';

export interface ChatPanelProps {
  /** Active ACP session; if omitted, taken from the incoming `agent:event` stream. */
  sessionId?: string;
  /** Preload bridge; defaults to `window.tutor`. */
  api?: TutorApi;
  /** Host-owned chat store (when provided with no `sessionId`, the host manages the session). */
  store?: ChatStore;
  /** Why nothing can be written now (shown under the chat); the draft is kept. */
  inactiveReason?: string | undefined;
}

const TOOL_STATUS: Record<ToolStatus, string> = {
  pending: 'очікує',
  in_progress: 'виконується',
  completed: 'готово',
  failed: 'помилка',
};

/** How close to the bottom (px) still counts as "following the stream". */
const FOLLOW_THRESHOLD = 48;

function Item({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="rounded-tt bg-surface-2 p-pad whitespace-pre-wrap break-words">
          {item.text}
        </div>
      );
    case 'assistant':
      return <Markdown text={item.text} />;
    case 'tool':
      return (
        <details className="text-small text-fg-muted" data-testid="tool-call">
          <summary className="cursor-pointer">
            {item.name} · {TOOL_STATUS[item.status]}
          </summary>
          <div className="p-pad whitespace-pre-wrap break-words">
            <p>Без подробиць.</p>
          </div>
        </details>
      );
    case 'notice':
      return <p className="text-small text-fg-muted">{item.text}</p>;
  }
}

export function ChatPanel({
  sessionId,
  api = getTutorApi(),
  store: externalStore,
  inactiveReason,
}: ChatPanelProps) {
  const inactive = inactiveReason !== undefined;
  const reasonId = useId();
  const [internalStore] = useState(() => externalStore ?? new ChatStore(api));
  const store = externalStore ?? internalStore;
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const [draft, setDraft] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  useEffect(() => store.connect(), [store]);
  useEffect(() => {
    if (!externalStore || sessionId !== undefined) {
      store.setSessionId(sessionId);
    }
  }, [store, externalStore, sessionId]);
  useEffect(() => {
    const el = log.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [state.items]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (inactive || !draft.trim()) return;
    following.current = true;
    store.send(draft.trim());
    setDraft('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-gap p-pad text-body">
      <div
        ref={log}
        role="log"
        aria-label="Повідомлення чату"
        aria-live="polite"
        aria-busy={state.busy}
        tabIndex={0}
        className="flex min-h-0 flex-1 flex-col gap-gap overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD;
        }}
      >
        {state.items.map((item) => (
          <Item key={item.id} item={item} />
        ))}
      </div>

      {state.queue.length > 0 && (
        <ul aria-label="Черга повідомлень" className="flex flex-col gap-gap text-small">
          {state.queue.map((message) => (
            <li key={message.id} className="flex items-center gap-gap text-fg-muted">
              <span className="min-w-0 flex-1 truncate">У черзі: {message.text}</span>
              <Button variant="ghost" size="sm" onClick={() => store.removeQueued(message.id)}>
                Прибрати
              </Button>
            </li>
          ))}
        </ul>
      )}
      {state.sendError !== null && (
        <div role="alert" className="flex items-center gap-gap text-small">
          <span className="min-w-0 flex-1 break-words">Не надіслано: {state.sendError}</span>
          <Button size="sm" disabled={inactive || state.sessionEnded} onClick={() => store.retry()}>
            Повторити
          </Button>
        </div>
      )}

      <form className="flex flex-col gap-gap" onSubmit={submit}>
        {/* During a lesson never disabled: a question can be written during an answer,
            animation or check. Without one there is nowhere to send it. */}
        {inactive && (
          <p id={reasonId} className="text-small text-fg-muted">
            {inactiveReason}
          </p>
        )}
        <textarea
          aria-label="Повідомлення"
          placeholder="Напиши питання"
          rows={2}
          maxLength={MAX_RENDERER_PROMPT_TEXT_CHARS}
          value={draft}
          disabled={inactive}
          aria-describedby={inactive ? reasonId : undefined}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          className={cn(
            'w-full resize-none rounded-tt bg-surface-2 p-pad text-fg placeholder:text-fg-muted',
            'disabled:opacity-50',
            'focus-visible:outline-2 focus-visible:outline-ring',
          )}
        />
        <div className="flex justify-end gap-gap">
          {state.busy && (
            <Button size="sm" onClick={() => store.cancel()}>
              Зупинити
            </Button>
          )}
          <Button type="submit" variant="primary" size="sm" disabled={inactive || !draft.trim()}>
            {state.busy ? 'У чергу' : 'Надіслати'}
          </Button>
        </div>
      </form>
    </div>
  );
}
