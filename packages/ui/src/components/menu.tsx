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
 * a choice and a click outside close it, and the focus returns to the button.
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
    (all.find((item) => item.getAttribute('aria-checked') === 'true') ?? all[0])?.focus();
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
            onClick={close}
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
