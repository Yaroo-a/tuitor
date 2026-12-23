// Which pointers are down, so the view never scrolls under a stroke (BOARD-14). Pure: the DOM
// listeners live in <Board/>.
export interface TrackedPointer {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;
  readonly buttons: number;
}

export interface PointerTracker {
  down(e: TrackedPointer): void;
  /** `pointerup`, `pointercancel`. */
  end(e: TrackedPointer): void;
  /**
   * `pointermove`: a move with no button held ends the contacts whose `pointerup` got lost: its
   * own pointer, an earlier contact of its type, or one silent for `STALE_CONTACT_MS` (the mouse
   * after a lost pen). A pen still erasing or panning keeps reporting and is kept.
   */
  move(e: TrackedPointer): void;
  /** `lostpointercapture`: only its own pointer. */
  lost(e: TrackedPointer): void;
  /** Window blur: forget everything and report the release at once. */
  reset(): void;
  dispose(): void;
}

/** A held contact reports moves far more often than this. */
export const STALE_CONTACT_MS = 1000;

export function createPointerTracker(onChange: (down: boolean) => void): PointerTracker {
  const active = new Map<number, { readonly type: string; seen: number }>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const dropType = (type: string) => {
    for (const [id, contact] of active) if (contact.type === type) active.delete(id);
  };
  // The release is reported on the next task: these listeners run in the capture phase, and
  // Excalidraw must finish its own `pointerup` (eraser, drag) with the old scroll first.
  const release = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (active.size === 0) onChange(false);
    }, 0);
  };
  const remove = (id: number) => {
    if (active.delete(id) && active.size === 0) release();
  };

  return {
    down(e) {
      // A new primary contact means every earlier contact of that type is over.
      if (e.isPrimary) dropType(e.pointerType);
      active.set(e.pointerId, { type: e.pointerType, seen: Date.now() });
      onChange(true);
    },
    end(e) {
      remove(e.pointerId);
    },
    move(e) {
      const now = Date.now();
      if (e.buttons !== 0) {
        const contact = active.get(e.pointerId);
        if (contact) contact.seen = now;
        return;
      }
      if (active.size === 0) return;
      active.delete(e.pointerId);
      if (e.isPrimary) dropType(e.pointerType);
      for (const [id, contact] of active) {
        if (now - contact.seen >= STALE_CONTACT_MS) active.delete(id);
      }
      if (active.size === 0) release();
    },
    lost(e) {
      if (e.buttons === 0) remove(e.pointerId);
    },
    reset() {
      clearTimeout(timer);
      active.clear();
      onChange(false);
    },
    dispose() {
      clearTimeout(timer);
      active.clear();
    },
  };
}
