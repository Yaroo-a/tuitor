// @tutor/ui — design system: tokens (tokens.css / themes.css), icons, components, pixel art,
// theme, languages. The app entry (`mountApp`, pulls in the board) is the separate `@tutor/ui/app` export.
export { cn } from './lib';
export { Button, buttonVariants, type ButtonProps } from './components/button';
export { Card, type CardProps } from './components/card';
export { Cells, type CellsProps } from './components/cells';
export { Dialog, type DialogProps } from './components/dialog';
export { Field, type FieldProps } from './components/field';
export { List, ListRow, type ListRowProps } from './components/list';
export {
  Menu,
  MenuItem,
  MenuSegments,
  type MenuItemProps,
  type MenuProps,
  type MenuSegmentsProps,
} from './components/menu';
export { Tabs, type TabsProps } from './components/tabs';
export { ThemeToggle } from './components/theme-toggle';
export { Icon, type IconName, type IconProps } from './icons/icon';
export {
  Meadow,
  PetStill,
  Plant,
  PlantStrip,
  type MeadowProps,
  type PetStillProps,
  type PlantProps,
  type PlantStripProps,
} from './pixel/art';
export { PLANT_NAMES, plantForCourse, type PlantName } from './pixel/plants';
export {
  ThemeProvider,
  useTheme,
  type ThemeProviderProps,
  type ThemeState,
} from './theme/use-theme';
export { applyTheme, resolveTheme, type ResolvedTheme } from './theme/theme';
export { formatDate, formatNumber, plural, type PluralForms } from './i18n/format';
export { formatIpcError } from './i18n/errors';
export { type Messages, type Text } from './i18n/messages';
export {
  LanguageProvider,
  useLanguage,
  type LanguageProviderProps,
  type LanguageState,
} from './i18n/use-language';
export { ChatPanel, type ChatPanelProps } from './chat/chat-panel';
export { getTutorApi, type TutorApi } from './theme/bridge';
export { isChatHotkey } from './shell/use-chat-open';
