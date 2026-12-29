import { Board, type AnswerCheckPayload, type BoardHandle } from '@tutor/board';
import type { Language } from '@tutor/contracts';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useBoardBridge } from '../board-bridge/use-board-bridge';
import { LanguageProvider, useLanguage, useSettledLanguage } from '../i18n/use-language';
import { ChatPanel } from '../chat/chat-panel';
import { ChatStore } from '../chat/chat-store';
import { CoursesStore } from '../courses/courses-store';
import { LessonToolbar } from '../lesson/LessonToolbar';
import { LessonStore } from '../lesson/lesson-store';
import { AppShell } from '../shell/app-shell';
import { ConnectionStore } from '../shell/connection-store';
import { getTutorApi, type TutorApi } from '../theme/bridge';
import { ThemeProvider, useTheme } from '../theme/use-theme';

/** Languages of the board editor (Excalidraw). */
const BOARD_LANGUAGES: Record<Language, string> = { uk: 'uk-UA', en: 'en' };

/** Known to main only: the page cannot tell the text scale of the system from the screen scale. */
function useSystemTextScale(api: TutorApi | undefined): number {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    let mounted = true;
    const ask = async () => {
      const answer = await api?.invoke('window:text-scale', {});
      if (mounted && answer) setScale(answer.systemTextScale);
    };
    // Without an answer the scale stays 1.
    ask().catch(() => {});
    return () => {
      mounted = false;
    };
  }, [api]);
  return scale;
}

function Lesson({ api }: { api: TutorApi | undefined }) {
  const { resolved } = useTheme();
  const { t } = useLanguage();
  const boardLanguage = useSettledLanguage();
  const onBridgeReady = useBoardBridge(api);
  const systemTextScale = useSystemTextScale(api);
  const [chatStore] = useState(() => new ChatStore(api));
  const [connectionStore] = useState(() => new ConnectionStore(api));
  const [lessonStore] = useState(
    () =>
      new LessonStore(api, {
        onSession: (sessionId) => {
          connectionStore.sessionOpened();
          chatStore.setSessionId(sessionId);
        },
        onStartFailed: (code) => {
          if (code === 'session_failed') connectionStore.startFailed();
        },
        onStopping: () => chatStore.holdSending(),
        onStopFailed: () => chatStore.resumeSending(),
        onSessionEnded: () => {
          connectionStore.sessionClosed();
          chatStore.retireSession();
        },
        onNotice: (text) => chatStore.addNotice(text),
      }),
  );
  const [coursesStore] = useState(() => new CoursesStore(api, () => void lessonStore.loadConfig()));
  const courseViews = useSyncExternalStore(coursesStore.subscribe, coursesStore.getState);
  const lessonState = useSyncExternalStore(lessonStore.subscribe, lessonStore.getState);

  useEffect(() => lessonStore.connect(), [lessonStore]);
  useEffect(() => connectionStore.connect(), [connectionStore]);
  useEffect(() => coursesStore.connect(), [coursesStore]);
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
    <AppShell
      lessonStore={lessonStore}
      connectionStore={connectionStore}
      courseViews={courseViews}
      onRestoreCourse={coursesStore.restore}
      lessonControls={<LessonToolbar store={lessonStore} />}
      chat={(slot) => <ChatPanel api={api} store={chatStore} {...slot} />}
      board={
        <Board
          onReady={onBoardReady}
          onCheck={onCheck}
          // A solved task keeps its frame without «Check». Before main sends `lesson:state`, as ever.
          checkControls={lessonState.view?.task === null ? 'host' : 'frame'}
          pending={lessonState.checkPending}
          theme={resolved}
          textScale={systemTextScale}
          langCode={BOARD_LANGUAGES[boardLanguage]}
          labels={t.answer}
          verdictLabels={t.verdict}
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
      <LanguageProvider>
        <Lesson api={api} />
      </LanguageProvider>
    </ThemeProvider>
  );
}
