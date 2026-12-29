// Full application config loader, validator, patcher, and atomic writer (SHELL-02, ADR 0010/0011).
// Pure Node module (no `electron` import): `filePath` and `pathVerifier` are injected for tests.
//
// Security and reliability invariants:
// - Missing file -> `DEFAULT_APP_CONFIG`, no error.
// - Unreadable / invalid JSON / schema mismatch -> `DEFAULT_APP_CONFIG` in memory plus a typed
//   `ConfigLoadError` (paths only, never values or secrets). Never crashes and NEVER silently
//   overwrites or modifies the user's broken file on disk during load.
// - Before overwriting an invalid existing file during `update()`, copies it to `<file>.bak`
//   (never clobbering an earlier backup; aborts the write if backup fails).
// - Atomic writes: temp file in the same directory (`mode 0o600`), `fsync`, then `rename`.
// - Provider paths from renderer (`profileDir`, `adapterEntry`, `configDir`, `claudeExecutable`)
//   are verified in main before mutating state or disk.
// - Provider commands are built exclusively via `@tutor/contracts` presets
//   (`buildAntigravityProviderConfig`, `buildClaudeCodeProviderConfig`); renderer never supplies
//   `command`, `args`, or `env`.
// - Secrets (`dataSources.fredApiKey`) stay in main and are never logged or returned unredacted.
import { randomBytes } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
  type Stats,
} from 'node:fs';
import { dirname } from 'node:path';
import { errorSummary } from './logger.js';
import {
  AppConfig,
  AppConfigPatch,
  DEFAULT_APP_CONFIG,
  DEFAULT_SESSION_TIMEOUTS,
  migrateCourseConfig,
  buildAntigravityProviderConfig,
  buildClaudeCodeProviderConfig,
  redactConfigSecrets,
  type ConfigLoadErrorState,
  resolveLanguages,
  type CourseConfig,
  type EffectiveLanguages,
  type Language,
  type ProvidersConfig,
  type RedactedAppConfig,
  type SessionTimeouts,
} from '@tutor/contracts';

export type ConfigLoadErrorCode =
  'config_unreadable' | 'config_invalid_json' | 'config_invalid_schema';

/**
 * Builds the safe renderer-facing load-error state from the error code alone, so file paths,
 * parser messages, and config content can never cross the IPC or event-bus boundary (ADR 0013).
 *
 * `backupWritten` is omitted on purpose: `ConfigStore.load()` never creates a backup (backups
 * are written only inside `update()`, which clears `loadError` on success), so we never claim
 * `true` before a backup for this broken file actually exists.
 */
export function toConfigLoadErrorState(code: ConfigLoadErrorCode): ConfigLoadErrorState {
  return { reason: code };
}

/** Typed error produced when `config.json` exists on disk but cannot be loaded safely. */
export type ConfigLoadError = {
  readonly code: ConfigLoadErrorCode;
  readonly message: string;
  readonly paths: readonly string[];
};

export type ConfigLoadResult = {
  readonly config: AppConfig;
  readonly error: ConfigLoadError | null;
  /**
   * Something small was replaced by its default; the rest of the file is used as it is. The next
   * write drops the replaced value, so `ConfigStore` copies the file first.
   */
  readonly warning?: string;
};

export type ConfigErrorCode = 'invalid_patch' | 'invalid_path' | 'write_failed';

/** Typed error thrown by `ConfigStore.update()` (messages never carry secret values). */
export class ConfigError extends Error {
  constructor(
    readonly code: ConfigErrorCode,
    message: string,
    readonly paths: readonly string[] = [],
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

export type PathCheckKind = 'directory' | 'readable_file' | 'executable_file';

export type PathCheckResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: string };

export type PathVerifier = (targetPath: string, kind: PathCheckKind) => PathCheckResult;

/** Default filesystem verifier for provider paths received from the renderer. */
export function createFsPathVerifier(platform: NodeJS.Platform = process.platform): PathVerifier {
  return (targetPath, kind) => {
    let stats: Stats;
    try {
      stats = statSync(targetPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return { ok: false, reason: 'does not exist' };
      }
      return { ok: false, reason: 'is not accessible' };
    }

    if (kind === 'directory') {
      return stats.isDirectory() ? { ok: true } : { ok: false, reason: 'is not a directory' };
    }
    if (!stats.isFile()) {
      return { ok: false, reason: 'is not a regular file' };
    }
    try {
      const mode =
        kind === 'executable_file' && platform !== 'win32' ? constants.X_OK : constants.R_OK;
      accessSync(targetPath, mode);
    } catch {
      return {
        ok: false,
        reason: kind === 'executable_file' ? 'is not executable' : 'is not readable',
      };
    }
    return { ok: true };
  };
}

function issuePaths(issues: readonly { path: readonly PropertyKey[] }[]): string[] {
  return [...new Set(issues.map((issue) => issue.path.map(String).join('.') || '(root)'))];
}

/**
 * Small mistakes of a hand-written file that must not cost the rest of the config: any mistake in
 * `moodleUrl`, `hotkeys` or `externalTools`, and valid but equal times in `themeSchedule` (the only refine
 * there). Returns the config with the defaults of those fields, or the paths of everything wrong.
 */
function withoutSmallMistakes(
  raw: unknown,
  issues: readonly { code: string; path: readonly PropertyKey[] }[],
): { config: AppConfig; fields: string[] } | { config: null; paths: string[] } {
  const small = issues.every(
    ({ code, path }) =>
      path[0] === 'moodleUrl' ||
      path[0] === 'hotkeys' ||
      path[0] === 'externalTools' ||
      (code === 'custom' && path.length === 1 && path[0] === 'themeSchedule'),
  );
  if (!small) return { config: null, paths: issuePaths(issues) };
  const fields = [...new Set(issues.map(({ path }) => String(path[0])))];
  const rest = Object.entries(raw as Record<string, unknown>).filter(
    ([field]) => !fields.includes(field),
  );
  // May still fail: the checks between fields run only when every field is valid.
  const parsed = AppConfig.safeParse(Object.fromEntries(rest));
  return parsed.success
    ? { config: parsed.data, fields }
    : { config: null, paths: issuePaths([...issues, ...parsed.error.issues]) };
}

/** For the log: names the fields, never their values (`moodleUrl` may hold a password). */
function smallMistakesText(fields: readonly string[]): string {
  const other = fields.filter((field) => field !== 'moodleUrl');
  return [
    ...(fields.includes('moodleUrl')
      ? ['moodleUrl is not used: it must be an https address without a login, password or #']
      : []),
    ...(other.length > 0 ? [`invalid ${other.join(', ')}, using the default`] : []),
  ].join('; ');
}

/**
 * Synchronously reads and validates `config.json`. Never throws, never modifies the file, and
 * never includes config values in returned messages.
 */
export function loadConfigFile(filePath: string): ConfigLoadResult {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { config: DEFAULT_APP_CONFIG, error: null };
    }
    return {
      config: DEFAULT_APP_CONFIG,
      error: {
        code: 'config_unreadable',
        message: 'config file is not readable, using defaults',
        paths: [],
      },
    };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {
      config: DEFAULT_APP_CONFIG,
      error: {
        code: 'config_invalid_json',
        message: 'config file is not valid JSON, using defaults',
        paths: [],
      },
    };
  }

  const parsed = AppConfig.safeParse(raw);
  if (!parsed.success) {
    const repaired = withoutSmallMistakes(raw, parsed.error.issues);
    if (repaired.config) {
      return {
        config: repaired.config,
        error: null,
        warning: smallMistakesText(repaired.fields),
      };
    }
    const { paths } = repaired;
    return {
      config: DEFAULT_APP_CONFIG,
      error: {
        code: 'config_invalid_schema',
        message: `config file is invalid at ${paths.join(', ')}, using defaults`,
        paths,
      },
    };
  }

  return { config: parsed.data, error: null };
}

function fileExists(filePath: string): boolean {
  try {
    lstatSync(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    return true;
  }
}

function backupFile(filePath: string): string {
  const base = `${filePath}.bak`;
  const stamp = Date.now();
  const candidates = [base, `${base}.${stamp}`];
  for (const candidate of candidates) {
    if (!fileExists(candidate)) {
      copyFileSync(filePath, candidate, constants.COPYFILE_EXCL);
      return candidate;
    }
  }
  let counter = 1;
  while (counter < 1000) {
    const candidate = `${base}.${stamp}.${counter}`;
    if (!fileExists(candidate)) {
      copyFileSync(filePath, candidate, constants.COPYFILE_EXCL);
      return candidate;
    }
    counter++;
  }
  throw new Error('unable to allocate backup filename');
}

function writeFileAtomically(filePath: string, content: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  let fd: number | null = null;
  let renamed = false;
  try {
    fd = openSync(tmpPath, 'wx', 0o600);
    const buffer = Buffer.from(content, 'utf8');
    let offset = 0;
    while (offset < buffer.byteLength) {
      offset += writeSync(fd, buffer, offset, buffer.byteLength - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmpPath, filePath);
    renamed = true;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors while unwinding.
      }
    }
    if (!renamed) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Temp file may not have been created or was already removed.
      }
    }
  }
}

function mergeTimeouts(
  base: SessionTimeouts | undefined,
  patch:
    | {
        readonly initializeMs?: number | undefined;
        readonly sessionNewMs?: number | undefined;
        readonly turnMs?: number | undefined;
        readonly cancelGraceMs?: number | undefined;
      }
    | undefined,
): SessionTimeouts | undefined {
  if (!base && !patch) return undefined;
  const current = base ?? DEFAULT_SESSION_TIMEOUTS;
  if (!patch) return current;
  return {
    initializeMs: patch.initializeMs ?? current.initializeMs,
    sessionNewMs: patch.sessionNewMs ?? current.sessionNewMs,
    turnMs: patch.turnMs ?? current.turnMs,
    cancelGraceMs: patch.cancelGraceMs ?? current.cancelGraceMs,
  };
}

function verifyPatchProviderPaths(patch: AppConfigPatch, verifyPath: PathVerifier): void {
  const checks: readonly {
    readonly field: string;
    readonly path: string | null | undefined;
    readonly kind: PathCheckKind;
  }[] = [
    // SHELL-03: the course library root must be an existing directory (null clears it).
    { field: 'libraryPath', path: patch.libraryPath, kind: 'directory' },
    {
      field: 'providers.antigravity.profileDir',
      path: patch.providers?.antigravity?.profileDir,
      kind: 'directory',
    },
    {
      field: 'providers.claude-code.adapterEntry',
      path: patch.providers?.['claude-code']?.adapterEntry,
      kind: 'readable_file',
    },
    {
      field: 'providers.claude-code.configDir',
      path: patch.providers?.['claude-code']?.configDir,
      kind: 'directory',
    },
    {
      field: 'providers.claude-code.claudeExecutable',
      path: patch.providers?.['claude-code']?.claudeExecutable,
      kind: 'executable_file',
    },
  ];

  for (const check of checks) {
    if (typeof check.path !== 'string') continue;
    const result = verifyPath(check.path, check.kind);
    if (!result.ok) {
      throw new ConfigError('invalid_path', `${check.field} ${result.reason}`, [check.field]);
    }
  }
}

function mergeProviders(current: AppConfig, patch: AppConfigPatch['providers']): ProvidersConfig {
  if (!patch) return current.providers;
  const redacted = redactConfigSecrets(current).providers;
  const next: ProvidersConfig = { ...current.providers };

  if (patch.antigravity !== undefined) {
    const existingEntry = current.providers.antigravity;
    const existingSafe = redacted.antigravity;
    const agyPatch = patch.antigravity;
    const profileDir = agyPatch.profileDir ?? existingSafe?.profileDir;
    if (profileDir === undefined) {
      throw new ConfigError(
        'invalid_patch',
        'providers.antigravity.profileDir is required to configure antigravity',
        ['providers.antigravity.profileDir'],
      );
    }
    const thoughtLevel = agyPatch.thoughtLevel ?? existingEntry?.thoughtLevel;
    const timeouts = mergeTimeouts(existingEntry?.timeouts, agyPatch.timeouts);
    next.antigravity = buildAntigravityProviderConfig({
      ...(existingEntry?.command.command !== undefined
        ? { command: existingEntry.command.command }
        : {}),
      profileDir,
      ...(thoughtLevel !== undefined ? { thoughtLevel } : {}),
      ...(timeouts !== undefined ? { timeouts } : {}),
      ...(existingEntry !== undefined ? { mcpTransport: existingEntry.mcpTransport } : {}),
    });
  }

  if (patch['claude-code'] !== undefined) {
    const existingEntry = current.providers['claude-code'];
    const existingSafe = redacted['claude-code'];
    const claudePatch = patch['claude-code'];
    const adapterEntry = claudePatch.adapterEntry ?? existingSafe?.adapterEntry;
    if (adapterEntry === undefined) {
      throw new ConfigError(
        'invalid_patch',
        'providers.claude-code.adapterEntry is required to configure claude-code',
        ['providers.claude-code.adapterEntry'],
      );
    }
    const configDir =
      claudePatch.configDir === undefined
        ? existingSafe?.configDir
        : claudePatch.configDir === null
          ? undefined
          : claudePatch.configDir;
    const claudeExecutable =
      claudePatch.claudeExecutable === undefined
        ? existingSafe?.claudeExecutable
        : claudePatch.claudeExecutable === null
          ? undefined
          : claudePatch.claudeExecutable;
    const thoughtLevel = claudePatch.thoughtLevel ?? existingEntry?.thoughtLevel;
    const timeouts = mergeTimeouts(existingEntry?.timeouts, claudePatch.timeouts);
    next['claude-code'] = buildClaudeCodeProviderConfig({
      ...(existingEntry?.command.command !== undefined
        ? { command: existingEntry.command.command }
        : {}),
      adapterEntry,
      ...(configDir !== undefined ? { configDir } : {}),
      ...(claudeExecutable !== undefined ? { claudeExecutable } : {}),
      ...(thoughtLevel !== undefined ? { thoughtLevel } : {}),
      ...(timeouts !== undefined ? { timeouts } : {}),
      ...(existingEntry !== undefined ? { mcpTransport: existingEntry.mcpTransport } : {}),
    });
  }

  if (patch.codex !== undefined) {
    const existingEntry = current.providers.codex;
    if (existingEntry === undefined) {
      throw new ConfigError('invalid_patch', 'providers.codex is not configured in main', [
        'providers.codex',
      ]);
    }
    const timeouts = mergeTimeouts(existingEntry.timeouts, patch.codex.timeouts);
    next.codex = {
      ...existingEntry,
      ...(patch.codex.thoughtLevel !== undefined ? { thoughtLevel: patch.codex.thoughtLevel } : {}),
      ...(timeouts !== undefined ? { timeouts } : {}),
    };
  }

  return next;
}

type RequiredKey<T> = {
  [K in keyof T]-?: undefined extends T[K] ? never : K;
}[keyof T];

/** `null` in a patch forgets the choice: the field leaves the file. */
function languageField(
  key: 'appLanguage' | 'tutorLanguage',
  current: Language | undefined,
  patch: Language | null | undefined,
): Partial<Record<typeof key, Language>> {
  const value = patch === undefined ? current : patch;
  return value ? { [key]: value } : {};
}

/**
 * Every key of `AppConfig` must be here (`Record` makes a missing one a compile error), otherwise
 * a patch would silently reset it to its default.
 */
function mergeConfig(
  current: AppConfig,
  patch: AppConfigPatch,
): Record<RequiredKey<AppConfig>, unknown> {
  const libraryPath =
    patch.libraryPath === undefined
      ? current.libraryPath
      : patch.libraryPath === null
        ? undefined
        : patch.libraryPath;
  const moodleUrl =
    patch.moodleUrl === undefined
      ? current.moodleUrl
      : patch.moodleUrl === null
        ? undefined
        : patch.moodleUrl;
  const fredApiKey =
    patch.dataSources?.fredApiKey === undefined
      ? current.dataSources.fredApiKey
      : patch.dataSources.fredApiKey === null
        ? undefined
        : patch.dataSources.fredApiKey;

  const hotkeys = patch.hotkeys
    ? {
        check: patch.hotkeys.check ?? current.hotkeys.check,
        hint: patch.hotkeys.hint ?? current.hotkeys.hint,
        toggleChat: patch.hotkeys.toggleChat ?? current.hotkeys.toggleChat,
        undo: patch.hotkeys.undo ?? current.hotkeys.undo,
      }
    : current.hotkeys;

  // The merged pair is validated with the whole config: equal times are refused, nothing is written.
  const themeSchedule = {
    darkFrom: patch.themeSchedule?.darkFrom ?? current.themeSchedule.darkFrom,
    lightFrom: patch.themeSchedule?.lightFrom ?? current.themeSchedule.lightFrom,
  };

  const board = patch.board
    ? {
        x11Compat: patch.board.x11Compat ?? current.board.x11Compat,
        waylandWindowDecorations:
          patch.board.waylandWindowDecorations ?? current.board.waylandWindowDecorations,
      }
    : current.board;

  const evidenceWeights = patch.learning?.evidenceWeights
    ? {
        firstAttempt:
          patch.learning.evidenceWeights.firstAttempt ??
          current.learning.evidenceWeights.firstAttempt,
        hint: patch.learning.evidenceWeights.hint ?? current.learning.evidenceWeights.hint,
        direction:
          patch.learning.evidenceWeights.direction ?? current.learning.evidenceWeights.direction,
        solvedStep:
          patch.learning.evidenceWeights.solvedStep ?? current.learning.evidenceWeights.solvedStep,
        wrong: patch.learning.evidenceWeights.wrong ?? current.learning.evidenceWeights.wrong,
      }
    : current.learning.evidenceWeights;

  const learning = patch.learning
    ? {
        evidenceWeights,
        desiredRetention: patch.learning.desiredRetention ?? current.learning.desiredRetention,
        fadingThreshold: patch.learning.fadingThreshold ?? current.learning.fadingThreshold,
        masteredUnderstanding:
          patch.learning.masteredUnderstanding ?? current.learning.masteredUnderstanding,
        propagationFailureStreak:
          patch.learning.propagationFailureStreak ?? current.learning.propagationFailureStreak,
      }
    : current.learning;

  const providers = mergeProviders(current, patch.providers);

  return {
    schemaVersion: 1 as const,
    ...(libraryPath !== undefined ? { libraryPath } : {}),
    ...(moodleUrl !== undefined ? { moodleUrl } : {}),
    courses: current.courses,
    provider: patch.provider ?? current.provider,
    providers,
    hotkeys,
    theme: patch.theme ?? current.theme,
    themeClock: patch.themeClock ?? current.themeClock,
    themeSchedule,
    eveningSky: patch.eveningSky ?? current.eveningSky,
    textScale: patch.textScale ?? current.textScale,
    motion: patch.motion ?? current.motion,
    penColor: patch.penColor ?? current.penColor,
    backdrop: patch.backdrop ?? current.backdrop,
    ...languageField('appLanguage', current.appLanguage, patch.appLanguage),
    ...languageField('tutorLanguage', current.tutorLanguage, patch.tutorLanguage),
    penless: patch.penless ?? current.penless,
    board,
    externalTools: current.externalTools,
    dataSources: fredApiKey !== undefined ? { fredApiKey } : {},
    learning,
  };
}

type ConfigKey = keyof AppConfigPatch | 'courses';

export type ConfigChangeEvent = {
  readonly config: RedactedAppConfig;
  /** Keys of the patch, or `courses` for `updateCourses`. */
  readonly changedKeys: readonly ConfigKey[];
  readonly backupPath: string | null;
};

export type ConfigStoreOptions = {
  readonly pathVerifier?: PathVerifier;
  readonly platform?: NodeJS.Platform;
  readonly logError?: (line: string) => void;
  /** Preferred language of the operating system, the default of the app language (п.37). */
  readonly systemLocale?: () => string | undefined;
};

/**
 * Owns the loaded `AppConfig` in main, persists validated updates atomically, and notifies
 * main-process listeners on changes (redacted view only — secrets never leave main).
 */
export class ConfigStore {
  private config: AppConfig = DEFAULT_APP_CONFIG;
  private loadError: ConfigLoadError | null = null;
  /** The file has something that is not in `config`: broken, or replaced by a default. */
  private backupBeforeWrite = false;
  private lastBackupPath: string | null = null;
  private readonly pathVerifier: PathVerifier;
  private readonly logError: (line: string) => void;
  private readonly systemLocale: () => string | undefined;
  private readonly listeners = new Set<(event: ConfigChangeEvent) => void>();

  constructor(
    readonly filePath: string,
    options: ConfigStoreOptions = {},
  ) {
    this.pathVerifier = options.pathVerifier ?? createFsPathVerifier(options.platform);
    this.logError = options.logError ?? ((line) => console.error(line));
    this.systemLocale = options.systemLocale ?? (() => undefined);
  }

  /** Loads and validates `config.json` synchronously (safe before `app.ready`). */
  load(): ConfigLoadResult {
    const result = loadConfigFile(this.filePath);
    this.config = result.config;
    this.loadError = result.error;
    this.backupBeforeWrite = result.error !== null || result.warning !== undefined;
    if (result.warning) this.logError(`[config] ${result.warning}`);
    if (result.error) {
      this.logError(`[config] ${result.error.code}: ${result.error.message}`);
    }
    return result;
  }

  getConfig(): AppConfig {
    return this.config;
  }

  getRedactedConfig(): RedactedAppConfig {
    return redactConfigSecrets(this.config, this.systemLocale());
  }

  /** Languages of the app and of the tutor, defaults applied. */
  getLanguages(): EffectiveLanguages {
    return resolveLanguages(this.config, this.systemLocale());
  }

  getLoadError(): ConfigLoadError | null {
    return this.loadError;
  }

  getState(): { readonly config: AppConfig; readonly error: ConfigLoadError | null } {
    return { config: this.config, error: this.loadError };
  }

  getLastBackupPath(): string | null {
    return this.lastBackupPath;
  }

  /** Subscribes to redacted config updates inside main; returns unsubscribe function. */
  onChange(listener: (event: ConfigChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Validates and applies `rawPatch`, verifies provider paths, backs up a file with mistakes
   * before rewriting, persists atomically, and notifies main listeners.
   */
  update(rawPatch: unknown): AppConfig {
    const parsedPatch = AppConfigPatch.safeParse(rawPatch);
    if (!parsedPatch.success) {
      const paths = issuePaths(parsedPatch.error.issues);
      throw new ConfigError('invalid_patch', `invalid config patch at ${paths.join(', ')}`, paths);
    }
    const patch = parsedPatch.data;

    verifyPatchProviderPaths(patch, this.pathVerifier);

    const merged = mergeConfig(this.config, patch);
    const parsedConfig = AppConfig.safeParse(merged);
    if (!parsedConfig.success) {
      const paths = issuePaths(parsedConfig.error.issues);
      throw new ConfigError(
        'invalid_patch',
        `merged config is invalid at ${paths.join(', ')}`,
        paths,
      );
    }
    const changedKeys = (Object.keys(patch) as (keyof AppConfigPatch)[]).filter(
      (key) => patch[key] !== undefined,
    );
    return this.#persist(parsedConfig.data, changedKeys);
  }

  /**
   * Changes the course list, sources included, in one synchronous step: `change` sees the courses
   * as they are now. What it throws goes through and nothing is written.
   */
  updateCourses(change: (courses: readonly CourseConfig[]) => readonly CourseConfig[]): AppConfig {
    const parsed = AppConfig.safeParse({ ...this.config, courses: change(this.config.courses) });
    if (!parsed.success) {
      const paths = issuePaths(parsed.error.issues);
      throw new ConfigError('invalid_patch', `invalid courses at ${paths.join(', ')}`, paths);
    }
    return this.#persist(parsed.data, ['courses']);
  }

  /** Backup of a file with mistakes, atomic write, listeners. Courses are written in their new form. */
  #persist(config: AppConfig, changedKeys: readonly ConfigKey[]): AppConfig {
    const nextConfig = { ...config, courses: config.courses.map(migrateCourseConfig) };

    let backupPath: string | null = null;
    if (this.backupBeforeWrite && fileExists(this.filePath)) {
      try {
        backupPath = backupFile(this.filePath);
      } catch {
        this.logError('[config] failed to back up invalid config file before rewrite');
        throw new ConfigError(
          'write_failed',
          'failed to back up invalid config file before rewrite',
        );
      }
    }

    try {
      writeFileAtomically(this.filePath, `${JSON.stringify(nextConfig, null, 2)}\n`);
    } catch {
      this.logError('[config] failed to write config file atomically');
      throw new ConfigError('write_failed', 'failed to save config file');
    }

    this.config = nextConfig;
    this.loadError = null;
    this.backupBeforeWrite = false;
    if (backupPath !== null) this.lastBackupPath = backupPath;

    const redacted = redactConfigSecrets(nextConfig, this.systemLocale());
    const event: ConfigChangeEvent = { config: redacted, changedKeys, backupPath };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.logError(`[config] change listener error: ${errorSummary(error)}`);
      }
    }

    return nextConfig;
  }
}
