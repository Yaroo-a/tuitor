// Board view: tutor layer (SVG + KaTeX/MathJax in the DOM) under the student ink layer.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { primitiveKind, type CurvePrimitive, type FramePrimitive, type TextPrimitive } from '../../../packages/contracts/src/board';
import { InkLayer, type Tool } from './InkLayer';
import { animator, boardSize, doc, rects, screenMath } from './runtime';
import { axesPath, CURVES, curvePath, plotArea } from './tutor/curves';
import { katexHtml, mathjaxSvg } from './tutor/math';

function CurveView({ id, curve }: { id: string; curve: CurvePrimitive }) {
  const ref = useRef<SVGPathElement>(null);
  const rect = rects.get(id)!;
  const plot = plotArea(rect);
  const def = CURVES[curve.curve];
  useEffect(() => {
    if (ref.current) animator.register(id, ref.current, plot, curve);
    // Registered once per element; the animator owns the path's `d` from then on.
  }, [id]);
  if (!def) return null;
  return (
    <g>
      <path d={axesPath(plot)} className="axis" />
      <text x={plot.x - 18} y={plot.y + 10} className="axis-label">
        {def.axes.y}
      </text>
      <text x={plot.x + plot.w - 8} y={plot.y + plot.h + 18} className="axis-label">
        {def.axes.x}
      </text>
      {curve.shift && <path d={curvePath(def, curve.shift.from, plot)} className="ghost" />}
      <path ref={ref} className="curve" />
    </g>
  );
}

function Formula({ tex }: { tex: string }) {
  const html = screenMath === 'mathjax' ? mathjaxSvg(tex).svg : katexHtml(tex);
  // Trusted: KaTeX/MathJax escape their input; the TeX comes from contract-validated text.
  return <div className="formula" dangerouslySetInnerHTML={{ __html: html }} />;
}

export function App() {
  const [tool, setTool] = useState<Tool>('pen');
  useSyncExternalStore(
    (fn) => doc.subscribe(fn),
    () => doc.version,
  );
  useEffect(() => {
    animator.play();
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (e.shiftKey) doc.redo();
        else doc.undo();
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const els = doc.tutorElements();
  return (
    <>
      <div className="toolbar">
        <button aria-pressed={tool === 'pen'} onClick={() => setTool('pen')}>
          Перо
        </button>
        <button aria-pressed={tool === 'eraser'} onClick={() => setTool('eraser')}>
          Гумка
        </button>
        <button onClick={() => doc.undo()}>Undo</button>
        <button onClick={() => doc.redo()}>Redo</button>
        <button onClick={() => animator.play()}>Зсув кривої</button>
        <span className="hint">формули: {screenMath}</span>
      </div>
      <div className="board" style={{ width: boardSize.w, height: boardSize.h }}>
        <svg className="tutor" width={boardSize.w} height={boardSize.h}>
          {els.map((el) => {
            const r = rects.get(el.id);
            if (!r) return null;
            const kind = primitiveKind(el.primitive);
            if (kind === 'frame' || kind === 'answer') {
              return (
                <g key={el.id}>
                  <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={10} className={kind === 'answer' ? 'answer-frame' : 'frame'} />
                  <text x={r.x + 16} y={r.y + 26} className="frame-title">
                    {kind === 'frame' ? (el.primitive as FramePrimitive).frame : 'Твоя відповідь'}
                  </text>
                </g>
              );
            }
            if (kind === 'curve') return <CurveView key={el.id} id={el.id} curve={el.primitive as CurvePrimitive} />;
            return null;
          })}
        </svg>
        {els.map((el) => {
          const r = rects.get(el.id);
          if (!r || primitiveKind(el.primitive) !== 'text') return null;
          const t = el.primitive as TextPrimitive;
          return (
            <div key={el.id} className="item" style={{ left: r.x, top: r.y, width: r.w, height: r.h }}>
              {t.latex ? <Formula tex={t.text} /> : <p>{t.text}</p>}
            </div>
          );
        })}
        <InkLayer width={boardSize.w} height={boardSize.h} tool={tool} />
      </div>
    </>
  );
}
