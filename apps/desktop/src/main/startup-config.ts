// Startup config shim kept for compatibility; delegates to the full `ConfigStore` loader (SHELL-02).
import type { AppConfig } from '@tutor/contracts';
import { loadConfigFile } from './config-store.js';

export type StartupConfig = {
  readonly config: AppConfig;
  /** Human-readable reason the defaults were used instead of the file; no values inside. */
  readonly warning: string | null;
};

export function loadStartupConfig(file: string): StartupConfig {
  const result = loadConfigFile(file);
  return {
    config: result.config,
    warning: result.error ? result.error.message : null,
  };
}
