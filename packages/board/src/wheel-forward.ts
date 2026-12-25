// Forward wheel and pinch-zoom events from interactive answer-frame bars to Excalidraw's
// sibling canvas (BOARD-16). Verdict overlay elements stay `pointer-events: none` throughout,
// so only `.tutor-answer-widget` and `.tutor-answer-footer` intercept wheel events.

export const WHEEL_FORWARD_SELECTOR = '.tutor-answer-widget, .tutor-answer-footer';
export const WHEEL_TARGET_CANVAS_SELECTOR = 'canvas.interactive';

/** Minimal container interface needed for wheel forwarding (easy to fake in Node tests). */
export interface WheelForwardHost {
  addEventListener: (
    type: 'wheel',
    listener: (e: WheelEvent) => void,
    options?: AddEventListenerOptions,
  ) => void;
  removeEventListener: (
    type: 'wheel',
    listener: (e: WheelEvent) => void,
    options?: EventListenerOptions,
  ) => void;
  querySelector: (selector: string) => { dispatchEvent: (event: Event) => boolean } | null;
}

export type WheelEventFactory = (type: 'wheel', init: WheelEventInit) => WheelEvent;

interface ClosestCapable {
  closest: (selector: string) => Element | null;
}

const defaultCreateWheelEvent: WheelEventFactory = (type, init) => new WheelEvent(type, init);

function hasClosest(target: EventTarget | null): target is EventTarget & ClosestCapable {
  return (
    target !== null &&
    'closest' in target &&
    typeof (target as { closest: unknown }).closest === 'function'
  );
}

/**
 * Create a non-passive `wheel` listener that re-dispatches events originating inside
 * `.tutor-answer-widget` or `.tutor-answer-footer` onto `canvas.interactive` inside `container`.
 * Leaves events untouched (and does not call `preventDefault`) when outside the bars or when the
 * canvas is missing.
 */
export function createWheelForwardListener(
  container: Pick<WheelForwardHost, 'querySelector'>,
  createEvent: WheelEventFactory = defaultCreateWheelEvent,
): (e: WheelEvent) => void {
  let forwarding = false;
  return (e: WheelEvent) => {
    if (forwarding || !hasClosest(e.target)) return;
    if (e.target.closest(WHEEL_FORWARD_SELECTOR) === null) return;
    const canvas = container.querySelector(WHEEL_TARGET_CANVAS_SELECTOR);
    if (!canvas) return;
    e.preventDefault();
    forwarding = true;
    try {
      canvas.dispatchEvent(
        createEvent('wheel', {
          deltaX: e.deltaX,
          deltaY: e.deltaY,
          deltaZ: e.deltaZ,
          deltaMode: e.deltaMode,
          clientX: e.clientX,
          clientY: e.clientY,
          screenX: e.screenX,
          screenY: e.screenY,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    } finally {
      forwarding = false;
    }
  };
}

/** Attach the non-passive `wheel` forwarder to `container` and return its cleanup callback. */
export function installWheelForwarder(
  container: WheelForwardHost,
  createEvent: WheelEventFactory = defaultCreateWheelEvent,
): () => void {
  const listener = createWheelForwardListener(container, createEvent);
  container.addEventListener('wheel', listener, { passive: false });
  return () => {
    container.removeEventListener('wheel', listener);
  };
}
