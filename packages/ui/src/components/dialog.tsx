import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useLanguage } from '../i18n/use-language';
import { Icon } from '../icons/icon';
import { Button } from './button';

export interface DialogProps {
  open: boolean;
  /** Asked for by Escape and by the close button; the owner decides. */
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** Buttons of the last row, the main one last. */
  footer?: ReactNode;
}

interface FocusRestoreOptions {
  opener: HTMLElement | null;
  dialog: HTMLElement;
  activeElement: Element | null;
}

function isFocusableOpener(element: HTMLElement): boolean {
  if (!element.isConnected) return false;
  if (element.closest('[inert], [hidden]') !== null) return false;
  if (element.matches(':disabled')) return false;
  return true;
}

/**
 * Returns focus to the opener when a dialog closes, unless the opener is gone/unfocusable or
 * focus was deliberately moved somewhere outside the dialog.
 */
function restoreDialogFocus({ opener, dialog, activeElement }: FocusRestoreOptions): void {
  const ownerDocument = dialog.ownerDocument;
  if (
    opener === null ||
    opener === ownerDocument.body ||
    opener === ownerDocument.documentElement ||
    !isFocusableOpener(opener)
  ) {
    return;
  }
  const focusLost =
    activeElement === null ||
    activeElement === ownerDocument.body ||
    activeElement === ownerDocument.documentElement ||
    dialog.contains(activeElement);
  if (focusLost) opener.focus();
}

/**
 * Modal window on the native <dialog>: the browser keeps the focus inside and makes the rest
 * inert; focus is explicitly returned to the opener on close or unmount. A click on the backdrop
 * does not close it: a half-filled form must not be lost by a slip.
 */
export function Dialog({ open, onClose, title, children, footer }: DialogProps) {
  const { t } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) {
      openerRef.current = null;
      return;
    }
    const active = document.activeElement;
    if (
      openerRef.current === null &&
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement &&
      !element.contains(active)
    ) {
      openerRef.current = active;
    }
    const onNativeClose = () => {
      restoreDialogFocus({
        opener: openerRef.current,
        dialog: element,
        activeElement: document.activeElement,
      });
    };
    element.addEventListener('close', onNativeClose);
    if (!element.open) element.showModal();
    return () => {
      element.removeEventListener('close', onNativeClose);
      if (element.open) element.close();
      restoreDialogFocus({
        opener: openerRef.current,
        dialog: element,
        activeElement: document.activeElement,
      });
    };
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // The board listens for keys on `document`: what is typed here is not for it.
      onKeyDown={(event) => event.stopPropagation()}
      className="m-auto w-dialog max-w-full rounded-dialog bg-bg text-fg shadow-float backdrop:bg-scrim"
    >
      <div className="flex items-center gap-gap py-pad-x-lg pr-pad-x-lg pl-section">
        <h2 id={titleId} className="min-w-0 flex-1 font-title text-heading">
          {title}
        </h2>
        <Button variant="ghost" size="icon" aria-label={t.common.close} onClick={onClose}>
          <Icon name="x" />
        </Button>
      </div>
      <div className="flex flex-col gap-pad-x-lg px-section pb-section">{children}</div>
      {footer !== undefined && (
        <div className="flex justify-end gap-gap px-section pb-section">{footer}</div>
      )}
    </dialog>
  );
}
