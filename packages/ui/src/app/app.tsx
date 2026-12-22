import { Board } from '@tutor/board';
import { useBoardBridge } from '../board-bridge/use-board-bridge';
import { ChatPanel } from '../chat/chat-panel';
import { ThemeToggle } from '../components/theme-toggle';
import { TemporaryLessonLayout } from '../temporary/TemporaryLessonLayout';
import { ThemeProvider, useTheme } from '../theme/use-theme';

function Lesson() {
  const { resolved } = useTheme();
  const onBoardReady = useBoardBridge();
  return (
    <TemporaryLessonLayout
      toolbar={<ThemeToggle />}
      chat={<ChatPanel />}
      board={<Board onReady={onBoardReady} theme={resolved} className="h-full w-full" />}
    />
  );
}

export function App() {
  return (
    <ThemeProvider>
      <Lesson />
    </ThemeProvider>
  );
}
