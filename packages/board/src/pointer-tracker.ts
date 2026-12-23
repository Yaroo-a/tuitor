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
  /** `pointermove`, `lostpointercapture`: with no button held, a lost `pointerup` is made up for. */
  idle(e: TrackedPointer): void;
  /** Window blur: forget everything and report the release at once. */
  reset(): void;
  dispose(): void;
}

export function createPointerTracker(onChange: (down: boolean) => void): PointerTracker {
  const active = new Map<number, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const dropType = (type: string) => {
    for (const [id, t] of active) if (t === type) active.delete(id);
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
      active.set(e.pointerId, e.pointerType);
      onChange(true);
    },
    end(e) {
      remove(e.pointerId);
    },
    idle(e) {
      if (e.buttons !== 0 || active.size === 0) return;
      if (!e.isPrimary) return remove(e.pointerId);
      dropType(e.pointerType);
      if (active.size === 0) release();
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
