// Playwright-Electron harness: starts the built desktop app with the fake ACP agent as the
// provider and a throwaway `userData`, headless, offline. Never touches a real profile, model or
// network. Entry point `@tutor/testkit/electron` (kept apart so Playwright loads only for e2e).
//
// Prerequisites: `pnpm --filter @tutor/desktop build` (see `buildDesktop`) and the Electron
// binary (`node apps/desktop/node_modules/electron/install.js` once; pnpm skips postinstall).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppConfig, type AppConfigInput } from '@tutor/contracts';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { createFakeAgent, type FakeAgent } from './agent-process.ts';
import type { ScenarioInput } from './scenario.ts';

export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const DESKTOP_DIR = join(REPO_ROOT, 'apps/desktop');

export interface LaunchOptions {
  /** Scenario for the fake agent; the app's `antigravity` provider is pointed at it. */
  readonly scenario?: ScenarioInput;
  /** Extra app config merged over the generated one (validated against `AppConfig`). */
  readonly config?: AppConfigInput;
  /** Extra command-line switches for Electron. */
  readonly args?: readonly string[];
  /** Extra environment for the app. */
  readonly env?: Record<string, string>;
  /** Wait for the first window (default true). */
  readonly firstWindow?: boolean;
}

export interface TutorApp {
  readonly app: ElectronApplication;
  /** First window; undefined when `firstWindow: false`. */
  readonly page: Page;
  readonly userData: string;
  /** The fake agent of this run (log of every prompt), if a scenario was given. */
  readonly agent: FakeAgent | null;
  /** Closes the app and deletes the temp profile. */
  close(): Promise<void>;
}

/** Builds apps/desktop with electron-vite (what `pnpm build` runs). Throws on failure. */
export function buildDesktop(): void {
  const requireFromApp = createRequire(join(DESKTOP_DIR, 'package.json'));
  const bin = join(
    dirname(requireFromApp.resolve('electron-vite/package.json')),
    'bin',
    'electron-vite.js',
  );
  const result = spawnSync(process.execPath, [bin, 'build'], {
    cwd: DESKTOP_DIR,
    stdio: 'inherit',
  });
  if (result.status !== 0) throw new Error(`desktop build failed (exit ${result.status})`);
}

/** Absolute path of the Electron binary installed for the desktop app. */
export function electronExecutable(): string {
  const requireFromApp = createRequire(join(DESKTOP_DIR, 'package.json'));
  const path = requireFromApp('electron') as string;
  if (!existsSync(path)) {
    throw new Error(
      `Electron binary missing at ${path}: run "node apps/desktop/node_modules/electron/install.js"`,
    );
  }
  return path;
}

/**
 * Chromium switches that keep the window off the desktop and the run deterministic.
 * Linux: `--ozone-platform=headless` + `--disable-gpu` (override with `TUTOR_E2E_OZONE`, e.g.
 * `x11` under xvfb in CI). `--no-sandbox` only when `TUTOR_E2E_NO_SANDBOX=1` (CI runners
 * without user namespaces); the app itself never sets it.
 */
export function headlessSwitches(env: NodeJS.ProcessEnv = process.env): string[] {
  const switches = ['--disable-gpu'];
  if (process.platform === 'linux') {
    switches.push(`--ozone-platform=${env['TUTOR_E2E_OZONE'] ?? 'headless'}`);
  }
  if (env['TUTOR_E2E_NO_SANDBOX'] === '1') switches.push('--no-sandbox');
  return switches;
}

export async function launchTutorApp(options: LaunchOptions = {}): Promise<TutorApp> {
  const userData = mkdtempSync(join(tmpdir(), 'tutor-e2e-'));
  const agent = options.scenario ? createFakeAgent(options.scenario, { dir: userData }) : null;

  const base: AppConfigInput = {
    // The specs look for Ukrainian labels; without this the app follows the system language.
    appLanguage: 'uk',
    ...(agent
      ? {
          provider: 'antigravity' as const,
          providers: { antigravity: { id: 'antigravity' as const, command: agent.command } },
        }
      : {}),
  };
  // Parsing validates the file the app will read; the app falls back to defaults on a bad one.
  const config = AppConfig.parse({ ...base, ...options.config });
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, 'config.json'), JSON.stringify(config, null, 2));

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  delete env['ELECTRON_RUN_AS_NODE'];
  delete env['ELECTRON_RENDERER_URL'];
  delete env['TUTOR_SMOKE'];
  Object.assign(env, options.env);

  const app = await electron.launch({
    executablePath: electronExecutable(),
    args: [
      DESKTOP_DIR,
      `--user-data-dir=${userData}`,
      ...headlessSwitches(),
      ...(options.args ?? []),
    ],
    cwd: DESKTOP_DIR,
    env,
    timeout: 60_000,
  });
  const page = options.firstWindow === false ? (undefined as never) : await app.firstWindow();
  if (options.firstWindow !== false) await page.waitForLoadState('domcontentloaded');

  return {
    app,
    page,
    userData,
    agent,
    close: async () => {
      await app.close().catch(() => {});
      rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
