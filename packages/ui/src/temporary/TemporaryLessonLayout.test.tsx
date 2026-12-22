// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_WIDTH, TemporaryLessonLayout, isChatHotkey } from './TemporaryLessonLayout';

afterEach(cleanup);

const chatArea = () => screen.getByTestId('chat-area');

function setup(props: Partial<Parameters<typeof TemporaryLessonLayout>[0]> = {}) {
  return render(
    <TemporaryLessonLayout
      board={<div>board</div>}
      chat={<input aria-label="Повідомлення" />}
      {...props}
    />,
  );
}

describe('TemporaryLessonLayout', () => {
  it('renders plan strip on top, board and chat (open: chat takes 30%, board the rest)', () => {
    setup({ plan: 'Крок 1 з 4' });
    expect(screen.getByTestId('plan-strip').textContent).toContain('Крок 1 з 4');
    expect(screen.getByText('board')).toBeTruthy();
    expect(chatArea().dataset.open).toBe('true');
    expect(chatArea().style.flexBasis).toBe(CHAT_WIDTH);
    // the board area is the flexible one: it has no fixed basis of its own
    expect(screen.getByTestId('board-area').style.flexBasis).toBe('');
    expect(screen.getByTestId('board-area').className).toContain('flex-1');
  });

  it('collapsing the chat gives the width to the board and keeps the chat mounted', async () => {
    setup();
    const toggle = screen.getByRole('button', { name: 'Сховати чат' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    await userEvent.click(toggle);

    expect(chatArea().dataset.open).toBe('false');
    expect(chatArea().style.flexBasis).toBe('0%');
    expect(chatArea().hasAttribute('inert')).toBe(true);
    // still mounted: the draft/stream survives a collapse
    expect(screen.getByLabelText('Повідомлення')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Показати чат' }).getAttribute('aria-expanded')).toBe(
      'false',
    );

    await userEvent.click(screen.getByRole('button', { name: 'Показати чат' }));
    expect(chatArea().dataset.open).toBe('true');
    expect(chatArea().style.flexBasis).toBe(CHAT_WIDTH);
  });

  it('Ctrl+\\ and Cmd+\\ toggle the chat, other chords do not', () => {
    setup();
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true });
    expect(chatArea().dataset.open).toBe('false');
    fireEvent.keyDown(window, { key: '\\', metaKey: true });
    expect(chatArea().dataset.open).toBe('true');
    fireEvent.keyDown(window, { key: '\\' });
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(chatArea().dataset.open).toBe('true');
  });

  it('works while focus is inside the chat input', async () => {
    setup();
    await userEvent.click(screen.getByLabelText('Повідомлення'));
    await userEvent.keyboard('{Control>}\\{/Control}');
    expect(chatArea().dataset.open).toBe('false');
  });

  it('reports open state changes and honours defaultChatOpen', async () => {
    const onChange = vi.fn();
    setup({ defaultChatOpen: false, onChatOpenChange: onChange });
    expect(chatArea().dataset.open).toBe('false');
    await userEvent.click(screen.getByRole('button', { name: 'Показати чат' }));
    expect(onChange).toHaveBeenLastCalledWith(true);
  });

  it('isChatHotkey', () => {
    const base = { key: '\\', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    expect(isChatHotkey({ ...base, ctrlKey: true })).toBe(true);
    expect(isChatHotkey({ ...base, metaKey: true })).toBe(true);
    expect(isChatHotkey(base)).toBe(false);
    expect(isChatHotkey({ ...base, ctrlKey: true, altKey: true })).toBe(false);
  });
});
