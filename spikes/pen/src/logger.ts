// Records raw PointerEvents on the window in the capture phase, i.e. before tldraw
// handles them, so the log shows exactly what Chromium delivers.
import type { PointerSample } from './metrics';

const MAX_SAMPLES = 200_000;

export class PointerLogger {
  readonly samples: PointerSample[] = [];
  rawUpdateSupported = 'onpointerrawupdate' in window;
  private listeners: [string, (e: PointerEvent) => void][] = [];

  start(target: Window = window): void {
    const onEvent = (e: PointerEvent) => {
      const coalesced = e.type === 'pointermove' ? e.getCoalescedEvents() : [];
      this.push(e, 'event', coalesced.length);
      for (const c of coalesced) this.push(c, 'coalesced');
    };
    const onRaw = (e: PointerEvent) => this.push(e, 'raw');
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      this.listeners.push([type, onEvent]);
    }
    // pointerrawupdate: un-aligned events at device rate (Chromium, secure contexts).
    if (this.rawUpdateSupported) this.listeners.push(['pointerrawupdate', onRaw]);
    for (const [type, fn] of this.listeners) {
      target.addEventListener(type, fn as EventListener, { capture: true, passive: true });
    }
  }

  stop(target: Window = window): void {
    for (const [type, fn] of this.listeners) {
      target.removeEventListener(type, fn as EventListener, { capture: true });
    }
    this.listeners = [];
  }

  reset(): void {
    this.samples.length = 0;
  }

  private push(e: PointerEvent, source: PointerSample['source'], coalesced?: number): void {
    if (this.samples.length >= MAX_SAMPLES) return;
    const extra = e as PointerEvent & { altitudeAngle?: number; azimuthAngle?: number };
    this.samples.push({
      t: e.timeStamp,
      type: e.type,
      source,
      pointerType: e.pointerType,
      pointerId: e.pointerId,
      pressure: e.pressure,
      tangentialPressure: e.tangentialPressure,
      tiltX: e.tiltX,
      tiltY: e.tiltY,
      twist: e.twist,
      altitude: extra.altitudeAngle,
      azimuth: extra.azimuthAngle,
      width: e.width,
      height: e.height,
      x: Math.round(e.clientX * 100) / 100,
      y: Math.round(e.clientY * 100) / 100,
      button: e.button,
      buttons: e.buttons,
      ...(coalesced === undefined ? {} : { coalesced }),
    });
  }
}
