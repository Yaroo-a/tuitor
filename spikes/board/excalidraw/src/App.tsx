import { Excalidraw } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { useEffect, useRef, useState } from 'react';
import { BoardController } from './board';
import { installRuntime } from './runtime';

type Theme = 'light' | 'dark';

const systemTheme = (): Theme =>
  matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

export function App() {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [theme, setTheme] = useState<Theme>(systemTheme);
  const board = useRef<BoardController | null>(null);

  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => setTheme(systemTheme());
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  useEffect(() => {
    if (!api || board.current) return;
    const b = new BoardController(api);
    board.current = b;
    installRuntime(b, { setTheme });
  }, [api]);

  return (
    <div className="board">
      <Excalidraw
        excalidrawAPI={setApi}
        theme={theme}
        langCode="uk-UA"
        aiEnabled={false}
        handleKeyboardGlobally
        validateEmbeddable={false}
        onChange={() => board.current?.guard()}
        UIOptions={{ canvasActions: { loadScene: false, export: false, saveToActiveFile: false } }}
        renderTopRightUI={() => (
          <div className="tutor-actions">
            <button type="button" onClick={() => window.boardSpike?.demoShift()}>
              Зсув кривої
            </button>
          </div>
        )}
      />
    </div>
  );
}
