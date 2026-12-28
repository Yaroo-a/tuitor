import * as ToggleGroup from '@radix-ui/react-toggle-group';
import { THEME_MODES, type ThemeMode } from '@tutor/contracts';
import { useLanguage } from '../i18n/use-language';
import { cn } from '../lib';
import { useTheme } from '../theme/use-theme';

export function ThemeToggle({ className }: { className?: string }) {
  const { mode, byClock, setMode } = useTheme();
  const { t } = useLanguage();
  return (
    <ToggleGroup.Root
      type="single"
      value={byClock ? '' : mode}
      // Radix reports '' when the active item is clicked again: a theme must stay selected.
      onValueChange={(value) => {
        if (value) setMode(value as ThemeMode);
      }}
      aria-label={t.theme.label}
      className={cn('inline-flex rounded-tt-lg bg-sunken p-pad-xs', className)}
    >
      {THEME_MODES.map((m) => (
        <ToggleGroup.Item
          key={m}
          value={m}
          className={cn(
            'cursor-pointer rounded-tt px-pad-x py-pad-xs font-control text-body text-fg-muted',
            'transition-colors focus-ring hover:text-fg',
            'data-[state=on]:bg-surface data-[state=on]:text-fg data-[state=on]:shadow-outline',
          )}
        >
          {t.theme.modes[m]}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
