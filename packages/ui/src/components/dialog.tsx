import { useEffect, useId, useRef, type ReactNode } from 'react';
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

/**
 * Modal window on the native <dialog>: the browser keeps the focus inside, makes the rest inert
 * and gives the focus back. A click on the backdrop does not close it: a half-filled form
 * must not be lost by a slip.
 */
export function Dialog({ open, onClose, title, children, footer }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    element.showModal();
    return () => element.close();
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
        <Button variant="ghost" size="icon" aria-label="Закрити" onClick={onClose}>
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
