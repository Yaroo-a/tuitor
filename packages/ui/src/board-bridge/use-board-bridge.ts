import type { BoardHandle } from '@tutor/board';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { getTutorApi, type TutorApi } from '../theme/bridge';
import { BoardCommandBridge } from './board-bridge';

/**
 * Connects `window.tutor`'s `board:command` channel to `<Board onReady={...} />`.
 *
 * Subscribes on effect mount (before `onReady` fires), queues early commands in arrival order,
 * and handles React StrictMode's double effect run (`Board` fires `onReady` once per Excalidraw
 * instance, so the stored handle is re-attached on the second effect run).
 * Without `window.tutor`, the hook is a no-op and the app renders normally.
 */
export function useBoardBridge(api?: TutorApi): (handle: BoardHandle) => void {
  const tutorApi = api ?? getTutorApi();
  const bridge = useMemo(() => new BoardCommandBridge(tutorApi), [tutorApi]);
  const boardRef = useRef<BoardHandle['api'] | null>(null);

  useEffect(() => {
    const disconnect = bridge.connect();
    // StrictMode re-runs effects while Board keeps its handle and does not call onReady again.
    if (boardRef.current) {
      bridge.setBoard(boardRef.current);
    }
    return () => {
      disconnect();
      bridge.dispose();
    };
  }, [bridge]);

  return useCallback(
    (handle: BoardHandle) => {
      boardRef.current = handle.api;
      bridge.setBoard(handle.api);
    },
    [bridge],
  );
}
