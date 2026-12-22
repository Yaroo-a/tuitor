// @tutor/ui — design system: tokens (tokens.css / styles.css), thin primitives, theme.
// TemporaryLessonLayout is a throw-away scaffold (see its header).
// The app entry (`mountApp`, pulls in the board) is the separate `@tutor/ui/app` export.
export { cn } from './lib';
export { Button, buttonVariants, type ButtonProps } from './components/button';
export { Panel } from './components/panel';
export { ThemeToggle } from './components/theme-toggle';
export {
  ThemeProvider,
  useTheme,
  type ThemeProviderProps,
  type ThemeState,
} from './theme/use-theme';
export { applyTheme, resolveTheme, type ResolvedTheme } from './theme/theme';
export { ChatPanel, type ChatPanelProps } from './chat/chat-panel';
export { getTutorApi, type TutorApi } from './theme/bridge';
export {
  CHAT_WIDTH,
  TemporaryLessonLayout,
  isChatHotkey,
  type TemporaryLessonLayoutProps,
} from './temporary/TemporaryLessonLayout';
