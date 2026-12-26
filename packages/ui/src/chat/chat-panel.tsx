// The chat of the right column. It fills whatever slot it is put into. The tutor speaks without
// a bubble; the student's words are blue, as everything the student does.
import { MAX_RENDERER_PROMPT_TEXT_CHARS } from '@tutor/contracts';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Button } from '../components/button';
import { Card } from '../components/card';
import { Icon } from '../icons/icon';
import { useLanguage } from '../i18n/use-language';
import { cn } from '../lib';
import { getTutorApi, type TutorApi } from '../theme/bridge';
import { ChatStore, type ChatItem } from './chat-store';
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

/** How close to the bottom (px) still counts as "following the stream". */
const FOLLOW_THRESHOLD = 48;

function Item({ item }: { item: ChatItem }) {
  const { t } = useLanguage();
  switch (item.kind) {
    case 'user':
      return (
        <div className="max-w-bubble self-end rounded-tt-lg rounded-br-none bg-student-soft px-pad-x-lg py-pad whitespace-pre-wrap break-words">
          {item.text}
        </div>
      );
    case 'assistant':
      return <Markdown text={item.text} />;
    case 'tool':
      return (
        <details className="text-small text-fg-muted" data-testid="tool-call">
          <summary className="cursor-pointer rounded-tt-sm focus-ring">
            {item.name ?? t.chat.tool} · {t.chat.toolStatus[item.status]}
          </summary>
          <div className="p-pad whitespace-pre-wrap break-words">
            <p>{t.chat.toolNoDetails}</p>
          </div>
        </details>
      );
    case 'notice':
      return <p className="text-small text-fg-muted">{item.text(t)}</p>;
  }
}

export function ChatPanel({
  sessionId,
  api = getTutorApi(),
  store: externalStore,
  inactiveReason,
}: ChatPanelProps) {
  const { t } = useLanguage();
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

  const sendLabel = state.busy ? t.chat.enqueue : t.chat.send;

  return (
    <div className="flex h-full min-h-0 flex-col text-chat">
      <div
        ref={log}
        role="log"
        aria-label={t.chat.log}
        aria-live="polite"
        aria-busy={state.busy}
        tabIndex={0}
        className="flex min-h-0 flex-1 flex-col gap-pad-x overflow-y-auto px-chat py-pad-x outline-offset-[-2px] focus-ring"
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
        <ul aria-label={t.chat.queue} className="flex flex-col px-chat text-small">
          {state.queue.map((message) => (
            <li key={message.id} className="flex items-center gap-gap text-fg-muted">
              <span className="min-w-0 flex-1 truncate">
                {t.chat.queued} {message.text}
              </span>
              <Button variant="ghost" size="sm" onClick={() => store.removeQueued(message.id)}>
                {t.chat.remove}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {state.sendError !== null && (
        <Card role="alert" tone="warn" className="mx-chat mb-gap flex-row items-center text-small">
          <span className="min-w-0 flex-1 break-words">
            {t.chat.notSent} {state.sendError(t)}
          </span>
          <Button size="sm" disabled={inactive || state.sessionEnded} onClick={() => store.retry()}>
            {t.chat.retry}
          </Button>
        </Card>
      )}

      <form className="flex flex-col gap-gap px-pad-x-lg pt-gap pb-pad-x-lg" onSubmit={submit}>
        {/* During a lesson never disabled: a question can be written during an answer,
            animation or check. Without one there is nowhere to send it. */}
        {inactive && (
          <p id={reasonId} className="px-pad-xs text-small text-fg-muted">
            {inactiveReason}
          </p>
        )}
        {state.busy && (
          <Button className="self-start" onClick={() => store.cancel()}>
            <Icon name="square" size="sm" />
            {t.chat.stop}
          </Button>
        )}
        <div
          className={cn(
            'flex items-end gap-gap rounded-tt-lg p-pad shadow-field',
            'has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-ring',
            inactive ? 'bg-sunken' : 'bg-surface',
          )}
        >
          <textarea
            aria-label={t.chat.input}
            placeholder={t.chat.placeholder}
            rows={2}
            maxLength={MAX_RENDERER_PROMPT_TEXT_CHARS}
            value={draft}
            disabled={inactive}
            aria-describedby={inactive ? reasonId : undefined}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            className="min-w-0 flex-1 resize-none bg-transparent px-pad text-fg outline-none placeholder:text-fg-muted disabled:text-fg-muted"
          />
          <Button
            type="submit"
            variant="primary"
            size="icon"
            aria-label={sendLabel}
            title={`${sendLabel} (Enter)`}
            disabled={inactive || !draft.trim()}
          >
            <Icon name="arrow-up" />
          </Button>
        </div>
      </form>
    </div>
  );
}
