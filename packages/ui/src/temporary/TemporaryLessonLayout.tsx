// TEMPORARY SCAFFOLD: will be replaced by the human’s design. Layout and navigation belong
// to the human; this file only hosts <Board/>, a collapsible chat slot and an empty plan-bar slot
// so the UI-01 criteria (chat collapse widens the board) are testable. Do not grow it: the
// whole screen composition lives behind this one replaceable component (used only by
// src/app/app.tsx).
import { useCallback, useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../components/button';
import { Panel } from '../components/panel';

/** Chat width while open (token --tt-chat-width, ~30%); the board gets the rest (~70%). */
export const CHAT_WIDTH = 'var(--tt-chat-width)';

export interface TemporaryLessonLayoutProps {
  /** Plan-bar slot (empty until the human’s design). */
  plan?: ReactNode;
  /** Controls on the right of the top strip (theme toggle, ...). */
  toolbar?: ReactNode;
  board: ReactNode;
  chat?: ReactNode;
  defaultChatOpen?: boolean;
  onChatOpenChange?: (open: boolean) => void;
}

/** QUESTIONS п.15: collapse chat = Ctrl/Cmd+\. */
export function isChatHotkey(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === '\\';
}

/**
 * Lesson screen: thin plan strip on top, the board in the centre (flex-1, ~70% with the chat
 * open), the chat on the right. Collapsing the chat gives its width to the board; the chat
 * stays mounted (state and streaming survive) and one click or the hotkey brings it back.
 */
export function TemporaryLessonLayout({
  plan,
  toolbar,
  board,
  chat,
  defaultChatOpen = true,
  onChatOpenChange,
}: TemporaryLessonLayoutProps) {
  const [chatOpen, setChatOpen] = useState(defaultChatOpen);
  const chatId = useId();

  const toggle = useCallback(() => {
    setChatOpen((open) => !open);
  }, []);

  useEffect(() => {
    onChatOpenChange?.(chatOpen);
  }, [chatOpen, onChatOpenChange]);

  useEffect(() => {
    // Capture phase: the board (Excalidraw) must not swallow the shortcut.
    const onKey = (e: KeyboardEvent) => {
      if (!isChatHotkey(e)) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [toggle]);

  return (
    <div className="flex h-full flex-col gap-gap bg-bg p-pad text-fg" data-testid="lesson-layout">
      <header
        className="flex h-strip shrink-0 items-center gap-gap px-pad"
        data-testid="plan-strip"
        aria-label="План уроку"
      >
        <div className="min-w-0 flex-1 truncate text-body text-fg-muted">
          {plan ?? 'План уроку з’явиться тут'}
        </div>
        {toolbar}
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0"
          aria-expanded={chatOpen}
          aria-controls={chatId}
          title="Чат (Ctrl+\)"
          onClick={toggle}
        >
          {chatOpen ? 'Сховати чат' : 'Показати чат'}
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 gap-gap">
        <main
          className="min-h-0 min-w-0 flex-1 overflow-hidden rounded-tt bg-surface shadow-tt"
          data-testid="board-area"
        >
          {board}
        </main>
        <Panel
          id={chatId}
          aria-label="Чат"
          data-testid="chat-area"
          data-open={chatOpen}
          inert={!chatOpen}
          className="min-h-0 shrink-0 overflow-hidden transition-[flex-basis]"
          style={{ flexBasis: chatOpen ? CHAT_WIDTH : '0%', minWidth: 0 }}
        >
          {chat ?? <p className="p-pad-x-lg text-body text-fg-muted">Чат з’явиться тут</p>}
        </Panel>
      </div>
    </div>
  );
}
