import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Icon, type IconName } from '../icons/icon';
import { cn } from '../lib';
import { buttonVariants } from './button';

export interface MenuProps {
  /** Accessible name of the button and of the menu. */
  label: string;
  /** Visible content of the button. */
  trigger: ReactNode;
  triggerClassName?: string;
  /** Tooltip of a button that shows only an icon. */
  title?: string;
  /** Extra text for screen readers about the button (e.g. that something needs attention). */
  description?: string | undefined;
  /** Lines above the items that are read but cannot be chosen. */
  header?: ReactNode;
  children: ReactNode;
}

const ITEM = '[role^="menuitem"]';

/**
 * Dropdown menu (WAI-ARIA menu button): arrows, Home and End move between items; Escape, Tab,
 * a choice and a click outside close it, and the focus returns to the button. Left and Right move
 * inside `MenuSegments`.
 */
export function Menu({
  label,
  trigger,
  triggerClassName,
  title,
  description,
  header,
  children,
}: MenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const headerId = useId();
  const descriptionId = useId();

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>(ITEM) ?? [])];

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const all = items();
    // A menu of one choice opens on the chosen item, a menu of actions on the first one.
    const oneChoice = all.every((item) => item.role === 'menuitemradio');
    const checked = all.find((item) => item.getAttribute('aria-checked') === 'true');
    ((oneChoice ? checked : undefined) ?? all[0])?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [open]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (!open) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(true);
      }
      return;
    }
    // While the menu is open the keys are its own: the board must not move things with arrows.
    event.stopPropagation();
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next: Record<string, number> = {
      ArrowDown: (at + 1) % all.length,
      ArrowUp: (at <= 0 ? all.length : at) - 1,
      Home: 0,
      End: all.length - 1,
    };
    const active = document.activeElement;
    const segments = [...(active?.closest('[data-segments]')?.querySelectorAll(ITEM) ?? [])];
    if (segments.length > 0 && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      const step = event.key === 'ArrowRight' ? 1 : segments.length - 1;
      const target = segments[(segments.indexOf(active!) + step) % segments.length];
      (target as HTMLElement).focus();
      return;
    }
    const to = next[event.key];
    if (to !== undefined) {
      event.preventDefault();
      all[to]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Tab') {
      // Focus goes to the button first, so Tab continues from it.
      close();
    }
  };

  return (
    <div ref={root} className="relative shrink-0" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        title={title}
        aria-describedby={description === undefined ? undefined : descriptionId}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          buttonVariants({ variant: 'ghost', size: 'icon' }),
          open && 'bg-leaf text-leaf-fg',
          triggerClassName,
        )}
      >
        {trigger}
      </button>
      {description !== undefined && (
        <span id={descriptionId} className="sr-only">
          {description}
        </span>
      )}
      {open && (
        <div className="absolute top-full right-0 z-20 mt-pad-xs min-w-menu rounded-tt-lg bg-surface p-pad-xs text-fg shadow-float">
          {header !== undefined && header !== null && (
            <div id={headerId} className="mb-pad-xs border-b border-line px-pad-x py-pad">
              {header}
            </div>
          )}
          {/* A choice closes the menu; the item's own handler runs first. */}
          <div
            ref={menu}
            id={menuId}
            role="menu"
            aria-label={label}
            aria-describedby={header ? headerId : undefined}
            onClick={(event) => {
              if ((event.target as Element).closest(ITEM)) close();
            }}
          >
            {children}
          </div>
        </div>
      )}
    </div>
  );
}

export interface MenuItemProps {
  onSelect: () => void;
  /** Makes it one of a radio group. */
  checked?: boolean;
  icon?: IconName;
  /** For an action that cannot be undone. */
  danger?: boolean;
  children: ReactNode;
}

export function MenuItem({ onSelect, checked, icon, danger = false, children }: MenuItemProps) {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      tabIndex={-1}
      onClick={onSelect}
      className={cn(
        'flex w-full cursor-pointer items-center gap-pad-x rounded-tt-sm px-pad-x py-pad text-left',
        'font-control text-body focus-ring',
        danger
          ? 'text-danger hover:bg-sunken focus:bg-sunken'
          : 'hover:bg-leaf hover:text-leaf-fg focus:bg-leaf focus:text-leaf-fg',
      )}
    >
      {icon !== undefined && <Icon name={icon} />}
      {children}
      {checked === true && <Icon name="check" size="sm" className="ml-auto" />}
    </button>
  );
}

export interface MenuSegmentsProps<T extends string> {
  /** Visible name of the choice. */
  label: string;
  value: T;
  options: readonly { value: T; name: string; /** Language of the name. */ lang?: string }[];
  onSelect: (value: T) => void;
  /** Why the last choice did not work. */
  error?: string | undefined;
}

/** One choice of two or three short words, side by side, below the actions of a menu. */
export function MenuSegments<T extends string>({
  label,
  value,
  options,
  onSelect,
  error,
}: MenuSegmentsProps<T>) {
  const labelId = useId();
  const errorId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      aria-describedby={error === undefined ? undefined : errorId}
      className="mt-pad-xs border-t border-line px-pad-x pt-pad pb-pad-xs"
    >
      <p id={labelId} className="pb-pad-xs text-small text-fg-muted">
        {label}
      </p>
      <div data-segments="" className="flex rounded-tt-lg bg-sunken p-pad-xs">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="menuitemradio"
            aria-checked={option.value === value}
            lang={option.lang}
            tabIndex={-1}
            onClick={() => onSelect(option.value)}
            className={cn(
              'flex-1 cursor-pointer rounded-tt px-pad-x py-pad-xs font-control text-body text-fg-muted',
              'transition-colors focus-ring hover:text-fg',
              'aria-checked:bg-surface aria-checked:text-fg aria-checked:shadow-outline',
            )}
          >
            {option.name}
          </button>
        ))}
      </div>
      {error !== undefined && (
        <p id={errorId} className="pt-pad-xs text-small text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
