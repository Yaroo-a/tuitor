import { Board, type AnswerCheckPayload, type BoardHandle } from '@tutor/board';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useBoardBridge } from '../board-bridge/use-board-bridge';
import { ChatPanel } from '../chat/chat-panel';
import { ChatStore } from '../chat/chat-store';
import { ThemeToggle } from '../components/theme-toggle';
import { LessonToolbar } from '../lesson/LessonToolbar';
import { useCheckHotkey } from '../lesson/hotkey';
import { LessonStore } from '../lesson/lesson-store';
import { TemporaryLessonLayout } from '../temporary/TemporaryLessonLayout';
import { getTutorApi, type TutorApi } from '../theme/bridge';
import { ThemeProvider, useTheme } from '../theme/use-theme';

function Lesson({ api }: { api: TutorApi | undefined }) {
  const { resolved } = useTheme();
  const onBridgeReady = useBoardBridge(api);
  const [chatStore] = useState(() => new ChatStore(api));
  const [lessonStore] = useState(
    () =>
      new LessonStore(api, {
        onSession: (sessionId) => chatStore.setSessionId(sessionId),
        onStopping: () => chatStore.holdSending(),
        onStopFailed: () => chatStore.resumeSending(),
        onSessionEnded: () => chatStore.retireSession(),
        onNotice: (text) => chatStore.addNotice(text),
      }),
  );
  const lessonState = useSyncExternalStore(lessonStore.subscribe, lessonStore.getState);

  useEffect(() => lessonStore.connect(), [lessonStore]);
  const getBoardHandle = useCallback(() => lessonStore.getBoard(), [lessonStore]);
  useCheckHotkey(lessonState.checkHotkey, getBoardHandle);

  const onBoardReady = useCallback(
    (handle: BoardHandle) => {
      lessonStore.setBoard(handle);
      onBridgeReady(handle);
    },
    [lessonStore, onBridgeReady],
  );

  const onCheck = useCallback(
    (payload: AnswerCheckPayload) => lessonStore.check(payload),
    [lessonStore],
  );

  return (
    <TemporaryLessonLayout
      toolbar={
        <>
          <LessonToolbar store={lessonStore} />
          <ThemeToggle />
        </>
      }
      chat={<ChatPanel api={api} store={chatStore} />}
      board={
        <Board
          onReady={onBoardReady}
          onCheck={onCheck}
          pending={lessonState.checkPending}
          theme={resolved}
          className="h-full w-full"
        />
      }
    />
  );
}

export function App() {
  const api = getTutorApi();
  return (
    <ThemeProvider>
      <Lesson api={api} />
    </ThemeProvider>
  );
}
