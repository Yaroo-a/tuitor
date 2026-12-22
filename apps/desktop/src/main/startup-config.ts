// Minimal startup config (SHELL-01). Read synchronously because Chromium switches must be set
// before `app.ready`. Full loading, saving, patching and secret storage — SHELL-02.
//
// Never throws and never logs config values (the file may hold secrets): a missing file gives
// the defaults, an unreadable or invalid one gives the defaults plus a value-free warning.
import { readFileSync } from 'node:fs';
import { AppConfig, DEFAULT_APP_CONFIG } from '@tutor/contracts';

export type StartupConfig = {
  readonly config: AppConfig;
  /** Human-readable reason the defaults were used instead of the file; no values inside. */
  readonly warning: string | null;
};

export function loadStartupConfig(file: string): StartupConfig {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { config: DEFAULT_APP_CONFIG, warning: null };
    }
    return { config: DEFAULT_APP_CONFIG, warning: `config file is not readable, using defaults` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { config: DEFAULT_APP_CONFIG, warning: `config file is not valid JSON, using defaults` };
  }
  const parsed = AppConfig.safeParse(raw);
  if (!parsed.success) {
    const paths = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || '(root)'))];
    return {
      config: DEFAULT_APP_CONFIG,
      warning: `config file is invalid at ${paths.join(', ')}, using defaults`,
    };
  }
  return { config: parsed.data, warning: null };
}
