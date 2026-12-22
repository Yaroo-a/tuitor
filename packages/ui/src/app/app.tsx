import { Board } from '@tutor/board';
import { ChatPanel } from '../chat/chat-panel';
import { ThemeToggle } from '../components/theme-toggle';
import { TemporaryLessonLayout } from '../temporary/TemporaryLessonLayout';
import { ThemeProvider, useTheme } from '../theme/use-theme';

function Lesson() {
  const { resolved } = useTheme();
  return (
    <TemporaryLessonLayout
      toolbar={<ThemeToggle />}
      chat={<ChatPanel />}
      board={<Board theme={resolved} className="h-full w-full" />}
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
