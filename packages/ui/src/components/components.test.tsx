// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useRef, useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Icon } from '../icons/icon';
import { LUCIDE } from '../icons/lucide';
import { Button } from './button';
import { Card } from './card';
import { Cells } from './cells';
import { Dialog } from './dialog';
import { Field } from './field';
import { List, ListRow } from './list';
import { Menu, MenuItem } from './menu';
import { Tabs } from './tabs';

afterEach(cleanup);

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});

describe('Icon', () => {
  it('every icon draws and is hidden from screen readers', () => {
    for (const name of Object.keys(LUCIDE) as (keyof typeof LUCIDE)[]) {
      const { container, unmount } = render(<Icon name={name} />);
      const svg = container.querySelector('svg')!;
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.childElementCount).toBe(LUCIDE[name].length);
      unmount();
    }
  });
});

describe('Card', () => {
  it('has the colours of its tone and a heading', () => {
    render(
      <Card tone="no" heading="Ще ні" aria-label="Вердикт">
        Текст
      </Card>,
    );
    expect(screen.getByRole('region', { name: 'Вердикт' }).className).toContain('bg-no-soft');
    expect(screen.getByRole('heading', { name: 'Ще ні' }).className).toContain('text-no');
  });
});

describe('Cells', () => {
  const states = () =>
    [...screen.getByRole('img').children].map((cell) => (cell as HTMLElement).dataset['cell']);

  it('fills the done ones and outlines the current one', () => {
    render(<Cells label="Крок 3 з 5" value={2} total={5} current={2} />);
    expect(states()).toEqual(['full', 'full', 'current', 'empty', 'empty']);
    expect(screen.getByRole('img', { name: 'Крок 3 з 5' })).toBeTruthy();
  });

  it('survives values outside the range', () => {
    const { rerender } = render(<Cells label="x" value={9} total={2} />);
    expect(states()).toEqual(['full', 'full']);
    rerender(<Cells label="x" value={-1} total={-3} />);
    expect(states()).toEqual([]);
  });
});

describe('Field', () => {
  it('ties the label, the hint and the error to the input', async () => {
    const { rerender } = render(<Field label="Назва" hint="Можна змінити" />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Назва' });
    const note = () => document.getElementById(input.getAttribute('aria-describedby')!);
    expect(note()?.textContent).toBe('Можна змінити');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    await userEvent.type(input, 'Макро');
    expect(input.value).toBe('Макро');

    rerender(<Field label="Назва" hint="Можна змінити" error="Вкажи назву" />);
    expect(note()?.textContent).toBe('Вкажи назву');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    rerender(<Field label="Назва" labelHidden icon="search" />);
    expect(input.getAttribute('aria-describedby')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Назва' })).toBe(input);
  });
});

describe('List', () => {
  it('a row opens; its own action does not open it', async () => {
    const open = vi.fn();
    const remove = vi.fn();
    render(
      <List aria-label="Матеріали">
        <ListRow
          icon="file-text"
          title="Лекція 1"
          note="Слайди"
          meta="2 січня"
          onSelect={open}
          actions={<Button onClick={remove}>Прибрати</Button>}
        />
        <ListRow title="Без дій" note="Немає субтитрів" attention />
      </List>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Прибрати' }));
    expect([open.mock.calls.length, remove.mock.calls.length]).toEqual([0, 1]);
    await userEvent.click(screen.getByRole('button', { name: 'Лекція 1' }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(screen.getByText('Немає субтитрів').className).toContain('text-warn');
  });
});

describe('Tabs', () => {
  function Example() {
    const [tab, setTab] = useState<'a' | 'b' | 'c'>('a');
    const tabs = [
      { id: 'a', label: 'Огляд' },
      { id: 'b', label: 'Матеріали' },
      { id: 'c', label: 'Джерела' },
    ] as const;
    return (
      <Tabs label="Розділи" tabs={tabs} value={tab} onChange={setTab}>
        вміст {tab}
      </Tabs>
    );
  }

  it('arrows, Home and End choose and move the focus; one stop for Tab', async () => {
    const user = userEvent.setup();
    render(<Example />);
    await user.tab();
    for (const [key, name, content] of [
      ['ArrowRight', 'Матеріали', 'b'],
      ['ArrowLeft', 'Огляд', 'a'],
      ['ArrowLeft', 'Джерела', 'c'],
      ['ArrowRight', 'Огляд', 'a'],
      ['End', 'Джерела', 'c'],
      ['Home', 'Огляд', 'a'],
    ]) {
      await user.keyboard(`{${key}}`);
      const tab = screen.getByRole('tab', { selected: true });
      expect(tab.textContent).toBe(name);
      expect(document.activeElement).toBe(tab);
      expect(screen.getByRole('tabpanel', { name }).textContent).toBe(`вміст ${content}`);
    }
    expect(screen.getAllByRole('tab').map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
    await user.click(screen.getByRole('tab', { name: 'Матеріали' }));
    expect(screen.getByRole('tabpanel').textContent).toBe('вміст b');
  });
});

describe('Menu', () => {
  it('marks the checked item with an icon and a dangerous one with its colour', async () => {
    const pick = vi.fn();
    render(
      <Menu label="Дії" trigger="…">
        <MenuItem checked onSelect={() => undefined}>
          Увімкнено
        </MenuItem>
        <MenuItem icon="x" danger onSelect={pick}>
          Відʼєднати
        </MenuItem>
      </Menu>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Дії' }));
    expect(
      screen.getByRole('menuitemradio', { name: 'Увімкнено' }).querySelector('[data-icon="check"]'),
    ).toBeTruthy();
    const danger = screen.getByRole('menuitem', { name: 'Відʼєднати' });
    expect(danger.className).toContain('text-danger');
    await userEvent.click(danger);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('Dialog', () => {
  it('opens as a modal, asks to close and keeps its keys from the board', async () => {
    const close = vi.fn();
    const boardKey = vi.fn();
    document.addEventListener('keydown', boardKey);
    const view = (open: boolean) => (
      <Dialog open={open} onClose={close} title="Новий курс" footer={<Button>Далі</Button>}>
        <Field label="Назва" />
      </Dialog>
    );
    const { rerender } = render(view(false));
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(view(true));
    const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Новий курс' });
    expect(dialog.open).toBe(true);
    await userEvent.type(screen.getByRole('textbox', { name: 'Назва' }), 'r');
    expect(boardKey).not.toHaveBeenCalled();

    // Escape: the browser sends `cancel`; only the owner closes.
    expect(fireEvent(dialog, new Event('cancel', { cancelable: true }))).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
    expect(dialog.open).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Закрити' }));
    expect(close).toHaveBeenCalledTimes(2);
    rerender(view(false));
    expect(screen.queryByRole('dialog')).toBeNull();
    document.removeEventListener('keydown', boardKey);
  });

  function DialogHarness({ onBeforeClose }: { onBeforeClose?: () => void }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button onClick={() => setOpen(true)}>Відкрити</Button>
        <Dialog
          open={open}
          onClose={() => {
            setOpen(false);
            onBeforeClose?.();
          }}
          title="Новий курс"
        >
          <Field label="Назва" />
        </Dialog>
      </>
    );
  }

  it('returns focus to the opener on Escape', async () => {
    render(<DialogHarness />);
    const opener = screen.getByRole('button', { name: 'Відкрити' });
    await userEvent.click(opener);
    const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Новий курс' });
    screen.getByRole('textbox', { name: 'Назва' }).focus();
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('returns focus to the opener on close button click', async () => {
    render(<DialogHarness />);
    const opener = screen.getByRole('button', { name: 'Відкрити' });
    await userEvent.click(opener);
    await userEvent.click(screen.getByRole('button', { name: 'Закрити' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('returns focus to the opener on programmatic close', () => {
    const view = (open: boolean) => (
      <>
        <Button>Відкрити</Button>
        <Dialog open={open} onClose={() => undefined} title="Новий курс">
          <Field label="Назва" />
        </Dialog>
      </>
    );
    const { rerender } = render(view(false));
    const opener = screen.getByRole('button', { name: 'Відкрити' });
    opener.focus();
    rerender(view(true));
    screen.getByRole('textbox', { name: 'Назва' }).focus();
    rerender(view(false));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('returns focus to the opener when closed directly via dialog.close()', () => {
    const openerView = render(<Button>Відкрити</Button>);
    const opener = openerView.getByRole('button', { name: 'Відкрити' });
    opener.focus();
    render(
      <Dialog open onClose={() => undefined} title="Новий курс">
        <Field label="Назва" />
      </Dialog>,
    );
    const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Новий курс' });
    screen.getByRole('textbox', { name: 'Назва' }).focus();
    dialog.close();
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('returns focus to the opener when unmounted while open', () => {
    const openerView = render(<Button>Відкрити</Button>);
    const opener = openerView.getByRole('button', { name: 'Відкрити' });
    opener.focus();
    const dialogView = render(
      <Dialog open onClose={() => undefined} title="Новий курс">
        <Field label="Назва" />
      </Dialog>,
    );
    screen.getByRole('textbox', { name: 'Назва' }).focus();
    dialogView.unmount();
    expect(document.activeElement).toBe(opener);
  });

  it('does not steal focus if the consumer moves it during close', async () => {
    function RedirectOnClose() {
      const otherRef = useRef<HTMLButtonElement>(null);
      return (
        <>
          <DialogHarness onBeforeClose={() => otherRef.current?.focus()} />
          <Button ref={otherRef}>Інше</Button>
        </>
      );
    }
    render(<RedirectOnClose />);
    const other = screen.getByRole('button', { name: 'Інше' });
    await userEvent.click(screen.getByRole('button', { name: 'Відкрити' }));
    await userEvent.click(screen.getByRole('button', { name: 'Закрити' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(other);
  });

  it('leaves focus alone if the opener is removed or disabled before close', () => {
    const openerView = render(<Button>Відкрити</Button>);
    const opener = screen.getByRole<HTMLButtonElement>('button', { name: 'Відкрити' });
    const focusSpy = vi.spyOn(opener, 'focus');

    opener.focus();
    focusSpy.mockClear();
    const disabledDialog = render(
      <Dialog open onClose={() => undefined} title="Новий курс">
        <Field label="Назва" />
      </Dialog>,
    );
    screen.getByRole('textbox', { name: 'Назва' }).focus();
    opener.disabled = true;
    disabledDialog.unmount();
    expect(focusSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);

    opener.disabled = false;
    opener.focus();
    focusSpy.mockClear();
    const removedDialog = render(
      <Dialog open onClose={() => undefined} title="Новий курс">
        <Field label="Назва" />
      </Dialog>,
    );
    screen.getByRole('textbox', { name: 'Назва' }).focus();
    openerView.unmount();
    removedDialog.unmount();
    expect(focusSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
    focusSpy.mockRestore();
  });

  it('keeps the dialog open and restores focus on close under React StrictMode', () => {
    const openerView = render(<Button>Відкрити</Button>);
    const opener = openerView.getByRole('button', { name: 'Відкрити' });
    opener.focus();
    const dialogView = render(
      <StrictMode>
        <Dialog open onClose={() => undefined} title="Новий курс">
          <Field label="Назва" />
        </Dialog>
      </StrictMode>,
    );
    expect(screen.getByRole<HTMLDialogElement>('dialog', { name: 'Новий курс' }).open).toBe(true);
    screen.getByRole('textbox', { name: 'Назва' }).focus();
    dialogView.unmount();
    expect(document.activeElement).toBe(opener);
  });
});
