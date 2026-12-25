import { describe, expect, it, vi } from 'vitest';
import {
  WHEEL_FORWARD_SELECTOR,
  WHEEL_TARGET_CANVAS_SELECTOR,
  installWheelForwarder,
  type WheelEventFactory,
  type WheelForwardHost,
} from './wheel-forward';

function createFakeDom(withCanvas = true) {
  const state: {
    listener: ((e: WheelEvent) => void) | null;
    options: AddEventListenerOptions | undefined;
  } = { listener: null, options: undefined };
  const dispatched: { type: string; init: WheelEventInit }[] = [];
  const createEvent: WheelEventFactory = (type, init) => {
    dispatched.push({ type, init });
    return { type, ...init } as unknown as WheelEvent;
  };

  const canvas = withCanvas
    ? {
        dispatchEvent: vi.fn((_ev: Event) => true),
      }
    : null;

  const container: WheelForwardHost = {
    addEventListener: vi.fn<WheelForwardHost['addEventListener']>((_type, fn, opts) => {
      state.listener = fn;
      state.options = opts;
    }),
    removeEventListener: vi.fn<WheelForwardHost['removeEventListener']>((_type, fn) => {
      if (state.listener === fn) state.listener = null;
    }),
    querySelector: vi.fn((selector: string) =>
      selector === WHEEL_TARGET_CANVAS_SELECTOR ? canvas : null,
    ),
  };

  const emit = (target: EventTarget | null, over: Partial<WheelEventInit> = {}) => {
    const preventDefault = vi.fn();
    const ev = {
      target,
      deltaX: 12,
      deltaY: -48,
      deltaZ: 0,
      deltaMode: 0,
      clientX: 300,
      clientY: 220,
      screenX: 320,
      screenY: 260,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault,
      ...over,
    } as unknown as WheelEvent;
    state.listener?.(ev);
    return { preventDefault, ev };
  };

  const targetMatching = (matchedSelector: string | null): EventTarget =>
    ({
      closest: (sel: string) => (sel === WHEEL_FORWARD_SELECTOR && matchedSelector ? {} : null),
    }) as unknown as EventTarget;

  return {
    container,
    canvas,
    dispatched,
    createEvent,
    emit,
    targetMatching,
    hasListener: () => state.listener !== null,
    options: () => state.options,
  };
}

describe('installWheelForwarder (BOARD-16)', () => {
  it('registers a non-passive wheel listener and forwards events from widget/footer bars with all fields', () => {
    const dom = createFakeDom(true);
    const cleanup = installWheelForwarder(dom.container, dom.createEvent);
    expect(dom.options()).toEqual({ passive: false });

    const fromWidget = dom.emit(dom.targetMatching('.tutor-answer-widget'), {
      deltaX: 5,
      deltaY: -120,
      deltaMode: 1,
      ctrlKey: true,
      metaKey: true,
      shiftKey: true,
      altKey: false,
      clientX: 410,
      clientY: 180,
    });
    expect(fromWidget.preventDefault).toHaveBeenCalledTimes(1);
    expect(dom.canvas?.dispatchEvent).toHaveBeenCalledTimes(1);
    expect(dom.dispatched[0]).toEqual({
      type: 'wheel',
      init: {
        deltaX: 5,
        deltaY: -120,
        deltaZ: 0,
        deltaMode: 1,
        clientX: 410,
        clientY: 180,
        screenX: 320,
        screenY: 260,
        ctrlKey: true,
        metaKey: true,
        shiftKey: true,
        altKey: false,
        bubbles: true,
        cancelable: true,
      },
    });

    const fromFooter = dom.emit(dom.targetMatching('.tutor-answer-footer'), {
      deltaY: 60,
      ctrlKey: false,
    });
    expect(fromFooter.preventDefault).toHaveBeenCalledTimes(1);
    expect(dom.canvas?.dispatchEvent).toHaveBeenCalledTimes(2);

    cleanup();
    expect(dom.hasListener()).toBe(false);
    const afterCleanup = dom.emit(dom.targetMatching('.tutor-answer-widget'));
    expect(afterCleanup.preventDefault).not.toHaveBeenCalled();
    expect(dom.canvas?.dispatchEvent).toHaveBeenCalledTimes(2);
  });

  it('ignores events outside the interactive bars and leaves preventDefault untouched when canvas is missing', () => {
    const dom = createFakeDom(true);
    installWheelForwarder(dom.container, dom.createEvent);

    const free = dom.emit(dom.targetMatching(null));
    expect(free.preventDefault).not.toHaveBeenCalled();
    expect(dom.canvas?.dispatchEvent).not.toHaveBeenCalled();

    const noCanvas = createFakeDom(false);
    installWheelForwarder(noCanvas.container, noCanvas.createEvent);
    const overBarWithoutCanvas = noCanvas.emit(noCanvas.targetMatching('.tutor-answer-widget'));
    expect(overBarWithoutCanvas.preventDefault).not.toHaveBeenCalled();
    expect(noCanvas.dispatched).toHaveLength(0);
  });

  it('does not loop infinitely when dispatched events bubble back to the container', () => {
    const dom = createFakeDom(true);
    installWheelForwarder(dom.container, dom.createEvent);
    const widgetTarget = dom.targetMatching('.tutor-answer-widget');
    dom.canvas?.dispatchEvent.mockImplementation(() => {
      dom.emit(widgetTarget);
      return true;
    });

    const res = dom.emit(widgetTarget);
    expect(res.preventDefault).toHaveBeenCalledTimes(1);
    expect(dom.canvas?.dispatchEvent).toHaveBeenCalledTimes(1);
  });
});
