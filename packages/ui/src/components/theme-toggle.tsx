import * as ToggleGroup from '@radix-ui/react-toggle-group';
import { THEME_MODES, type ThemeMode } from '@tutor/contracts';
import { cn } from '../lib';
import { useTheme } from '../theme/use-theme';

const LABELS: Record<ThemeMode, string> = {
  light: 'Світла',
  dark: 'Темна',
  system: 'Системна',
};

export function ThemeToggle({ className }: { className?: string }) {
  const { mode, setMode } = useTheme();
  return (
    <ToggleGroup.Root
      type="single"
      value={mode}
      // Radix reports '' when the active item is clicked again: a theme must stay selected.
      onValueChange={(value) => {
        if (value) setMode(value as ThemeMode);
      }}
      aria-label="Тема"
      className={cn('inline-flex rounded-tt bg-surface-2 p-pad-xs', className)}
    >
      {THEME_MODES.map((m) => (
        <ToggleGroup.Item
          key={m}
          value={m}
          className={cn(
            'cursor-pointer rounded-tt-sm px-pad-x py-pad-xs text-small text-fg-muted transition-colors',
            'focus-visible:outline-2 focus-visible:outline-ring',
            'data-[state=on]:bg-surface data-[state=on]:text-fg',
          )}
        >
          {LABELS[m]}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
