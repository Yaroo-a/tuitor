import type { ProviderId, ThemeMode } from '@tutor/contracts';
import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { cn } from '../lib';
import { useTheme } from '../theme/use-theme';
import type { AgentStatus, ConnectionState } from './connection-store';
import { Menu, MenuItem } from './menu';
import { CHROME_ATTRIBUTE } from './use-board-keys';

const THEME_LABELS: Record<ThemeMode, string> = {
  system: 'Системна',
  light: 'Світла',
  dark: 'Темна',
};
const THEME_ORDER: readonly ThemeMode[] = ['system', 'light', 'dark'];

const PROVIDER_LABELS: Record<ProviderId, string> = {
  antigravity: 'Antigravity',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};

const AGENT_LABELS: Record<AgentStatus, string | null> = {
  unknown: null,
  connected: 'підключено',
  auth_required: 'потрібен вхід',
  limit: 'ліміт вичерпано',
  exited: 'агент завершив роботу',
  start_failed: 'сесія не запустилась',
};

export interface Crumb {
  label: string;
  /** Absent for the current screen. */
  onSelect?: (() => void) | undefined;
  /** A short fixed word that is never cut; titles from the config are. */
  keep?: boolean;
}

export function Breadcrumb({ crumbs }: { crumbs: readonly Crumb[] }) {
  const alone = crumbs.length === 1;
  return (
    <nav aria-label="Шлях" className="min-w-crumbs flex-1">
      <ol className={cn('flex min-w-0 items-center gap-gap', alone ? 'text-title' : 'text-path')}>
        {crumbs.map((crumb, index) => (
          <Fragment key={crumb.label + String(index)}>
            {index > 0 && (
              <li aria-hidden="true" className="text-fg-muted">
                ›
              </li>
            )}
            <li className={cn('truncate', index === 0 || crumb.keep ? 'shrink-0' : 'min-w-0')}>
              {crumb.onSelect ? (
                <button
                  type="button"
                  onClick={crumb.onSelect}
                  title={crumb.label}
                  className="max-w-full cursor-pointer truncate rounded-tt-sm hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {crumb.label}
                </button>
              ) : (
                <span aria-current="page" title={crumb.label}>
                  {crumb.label}
                </span>
              )}
            </li>
          </Fragment>
        ))}
      </ol>
    </nav>
  );
}

export function ThemeMenu() {
  const { mode, setMode } = useTheme();
  return (
    <Menu label="Тема" trigger="тема" triggerClassName="h-control-lg rounded-tt px-pad-x-lg">
      {THEME_ORDER.map((m) => (
        <MenuItem key={m} checked={mode === m} onSelect={() => setMode(m)}>
          {THEME_LABELS[m]}
        </MenuItem>
      ))}
    </Menu>
  );
}

function Status({ attention, children }: { attention: boolean; children: ReactNode }) {
  return (
    <p className="flex items-center gap-gap py-pad-xs">
      <span
        aria-hidden="true"
        className={cn('size-dot shrink-0 rounded-full', attention ? 'bg-warn' : 'bg-line')}
      />
      {children}
    </p>
  );
}

export function MeMenu({
  connection,
  onSettings,
}: {
  connection: ConnectionState;
  onSettings: () => void;
}) {
  const { provider, agent, moodleLogin } = connection;
  const agentLabel = AGENT_LABELS[agent];
  const agentAttention = agent !== 'unknown' && agent !== 'connected';
  const attention = agentAttention || moodleLogin;
  const header =
    provider === null && !moodleLogin ? null : (
      <>
        {provider !== null && (
          <Status attention={agentAttention}>
            {PROVIDER_LABELS[provider]}
            {agentLabel !== null && ` · ${agentLabel}`}
          </Status>
        )}
        {moodleLogin && <Status attention>Moodle · потрібен вхід</Status>}
      </>
    );
  return (
    <Menu
      label="Я"
      description={attention ? 'Є підключення, що потребує уваги' : undefined}
      triggerClassName="relative size-control-lg rounded-full"
      trigger={
        <>
          Я
          {attention && (
            <span
              aria-hidden="true"
              data-testid="attention-mark"
              className="absolute top-0 right-0 size-dot rounded-full bg-warn"
            />
          )}
        </>
      }
      header={header}
    >
      <MenuItem onSelect={onSettings}>Налаштування</MenuItem>
    </Menu>
  );
}

export interface HeaderProps {
  /** What stands before the title: the breadcrumb, or «← Головна» with a heading. */
  children: ReactNode;
  /** Experience scale and course trail: absent until there is M3 data (QUESTIONS п.28). */
  progress?: ReactNode;
  trail?: ReactNode;
  /** Temporary lesson controls (UI-14), on the lesson screen only. */
  controls?: ReactNode;
  connection: ConnectionState;
  onSettings: () => void;
}

export function Header({
  children,
  progress,
  trail,
  controls,
  connection,
  onSettings,
}: HeaderProps) {
  return (
    <header
      {...{ [CHROME_ATTRIBUTE]: '' }}
      className="flex h-header shrink-0 items-center gap-pad-x-lg border-b-header border-line-header px-pad-x-lg"
    >
      {children}
      {progress !== undefined && <div data-testid="progress-slot">{progress}</div>}
      {trail !== undefined && <div data-testid="trail-slot">{trail}</div>}
      {controls}
      <ThemeMenu />
      <MeMenu connection={connection} onSettings={onSettings} />
    </header>
  );
}
