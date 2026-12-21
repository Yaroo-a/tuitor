import { useEffect, useRef, useState } from 'react';
import { Tldraw, type Editor } from 'tldraw';
import { inspectLastDraw, type DrawInfo } from './drawInspect';
import { PointerLogger } from './logger';
import { summarize, type KindSummary, type PointerSample } from './metrics';

interface Snapshot {
  summary: KindSummary[];
  lastDraw: DrawInfo | null;
  last: PointerSample | null;
  rawUpdateSupported: boolean;
  /** Active tldraw tool state, e.g. "draw.idle" / "draw.drawing". */
  toolPath: string | null;
}

interface PenHost {
  environment(): Promise<unknown>;
  saveLog(payload: unknown): Promise<string>;
}

declare global {
  interface Window {
    penHost?: PenHost;
    penSpike?: {
      ready(): boolean;
      reset(): void;
      snapshot(): Snapshot;
      samples(): PointerSample[];
      licenseState(): string | null;
    };
  }
}

const logger = new PointerLogger();

function snapshot(editor: Editor | null): Snapshot {
  return {
    summary: summarize(logger.samples),
    lastDraw: editor ? inspectLastDraw(editor) : null,
    last: logger.samples.findLast((s) => s.source === 'event') ?? null,
    rawUpdateSupported: logger.rawUpdateSupported,
    toolPath: editor ? editor.getPath() : null,
  };
}

const fmt = (v: number | null | undefined, d = 2) => (v == null ? '–' : v.toFixed(d));
const fmtRange = (r: { min: number; max: number; distinct: number } | null) =>
  r ? `${fmt(r.min)}…${fmt(r.max)} (${r.distinct})` : '–';

export function App() {
  const editorRef = useRef<Editor | null>(null);
  const [snap, setSnap] = useState<Snapshot>(() => snapshot(null));
  const [savedTo, setSavedTo] = useState<string | null>(null);

  useEffect(() => {
    logger.start();
    const timer = setInterval(() => setSnap(snapshot(editorRef.current)), 250);
    return () => {
      clearInterval(timer);
      logger.stop();
    };
  }, []);

  const onMount = (editor: Editor) => {
    editorRef.current = editor;
    editor.setCurrentTool('draw');
    window.penSpike = {
      ready: () => editorRef.current !== null,
      reset: () => {
        logger.reset();
        const e = editorRef.current;
        if (e) {
          e.deleteShapes([...e.getCurrentPageShapeIds()]);
          e.setCurrentTool('draw');
        }
      },
      snapshot: () => snapshot(editorRef.current),
      samples: () => logger.samples,
      // `licenseManager` is @internal in tldraw's types; read-only probe for the spike.
      licenseState: () =>
        (
          editorRef.current as unknown as {
            licenseManager?: { state: { get(): string } };
          } | null
        )?.licenseManager?.state.get() ?? null,
    };
  };

  const exportLog = async () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      userAgent: navigator.userAgent,
      devicePixelRatio: window.devicePixelRatio,
      ...snapshot(editorRef.current),
      samples: logger.samples,
    };
    if (window.penHost) {
      setSavedTo(await window.penHost.saveLog(payload));
    } else {
      // Plain browser (vite preview): download instead.
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(payload)], { type: 'application/json' }),
      );
      const a = Object.assign(document.createElement('a'), { href: url, download: 'pen-log.json' });
      a.click();
      URL.revokeObjectURL(url);
      setSavedTo('download');
    }
  };

  const clear = () => {
    window.penSpike?.reset();
    setSavedTo(null);
  };

  return (
    <div style={{ position: 'fixed', inset: 0 }}>
      <Tldraw onMount={onMount} />
      <Overlay snap={snap} savedTo={savedTo} onExport={() => void exportLog()} onClear={clear} />
    </div>
  );
}

function Overlay(props: {
  snap: Snapshot;
  savedTo: string | null;
  onExport: () => void;
  onClear: () => void;
}) {
  const { snap } = props;
  const last = snap.last;
  return (
    <div className="pen-overlay" data-testid="pen-overlay">
      <style>{overlayCss}</style>
      <div className="row head">
        <b>SPIKE-01 pointer log</b>
        <span>
          <button onClick={props.onExport}>Export JSON</button>
          <button onClick={props.onClear}>Clear</button>
        </span>
      </div>
      <div className="row">
        last: <b>{last?.pointerType ?? '–'}</b> p={fmt(last?.pressure, 3)} tilt=
        {last ? `${last.tiltX}/${last.tiltY}` : '–'} twist={last?.twist ?? '–'} btn=
        {last?.buttons ?? '–'}
      </div>
      <div className="row dim">pointerrawupdate: {snap.rawUpdateSupported ? 'yes' : 'no'}</div>
      {snap.summary.map((s) => (
        <div className="kind" key={s.pointerType}>
          <div>
            <b>{s.pointerType}</b> events {s.events}, coalesced {s.coalescedSamples}, raw{' '}
            {s.rawUpdates}
          </div>
          <div>
            move {fmt(s.moveHz, 0)} Hz · coalesced {fmt(s.coalescedHz, 0)} Hz · raw{' '}
            {fmt(s.rawHz, 0)} Hz · ×{fmt(s.coalescedPerEvent)}/event
          </div>
          <div>
            pressure (pressed) {fmtRange(s.pressedPressure)}{' '}
            {s.pressureVaries ? '✓ varies' : '· constant'}
          </div>
          <div>
            tiltX {fmtRange(s.tiltX)} · tiltY {fmtRange(s.tiltY)} {s.tiltReported ? '✓' : '· none'}
          </div>
        </div>
      ))}
      <div className="kind">
        <b>last draw shape</b>{' '}
        {snap.lastDraw
          ? `isPen=${String(snap.lastDraw.isPen)} points=${snap.lastDraw.points} z=${fmtRange(snap.lastDraw.z)}`
          : '–'}
      </div>
      {props.savedTo && <div className="row dim">saved: {props.savedTo}</div>}
    </div>
  );
}

const overlayCss = `
.pen-overlay {
  position: absolute; top: 56px; right: 8px; z-index: 1000; width: 380px;
  font: 12px/1.4 ui-monospace, monospace; padding: 8px; border-radius: 8px;
  background: color-mix(in srgb, Canvas 88%, transparent); color: CanvasText;
  border: 1px solid color-mix(in srgb, CanvasText 20%, transparent);
  pointer-events: none;
}
.pen-overlay button { pointer-events: auto; margin-left: 4px; font: inherit; }
.pen-overlay .row { margin-bottom: 4px; }
.pen-overlay .head { display: flex; justify-content: space-between; align-items: center; }
.pen-overlay .kind { margin-top: 6px; padding-top: 6px; border-top: 1px dashed color-mix(in srgb, CanvasText 25%, transparent); }
.pen-overlay .dim { opacity: 0.7; }
`;
