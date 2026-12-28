import { LANGUAGES, type Language, type ProviderId, type ThemeMode } from '@tutor/contracts';
import { useRef } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../components/button';
import { Menu, MenuItem, MenuSegments } from '../components/menu';
import { Icon, type IconName } from '../icons/icon';
import type { Text } from '../i18n/messages';
import { useLanguage } from '../i18n/use-language';
import { cn } from '../lib';
import { useTheme } from '../theme/use-theme';
import type { AgentStatus, ConnectionState } from './connection-store';
import { CHROME_ATTRIBUTE } from './use-board-keys';

const THEME_ICONS: Record<ThemeMode, IconName> = { system: 'monitor', light: 'sun', dark: 'moon' };
const THEME_ORDER: readonly ThemeMode[] = ['system', 'light', 'dark'];

const PROVIDER_LABELS: Record<ProviderId, string> = {
  antigravity: 'Antigravity',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};

/** Each in its own words, so that it is found from an interface one cannot read. */
const LANGUAGE_NAMES: Record<Language, string> = { uk: 'Українська', en: 'English' };
const LANGUAGE_OPTIONS = LANGUAGES.map((value) => ({
  value,
  name: LANGUAGE_NAMES[value],
  lang: value,
}));

const AGENT_LABELS: Record<AgentStatus, Text | null> = {
  unknown: null,
  connected: (t) => t.me.connected,
  auth_required: (t) => t.me.loginNeeded,
  limit: (t) => t.me.limit,
  exited: (t) => t.me.exited,
  start_failed: (t) => t.me.startFailed,
};

/** A step back, by the name of the place it leads to. */
export function BackLink({ label, onSelect }: { label: string; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      title={label}
      className="-ml-pad flex h-control min-w-0 cursor-pointer items-center gap-gap rounded-tt pr-pad-x pl-pad font-control transition-colors focus-ring hover:bg-glass"
    >
      <Icon name="arrow-left" />
      <span className="truncate">{label}</span>
    </button>
  );
}

/** Where the student is: the step back and the name of this place. */
export function Path({ children }: { children: ReactNode }) {
  const { t } = useLanguage();
  return (
    <nav
      aria-label={t.shell.path}
      className="flex min-w-0 flex-1 items-center gap-pad overflow-hidden"
    >
      {children}
    </nav>
  );
}

export function ThemeMenu() {
  const { mode, byClock, resolved, setMode, setByClock } = useTheme();
  const { t } = useLanguage();
  return (
    <Menu
      label={t.theme.label}
      title={t.theme.label}
      triggerClassName="text-scene hover:bg-glass hover:text-scene"
      trigger={<Icon name={resolved === 'dark' ? 'moon' : 'sun'} size="lg" />}
    >
      {THEME_ORDER.map((m) => (
        <MenuItem
          key={m}
          icon={THEME_ICONS[m]}
          checked={!byClock && mode === m}
          onSelect={() => setMode(m)}
        >
          {t.theme.modes[m]}
        </MenuItem>
      ))}
      <MenuItem icon="clock" checked={byClock} onSelect={setByClock}>
        {t.theme.byClock}
      </MenuItem>
    </Menu>
  );
}

function Status({ attention, children }: { attention: boolean; children: ReactNode }) {
  return (
    <p className="flex items-center gap-gap py-pad-xs">
      <span
        aria-hidden="true"
        className={cn('size-dot shrink-0', attention ? 'bg-warn' : 'bg-line')}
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
  const { language, t, setLanguage, saveFailed, dismissSaveFailed } = useLanguage();
  const root = useRef<HTMLDivElement>(null);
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
            {agentLabel !== null && ` · ${agentLabel(t)}`}
          </Status>
        )}
        {moodleLogin && <Status attention>Moodle · {t.me.loginNeeded}</Status>}
      </>
    );
  return (
    <div ref={root} className="relative shrink-0">
      <Menu
        label={t.me.label}
        description={attention ? t.me.attention : undefined}
        triggerClassName="relative rounded-full bg-glass font-title text-fg hover:bg-surface hover:text-fg"
        trigger={
          <>
            {t.me.label}
            {attention && (
              <span
                aria-hidden="true"
                data-testid="attention-mark"
                className="absolute top-0 right-0 size-dot bg-warn"
              />
            )}
          </>
        }
        header={header}
      >
        <MenuItem icon="settings-2" onSelect={onSettings}>
          {t.shell.settings}
        </MenuItem>
        <MenuSegments
          label={t.me.language}
          value={language}
          options={LANGUAGE_OPTIONS}
          onSelect={setLanguage}
          error={saveFailed ? t.errors.language : undefined}
        />
      </Menu>
      {/* The choice has closed the menu, so a refusal is told under its button. */}
      <div role="alert">
        {saveFailed && (
          <div className="absolute top-full right-0 z-10 mt-pad-xs flex w-menu items-start gap-gap rounded-tt-lg bg-surface p-pad pl-pad-x text-small text-fg shadow-float">
            <span className="min-w-0 flex-1 py-pad-xs">{t.errors.language}</span>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t.common.close}
              onClick={() => {
                dismissSaveFailed();
                root.current?.querySelector('button')?.focus();
              }}
            >
              <Icon name="x" size="sm" />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export interface HeaderProps {
  height: number;
  /** What stands on the left: the name of the app or the way back. */
  children: ReactNode;
  /** Course trail: absent until there is M3 data (QUESTIONS п.28). */
  trail?: ReactNode;
  /** Temporary lesson controls (UI-14), on the lesson screen only. */
  controls?: ReactNode;
  connection: ConnectionState;
  onSettings: () => void;
}

/** Stands on the sky, without a surface of its own. */
export function Header({ height, children, trail, controls, connection, onSettings }: HeaderProps) {
  return (
    <header
      {...{ [CHROME_ATTRIBUTE]: '' }}
      style={{ height }}
      className="tt-on-scene relative z-10 flex shrink-0 items-center gap-pad-xs pr-pad-x-lg pl-page"
    >
      {children}
      {trail !== undefined && <div data-testid="trail-slot">{trail}</div>}
      {controls}
      <ThemeMenu />
      <MeMenu connection={connection} onSettings={onSettings} />
    </header>
  );
}
