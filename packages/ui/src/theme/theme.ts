import type { ThemeMode } from '@tutor/contracts';

export type ResolvedTheme = 'light' | 'dark';

export const THEME_QUERY = '(prefers-color-scheme: dark)';

export function resolveTheme(mode: ThemeMode, systemDark: boolean): ResolvedTheme {
  if (mode === 'system') return systemDark ? 'dark' : 'light';
  return mode;
}

/** Sets the theme on the root element: CSS variables switch at once, no reload needed. */
export function applyTheme(root: HTMLElement, resolved: ResolvedTheme): void {
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
}

export function systemPrefersDark(): boolean {
  return typeof matchMedia === 'function' && matchMedia(THEME_QUERY).matches;
}
