// The chat of the right column. It fills whatever slot it is put into. The tutor speaks on the
// left; the student's words are blue, as everything the student does.
import { MAX_RENDERER_PROMPT_TEXT_CHARS } from '@tutor/contracts';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode, Ref } from 'react';
import { Button } from '../components/button';
import { Card } from '../components/card';
import { Icon } from '../icons/icon';
import { useLanguage } from '../i18n/use-language';
import { cn } from '../lib';
import { getTutorApi, type TutorApi } from '../theme/bridge';
import { ChatStore, type ChatItem } from './chat-store';
import { Markdown } from './markdown';

/** Where the chat stands. */
export interface ChatSlot {
  /** Above the field, also while the conversation is closed: what to do now in the lesson. */
  above?: ReactNode;
  /** `above` has a button now: it stands right at the field, in the place kept for a turn. */
  aboveActs?: boolean;
  /** Another board is on the screen: the conversation is not about it and is not shown. */
  away?: boolean;
  /** Why nothing can be written now; the draft is kept. */
  inactiveReason?: string | undefined;
  /** Stands beside the composer: the pet, when it has no scene. */
  beside?: ReactNode;
  /** A narrow window: the conversation opens over what is above the composer. */
  over?:
    | {
        open: boolean;
        setOpen: (open: boolean) => void;
        toggleRef: Ref<HTMLButtonElement>;
        /** Hotkey of that button, for its tooltip. */
        hotkey: string;
      }
    | undefined;
}

export interface ChatPanelProps extends ChatSlot {
  /** Active ACP session; if omitted, taken from the incoming `agent:event` stream. */
  sessionId?: string;
  /** Preload bridge; defaults to `window.tutor`. */
  api?: TutorApi;
  /** Host-owned chat store (when provided with no `sessionId`, the host manages the session). */
  store?: ChatStore;
}

/** How close to the bottom (px) still counts as "following the stream". */
const FOLLOW_THRESHOLD = 48;

const TUTOR_BUBBLE =
  'max-w-bubble-tutor min-w-0 self-start rounded-card rounded-bl-tail bg-surface px-pad-x-lg py-pad shadow-sheet';
/** A quiet line about what happened, between the bubbles. */
const QUIET =
  'max-w-full self-start rounded-tt bg-glass px-pad-x py-pad-xs text-small text-scene-muted';

function Item({ item }: { item: ChatItem }) {
  const { t } = useLanguage();
  switch (item.kind) {
    case 'user':
      return (
        <div className="max-w-bubble self-end rounded-card rounded-br-tail bg-student-soft px-pad-x-lg py-pad whitespace-pre-wrap break-words">
          {item.text}
        </div>
      );
    case 'assistant':
      return (
        <div className={TUTOR_BUBBLE}>
          <Markdown text={item.text} />
        </div>
      );
    case 'notice':
      return <p className={QUIET}>{item.text(t)}</p>;
  }
}

function fitText(element: HTMLTextAreaElement) {
  element.style.height = 'auto';
  element.style.height = `${element.scrollHeight}px`;
}

export function ChatPanel({
  sessionId,
  api = getTutorApi(),
  store: externalStore,
  inactiveReason,
  above,
  aboveActs = false,
  beside,
  over,
  away = false,
}: ChatPanelProps) {
  const { t } = useLanguage();
  const inactive = inactiveReason !== undefined;
  const reasonId = useId();
  const unreadId = useId();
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
  // The composer grows, a line appears under the log, the window changes: the last message stays.
  useEffect(() => {
    const el = log.current;
    if (!el || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => {
      if (following.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const live = !inactive && state.sessionId !== null && !state.sessionEnded;

  const hidden = over?.open === false;
  // What came while the conversation was closed is marked on its button: answers, errors and
  // messages of the lesson.
  const news = state.items.filter(({ kind }) => kind === 'assistant' || kind === 'notice').length;
  const [seen, setSeen] = useState(news);
  // A new session starts with an empty log.
  if (seen !== news && (!hidden || seen > news)) setSeen(news);
  const unread = hidden && news > seen;

  // One line that grows with the text; the longest is `max-h-composer`, then it scrolls.
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (field.current) fitText(field.current);
  }, [draft]);
  // Another width breaks the lines in other places.
  useEffect(() => {
    const element = field.current;
    if (!element || typeof ResizeObserver !== 'function') return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      fitText(element);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (inactive || !draft.trim()) return;
    following.current = true;
    store.send(draft.trim());
    setDraft('');
    over?.setOpen(true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };

  const sendLabel = state.busy ? t.chat.enqueue : t.chat.send;

  return (
    // Over the board the two parts stand in the grid of the shell: the conversation in the row of
    // the board, never higher than it, and the rest under both.
    <div className={cn('text-chat', over ? 'contents' : 'flex h-full min-h-0 flex-col')}>
      <div
        data-conversation=""
        inert={hidden}
        className={cn(
          'flex flex-col',
          over
            ? 'z-10 col-start-1 row-start-1 h-over max-h-full min-h-0 self-end rounded-t-card bg-bg shadow-float'
            : 'min-h-0 flex-1',
          hidden && 'invisible',
        )}
      >
        <div
          ref={log}
          role="log"
          aria-label={t.chat.log}
          aria-live="polite"
          aria-busy={state.busy}
          tabIndex={0}
          className="tt-fade-top flex min-h-0 flex-1 flex-col gap-gap overflow-y-auto px-chat pt-section pb-pad outline-offset-[-2px] focus-ring"
          onScroll={(e) => {
            const el = e.currentTarget;
            following.current = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD;
          }}
        >
          {!away && state.items.map((item) => <Item key={item.id} item={item} />)}
        </div>
      </div>

      <div className={cn('flex flex-none flex-col', over && 'col-start-1 row-start-2 min-w-0')}>
        {above}
        {state.queue.length > 0 && (
          <ul
            aria-label={t.chat.queue}
            // Over the board every line of it is taken from the board.
            className={cn(
              'flex flex-col overflow-y-auto px-chat text-small',
              over ? 'max-h-queue' : 'max-h-composer',
            )}
          >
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
          <Card
            role="alert"
            tone="warn"
            className="mx-chat mb-gap flex-row items-center text-small"
          >
            <span className="min-w-0 flex-1 break-words">
              {t.chat.notSent} {state.sendError(t)}
            </span>
            <Button
              size="sm"
              disabled={inactive || state.sessionEnded}
              onClick={() => store.retry()}
            >
              {t.chat.retry}
            </Button>
          </Card>
        )}

        {/* Beside the field, not in the log: a long or a closed conversation must not hide it. */}
        {inactive && (
          <p
            id={reasonId}
            className={
              over
                ? 'px-pad-x-lg pt-pad text-small text-scene-muted'
                : cn(TUTOR_BUBBLE, 'mx-chat mt-pad')
            }
          >
            {inactiveReason}
          </p>
        )}
        {/* Heard once a turn, not with every step of the tutor. */}
        <p role="status" className="sr-only">
          {state.busy ? t.chat.activity.working : ''}
        </p>
        <form className="flex flex-col gap-gap px-pad-x-lg pt-pad pb-pad-x-lg" onSubmit={submit}>
          {/* Its place is kept for the whole lesson: the chat must not jump with every turn. */}
          {((live && !aboveActs) || state.busy) && (
            <div className="flex min-h-control items-center gap-gap">
              {state.busy && (
                <>
                  <p aria-hidden="true" className="min-w-0 flex-1 text-small text-scene-muted">
                    {t.chat.activity[state.activity]}
                  </p>
                  <Button variant="glass" onClick={() => store.cancel()}>
                    <Icon name="square" size="sm" />
                    {t.chat.stop}
                  </Button>
                </>
              )}
            </div>
          )}
          <div className="flex items-end gap-gap">
            {beside}
            {!away && over && (
              <Button
                ref={over.toggleRef}
                variant="glass"
                size="icon"
                aria-label={hidden ? t.shell.showChat : t.shell.hideChat}
                aria-expanded={over.open}
                aria-describedby={unread ? unreadId : undefined}
                title={`${hidden ? t.shell.showChat : t.shell.hideChat} (${over.hotkey})`}
                onClick={() => over.setOpen(hidden)}
                className="relative mb-pad-xs"
              >
                <Icon name={hidden ? 'message-square' : 'chevron-down'} size="lg" />
                {unread && (
                  <span
                    id={unreadId}
                    className="absolute top-0 right-0 size-dot rounded-full bg-warn"
                  >
                    <span className="sr-only">{t.chat.unread}</span>
                  </span>
                )}
              </Button>
            )}
            {/* During a lesson never disabled: a question can be written during an answer,
              animation or check. Without one there is nowhere to send it. */}
            <div
              className={cn(
                'flex min-w-0 flex-1 items-end gap-gap rounded-dialog p-pad-xs shadow-field',
                'has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-ring',
                inactive ? 'bg-glass' : 'bg-surface',
              )}
            >
              <textarea
                ref={field}
                aria-label={t.chat.input}
                placeholder={t.chat.placeholder}
                rows={1}
                maxLength={MAX_RENDERER_PROMPT_TEXT_CHARS}
                value={draft}
                disabled={inactive}
                aria-describedby={inactive ? reasonId : undefined}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKeyDown}
                className="my-composer-gap max-h-composer min-w-0 flex-1 resize-none bg-transparent px-pad-x text-chat leading-composer text-fg outline-none placeholder:text-fg-muted disabled:text-fg-muted"
              />
              <Button
                type="submit"
                variant="primary"
                size="icon"
                aria-label={sendLabel}
                title={`${sendLabel} (Enter)`}
                disabled={inactive || !draft.trim()}
                className="rounded-card"
              >
                <Icon name="arrow-up" />
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
