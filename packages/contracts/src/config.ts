// Application configuration contract (docs/SPEC.md, docs/QUESTIONS.md п.1, п.3, п.12, п.15, ADR 0001/0002/0009).
//
// Rules enforced here:
// - NO hardcoded Moodle URLs, subjects/courses, personal paths, profile dirs, or adapter entries.
//   `libraryPath`, `moodleUrl`, `providers`, and `dataSources.fredApiKey` have no concrete defaults;
//   `courses` defaults to `[]`.
// - Provider presets reuse `ProviderConfig`, `antigravityCommand`, `claudeCodeCommand`, and
//   `PROVIDER_SESSION_DEFAULTS` from `provider.ts`.
// - Secret-bearing fields (`SECRET_CONFIG_PATHS`, currently `dataSources.fredApiKey`) must be stored
//   outside the repo (OS keyring / external secret store) and MUST NEVER be logged or returned raw
//   to the renderer. Always call `redactConfigSecrets()` before logging or sending via IPC.
// - Renderer IPC (`config:update` / `config:get`) MUST NOT write or read provider `command`,
//   `args`, or `env` (prevents XSS -> RCE). Main builds commands exclusively via presets
//   (`buildAntigravityProviderConfig`, `buildClaudeCodeProviderConfig`).
// - No Node/DOM globals (`URL` etc.) so the package builds under `lib: ["ES2023"]` and `types: []`.
import { z } from 'zod';
import { HOTKEY_ACTIONS, hotkeysOverlap, parseHotkey } from './hotkey.js';
import { EntityId } from './ids.js';
import { CourseColor, CoursePlant, CourseSource } from './source.js';
import { EffectiveLanguages, Language, resolveLanguages } from './language.js';
import { PlanDeadlineKind } from './learning.js';
import { CourseId, IsoDate, SafeMaterialPath } from './mcp.js';
import {
  AbsolutePath,
  DEFAULT_SESSION_TIMEOUTS,
  McpTransport,
  PROVIDER_IDS,
  PROVIDER_SESSION_DEFAULTS,
  ProviderConfig,
  ProviderId,
  SessionTimeouts,
  ThoughtLevel,
  antigravityCommand,
  claudeCodeCommand,
} from './provider.js';
import type { AntigravityCommandOptions, ClaudeCodeCommandOptions } from './provider.js';

// ---------------------------------------------------------------------------
// Shared config atoms
// ---------------------------------------------------------------------------

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const HTTPS_URL_SCHEME_RE = /^https:\/\//i;
const URL_EMBEDDED_CREDS_RE = /^https:\/\/[^/?#]*@/i;
/** The address a browser would open: `https:///user:pass@host` hides its login from the raw text. */
const NormalizedUrl = z.url({ normalize: true });

function embedsCredentials(raw: string): boolean {
  const normalized = NormalizedUrl.safeParse(raw);
  return URL_EMBEDDED_CREDS_RE.test(raw) || URL_EMBEDDED_CREDS_RE.test(normalized.data ?? '');
}

/** Base URL of the student's Moodle instance (https only, no embedded credentials or fragments, no default). */
export const MoodleUrl = z
  .url()
  .max(2048)
  .refine((raw) => HTTPS_URL_SCHEME_RE.test(raw), 'moodleUrl must use https')
  .refine((raw) => !embedsCredentials(raw), 'moodleUrl must not embed credentials')
  .refine((raw) => !raw.includes('#'), 'moodleUrl must not contain a fragment')
  .describe(
    'Base HTTPS URL of the student Moodle instance (path allowed, no credentials or fragments, no default, never hardcoded).',
  );
export type MoodleUrl = z.infer<typeof MoodleUrl>;

/** Keyboard shortcut accelerator string (Electron syntax, e.g. `CommandOrControl+Enter`). */
export const HotkeyBinding = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((v) => !hasControlChar(v), 'hotkey must not contain control characters')
  .refine((v) => parseHotkey(v) !== null, 'expected a known key with Ctrl, Cmd or Alt')
  .describe(
    'Keyboard shortcut in Electron syntax (e.g. "CommandOrControl+Enter"): one key with Ctrl, Cmd or Alt, or a function key.',
  );
export type HotkeyBinding = z.infer<typeof HotkeyBinding>;

export const THEME_MODES = ['light', 'dark', 'system'] as const;
export const ThemeMode = z.enum(THEME_MODES);
export type ThemeMode = z.infer<typeof ThemeMode>;

// Look settings (CONTRACT-17, ADR 0021; QUESTIONS п.40). `ThemeMode` stays unchanged so exhaustive
// maps in `packages/ui` keep typechecking; `themeClock` opts into `themeSchedule`.
const CLOCK_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 24-hour local wall-clock time formatted as `"HH:MM"` (`00:00`–`23:59`). */
export const ClockTime = z
  .string()
  .regex(CLOCK_TIME_RE, 'expected 24-hour time in "HH:MM" format')
  .describe('24-hour local wall-clock time in "HH:MM" format.');
export type ClockTime = z.infer<typeof ClockTime>;

/** Local wall-clock schedule for switching between dark and light themes when `themeClock` is on. */
export const ThemeSchedule = z
  .strictObject({
    darkFrom: ClockTime.default('20:00'),
    lightFrom: ClockTime.default('07:00'),
  })
  .refine((s) => s.darkFrom !== s.lightFrom, 'darkFrom and lightFrom must differ')
  .describe('Local wall-clock times when dark and light themes start (must differ).');
export type ThemeSchedule = z.infer<typeof ThemeSchedule>;

export const DEFAULT_THEME_SCHEDULE: ThemeSchedule = ThemeSchedule.parse({});

/** Size of the app's text; the board has its own zoom. */
export const TEXT_SCALES = ['normal', 'large', 'xlarge'] as const;
export const TextScale = z.enum(TEXT_SCALES);
export type TextScale = z.infer<typeof TextScale>;

/** `reduced` and `full` win over the system setting. */
export const MOTION_PREFERENCES = ['system', 'reduced', 'full'] as const;
export const MotionPreference = z.enum(MOTION_PREFERENCES);
export type MotionPreference = z.infer<typeof MotionPreference>;

/**
 * Named student pen colours (QUESTIONS п.42); the hex values live in `@tutor/board`. `blue` is
 * `STUDENT_DEFAULT_STROKE_COLOR`; `black` shows as light on the dark board. A colour does not say
 * whose element it is: green is also the tutor's.
 */
export const PEN_COLORS = ['blue', 'black', 'red', 'green', 'orange', 'purple'] as const;
export const PenColor = z.enum(PEN_COLORS);
export type PenColor = z.infer<typeof PenColor>;

export const BACKDROPS = [
  'pet',
  'meadow',
  'forest',
  'mountains',
  'coast',
  'autumn',
  'snow',
] as const;
export const Backdrop = z.enum(BACKDROPS);
export type Backdrop = z.infer<typeof Backdrop>;

// ---------------------------------------------------------------------------
// Courses (QUESTIONS п.12: manual deadlines supplement Moodle dates)
// ---------------------------------------------------------------------------

/** Manually entered exam or assignment deadline used when Moodle has no date (QUESTIONS п.12). */
export const ManualDeadlineConfig = z.strictObject({
  id: EntityId,
  title: z.string().trim().min(1).max(200),
  kind: PlanDeadlineKind,
  dueDate: IsoDate,
});
export type ManualDeadlineConfig = z.infer<typeof ManualDeadlineConfig>;

const courseShape = {
  id: CourseId,
  title: z.string().trim().min(1).max(200),
  moodleCourseId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe('Old single Moodle link; read as a source (see courseSources).'),
  syllabusPath: SafeMaterialPath.optional(),
  manualDeadlines: z.array(ManualDeadlineConfig).max(100).default([]),
  color: CourseColor.optional(),
  plant: CoursePlant.optional(),
  archived: z.boolean().optional().describe('Hidden from the course list; data stays.'),
};

function checkUnique(
  items: readonly { id: string }[],
  what: string,
  field: string,
  ctx: z.RefinementCtx,
): void {
  const ids = new Set<string>();
  for (const [i, item] of items.entries()) {
    if (ids.has(item.id)) {
      ctx.addIssue({
        code: 'custom',
        message: `duplicate ${what} id "${item.id}"`,
        path: [field, i, 'id'],
      });
    }
    ids.add(item.id);
  }
}

/** Student-configured course entry (never hardcoded in source or defaults). */
export const CourseConfig = z
  .strictObject({ ...courseShape, sources: z.array(CourseSource).max(50).optional() })
  .superRefine((course, ctx) => {
    checkUnique(course.manualDeadlines, 'manual deadline', 'manualDeadlines', ctx);
    checkUnique(course.sources ?? [], 'source', 'sources', ctx);
  });
export type CourseConfig = z.infer<typeof CourseConfig>;

/**
 * A course without its sources, so without folder paths: what `config:get` returns. Courses change
 * through the `course:*` channels, sources through the `source:*` ones.
 */
export const PublicCourseConfig = z.strictObject(courseShape).superRefine((course, ctx) => {
  checkUnique(course.manualDeadlines, 'manual deadline', 'manualDeadlines', ctx);
});
export type PublicCourseConfig = z.infer<typeof PublicCourseConfig>;

/**
 * All sources of a course: the stored ones plus, for the old `moodleCourseId` field, a Moodle
 * source when the list has none. Read sources only through this function.
 */
export function courseSources(course: CourseConfig): CourseSource[] {
  const sources = [...(course.sources ?? [])];
  const { moodleCourseId } = course;
  if (moodleCourseId === undefined || sources.some((s) => s.kind === 'moodle')) return sources;
  let id = 'moodle';
  for (let n = 2; sources.some((s) => s.id === id); n++) id = `moodle-${n}`;
  return [{ id, kind: 'moodle', moodleCourseId, autosync: false }, ...sources];
}

/**
 * Moves `moodleCourseId` into `sources`. Main writes courses in this form, so that removing the
 * Moodle source later does not bring it back from the old field. Nothing else changes.
 */
export function migrateCourseConfig(course: CourseConfig): CourseConfig {
  const sources = courseSources(course);
  const { moodleCourseId: _, ...rest } = course;
  return sources.length > 0 ? { ...rest, sources } : rest;
}

// ---------------------------------------------------------------------------
// Providers map (reusing ProviderConfig and command presets from provider.ts)
// ---------------------------------------------------------------------------

/** Per-provider ACP configurations keyed by `ProviderId` (empty by default: no hardcoded paths). */
export const ProvidersConfig = z
  .strictObject({
    antigravity: ProviderConfig.optional(),
    'claude-code': ProviderConfig.optional(),
    codex: ProviderConfig.optional(),
  })
  .superRefine((providers, ctx) => {
    for (const id of PROVIDER_IDS) {
      const entry = providers[id];
      if (entry !== undefined && entry.id !== id) {
        ctx.addIssue({
          code: 'custom',
          message: `provider entry "${id}" must have id "${id}" (got "${entry.id}")`,
          path: [id, 'id'],
        });
      }
    }
  })
  .describe(
    'Per-provider ACP configurations keyed by provider id. Profile dirs and adapter entry paths must be supplied by config, never hardcoded.',
  );
export type ProvidersConfig = z.infer<typeof ProvidersConfig>;

/**
 * Builds an isolated `antigravity` `ProviderConfig` using `antigravityCommand` and
 * `PROVIDER_SESSION_DEFAULTS` from `provider.ts`. `profileDir` must come from user config.
 */
export function buildAntigravityProviderConfig(
  options: AntigravityCommandOptions & {
    thoughtLevel?: ThoughtLevel;
    timeouts?: SessionTimeouts;
    mcpTransport?: McpTransport;
  },
): ProviderConfig {
  const { thoughtLevel, timeouts, mcpTransport, ...cmdOptions } = options;
  const defaults = PROVIDER_SESSION_DEFAULTS.antigravity;
  return ProviderConfig.parse({
    id: 'antigravity',
    command: antigravityCommand(cmdOptions),
    thoughtLevel: thoughtLevel ?? 'low',
    timeouts: timeouts ?? DEFAULT_SESSION_TIMEOUTS,
    mcpTransport: mcpTransport ?? 'stdio',
    requiredMode: defaults.requiredMode,
    requireModeReport: defaults.requireModeReport,
  });
}

/**
 * Builds an isolated `claude-code` `ProviderConfig` using `claudeCodeCommand` and
 * `PROVIDER_SESSION_DEFAULTS` from `provider.ts`. `adapterEntry` must come from user config.
 */
export function buildClaudeCodeProviderConfig(
  options: ClaudeCodeCommandOptions & {
    thoughtLevel?: ThoughtLevel;
    timeouts?: SessionTimeouts;
    mcpTransport?: McpTransport;
  },
): ProviderConfig {
  const { thoughtLevel, timeouts, mcpTransport, ...cmdOptions } = options;
  const defaults = PROVIDER_SESSION_DEFAULTS['claude-code'];
  return ProviderConfig.parse({
    id: 'claude-code',
    command: claudeCodeCommand(cmdOptions),
    thoughtLevel: thoughtLevel ?? 'low',
    timeouts: timeouts ?? DEFAULT_SESSION_TIMEOUTS,
    mcpTransport: mcpTransport ?? 'stdio',
    requiredMode: defaults.requiredMode,
    requireModeReport: defaults.requireModeReport,
    ...(defaults.sessionMeta !== undefined ? { sessionMeta: defaults.sessionMeta } : {}),
  });
}

// ---------------------------------------------------------------------------
// Hotkeys (QUESTIONS п.15)
// ---------------------------------------------------------------------------

function hotkeysAreDistinct(hotkeys: {
  check: string;
  hint: string;
  toggleChat: string;
  undo: string;
}): boolean {
  return HOTKEY_ACTIONS.every((a, i) =>
    HOTKEY_ACTIONS.slice(i + 1).every((b) => !hotkeysOverlap(hotkeys[a], hotkeys[b])),
  );
}

/** Shortcuts of the app window, never system-wide (defaults from QUESTIONS п.15). */
export const HotkeysConfig = z
  .strictObject({
    check: HotkeyBinding.default('CommandOrControl+Enter'),
    hint: HotkeyBinding.default('CommandOrControl+H'),
    toggleChat: HotkeyBinding.default('CommandOrControl+\\'),
    undo: HotkeyBinding.default('CommandOrControl+Z'),
  })
  .refine(hotkeysAreDistinct, 'hotkeys must be distinct')
  .describe('Keyboard shortcuts (defaults from QUESTIONS п.15).');
export type HotkeysConfig = z.infer<typeof HotkeysConfig>;

export const DEFAULT_HOTKEYS: HotkeysConfig = HotkeysConfig.parse({});

// ---------------------------------------------------------------------------
// Board options (ADR 0001)
// ---------------------------------------------------------------------------

/** Board and Chromium/Electron platform compatibility settings (ADR 0001). */
export const BoardConfig = z
  .strictObject({
    x11Compat: z
      .boolean()
      .default(false)
      .describe(
        'On Linux, pass --ozone-platform=x11 (XWayland) as a pen compatibility fallback (ADR 0001).',
      ),
    waylandWindowDecorations: z
      .boolean()
      .default(true)
      .describe('On Linux Wayland, pass --enable-features=WaylandWindowDecorations (ADR 0001).'),
  })
  .describe('Board rendering and Electron platform compatibility options (ADR 0001).');
export type BoardConfig = z.infer<typeof BoardConfig>;

export const DEFAULT_BOARD_CONFIG: BoardConfig = BoardConfig.parse({});

// ---------------------------------------------------------------------------
// External tools (SHELL-04, ADR 0023)
// ---------------------------------------------------------------------------

/** Where to find external programs that are not in their usual place. */
export const ExternalToolsConfig = z
  .strictObject({
    ytDlpPath: AbsolutePath.optional(),
    libreOfficePath: AbsolutePath.optional(),
  })
  .describe(
    'Optional paths to external programs; they win over the search. Set only in the config file: main runs these programs, so the renderer can neither set nor read them.',
  );
export type ExternalToolsConfig = z.infer<typeof ExternalToolsConfig>;

// ---------------------------------------------------------------------------
// Data sources & secrets (QUESTIONS п.3)
// ---------------------------------------------------------------------------

/**
 * Secret-bearing optional FRED API key (QUESTIONS п.3).
 * Must be stored outside the repo (OS keyring / external secret store) and NEVER logged.
 */
export const FredApiKey = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .describe(
    'SECRET (store outside the repo, never log): optional FRED API key (QUESTIONS п.3). Without it, World Bank and NBU continue to work.',
  );
export type FredApiKey = z.infer<typeof FredApiKey>;

/** External data source configuration. Secret fields are stripped by `redactConfigSecrets()`. */
export const DataSourcesConfig = z
  .strictObject({
    fredApiKey: FredApiKey.optional(),
  })
  .describe(
    'External data source settings. Secret-bearing fields must be stored outside the repo.',
  );
export type DataSourcesConfig = z.infer<typeof DataSourcesConfig>;

/** Safe view of `DataSourcesConfig` for logs and renderer IPC (never contains raw secrets). */
export const RedactedDataSourcesConfig = z
  .strictObject({
    hasFredApiKey: z.boolean(),
  })
  .describe('Redacted data source settings exposing presence flags instead of secrets.');
export type RedactedDataSourcesConfig = z.infer<typeof RedactedDataSourcesConfig>;

/** Dotted paths of secret-bearing fields inside `AppConfig` (must be stored outside the repo). */
export const SECRET_CONFIG_PATHS = ['dataSources.fredApiKey'] as const;
export type SecretConfigPath = (typeof SECRET_CONFIG_PATHS)[number];

// ---------------------------------------------------------------------------
// Learning weights and FSRS thresholds (QUESTIONS п.1)
// ---------------------------------------------------------------------------

export const EvidenceWeightsConfig = z
  .strictObject({
    firstAttempt: z.number().min(0).max(100).default(25),
    hint: z.number().min(0).max(100).default(15),
    direction: z.number().min(0).max(100).default(8),
    solvedStep: z.number().min(0).max(100).default(3),
    wrong: z.number().min(-100).max(0).default(-15),
  })
  .describe('Understanding score deltas per evidence kind (QUESTIONS п.1).');
export type EvidenceWeightsConfig = z.infer<typeof EvidenceWeightsConfig>;

export const DEFAULT_EVIDENCE_WEIGHTS: EvidenceWeightsConfig = EvidenceWeightsConfig.parse({});

export const LearningConfig = z
  .strictObject({
    evidenceWeights: EvidenceWeightsConfig.default(DEFAULT_EVIDENCE_WEIGHTS),
    desiredRetention: z.number().min(0.5).max(0.99).default(0.9),
    fadingThreshold: z.number().min(0.1).max(0.99).default(0.85),
    masteredUnderstanding: z.number().min(0).max(100).default(80),
    propagationFailureStreak: z.int().min(1).max(20).default(3),
  })
  .refine(
    (l) => l.fadingThreshold <= l.desiredRetention,
    'fadingThreshold must be <= desiredRetention',
  )
  .describe('Mastery model weights and FSRS thresholds (QUESTIONS п.1).');
export type LearningConfig = z.infer<typeof LearningConfig>;

export const DEFAULT_LEARNING_CONFIG: LearningConfig = LearningConfig.parse({});

// ---------------------------------------------------------------------------
// Root AppConfig, defaults, redacted view, and update patch
// ---------------------------------------------------------------------------

/**
 * Root application configuration stored in Electron `userData` (with secrets in an external
 * secret store outside the repo). Defaults contain NO URLs, courses, or personal paths.
 */
export const AppConfig = z
  .strictObject({
    schemaVersion: z.literal(1).default(1),
    libraryPath: AbsolutePath.optional().describe(
      'Absolute path to the local course library root (no default; never hardcoded).',
    ),
    moodleUrl: MoodleUrl.optional(),
    courses: z.array(CourseConfig).max(50).default([]),
    provider: ProviderId.default('antigravity'),
    providers: ProvidersConfig.default({}),
    hotkeys: HotkeysConfig.default(DEFAULT_HOTKEYS),
    theme: ThemeMode.default('system'),
    themeClock: z
      .boolean()
      .default(false)
      .describe(
        'Follow themeSchedule by local clock time instead of theme (separate from ThemeMode so existing UI maps stay exhaustive).',
      ),
    themeSchedule: ThemeSchedule.default(DEFAULT_THEME_SCHEDULE),
    eveningSky: z
      .boolean()
      .default(true)
      .describe('Show evening sky tint in the landscape backdrop (QUESTIONS п.40).'),
    textScale: TextScale.default('normal'),
    motion: MotionPreference.default('system'),
    penColor: PenColor.default('blue').describe(
      'Named student pen colour; hex values belong to @tutor/board.',
    ),
    backdrop: Backdrop.default('pet'),
    appLanguage: Language.optional().describe(
      'Language of the interface (QUESTIONS п.37). Absent: not chosen, follows the system.',
    ),
    tutorLanguage: Language.optional().describe(
      'Language the tutor speaks (QUESTIONS п.37). Absent: not chosen, follows the app.',
    ),
    penless: z
      .boolean()
      .default(false)
      .describe(
        'Mode "without a pen" (QUESTIONS п.34): the tutor prefers number, direction and choice tasks.',
      ),
    board: BoardConfig.default(DEFAULT_BOARD_CONFIG),
    externalTools: ExternalToolsConfig.default({}),
    dataSources: DataSourcesConfig.default({}),
    learning: LearningConfig.default(DEFAULT_LEARNING_CONFIG),
  })
  .superRefine((cfg, ctx) => {
    const courseIds = new Set<string>();
    for (const [i, course] of cfg.courses.entries()) {
      if (courseIds.has(course.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate course id "${course.id}"`,
          path: ['courses', i, 'id'],
        });
      }
      courseIds.add(course.id);
    }
  })
  .describe(
    'Root application configuration schema (no concrete URLs, subjects, or personal paths).',
  );
export type AppConfig = z.infer<typeof AppConfig>;
export type AppConfigInput = z.input<typeof AppConfig>;

/** Default configuration parsed directly from `AppConfig` schema defaults. */
export const DEFAULT_APP_CONFIG: AppConfig = AppConfig.parse({});

/** Safe view of a configured `antigravity` provider (never exposes command, args, or env). */
export const RedactedAntigravityProviderConfig = z
  .strictObject({
    id: z.literal('antigravity'),
    configured: z.boolean(),
    profileDir: AbsolutePath.optional(),
    thoughtLevel: ThoughtLevel,
    timeouts: SessionTimeouts,
    mcpTransport: McpTransport,
  })
  .describe('Redacted antigravity provider configuration exposing only safe fields.');
export type RedactedAntigravityProviderConfig = z.infer<typeof RedactedAntigravityProviderConfig>;

/** Safe view of a configured `claude-code` provider (never exposes command, args, or env). */
export const RedactedClaudeCodeProviderConfig = z
  .strictObject({
    id: z.literal('claude-code'),
    configured: z.boolean(),
    adapterEntry: AbsolutePath.optional(),
    configDir: AbsolutePath.optional(),
    claudeExecutable: AbsolutePath.optional(),
    thoughtLevel: ThoughtLevel,
    timeouts: SessionTimeouts,
    mcpTransport: McpTransport,
  })
  .describe('Redacted claude-code provider configuration exposing only safe fields.');
export type RedactedClaudeCodeProviderConfig = z.infer<typeof RedactedClaudeCodeProviderConfig>;

/** Safe view of a configured `codex` provider (never exposes command, args, or env). */
export const RedactedCodexProviderConfig = z
  .strictObject({
    id: z.literal('codex'),
    configured: z.boolean(),
    thoughtLevel: ThoughtLevel,
    timeouts: SessionTimeouts,
    mcpTransport: McpTransport,
  })
  .describe('Redacted codex provider configuration exposing only safe fields.');
export type RedactedCodexProviderConfig = z.infer<typeof RedactedCodexProviderConfig>;

/** Safe view of `ProvidersConfig` for logs and renderer IPC (no command, args, or env). */
export const RedactedProvidersConfig = z
  .strictObject({
    antigravity: RedactedAntigravityProviderConfig.optional(),
    'claude-code': RedactedClaudeCodeProviderConfig.optional(),
    codex: RedactedCodexProviderConfig.optional(),
  })
  .describe('Redacted per-provider configuration without command, args, or env.');
export type RedactedProvidersConfig = z.infer<typeof RedactedProvidersConfig>;

function parseOptionalAbsolutePath(value: string | undefined): AbsolutePath | undefined {
  if (value === undefined) return undefined;
  const parsed = AbsolutePath.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function extractArgAfterFlag(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1 || index + 1 >= args.length) return undefined;
  return args[index + 1];
}

function redactProvidersConfig(providers: ProvidersConfig): RedactedProvidersConfig {
  const out: RedactedProvidersConfig = {};
  const agy = providers.antigravity;
  if (agy !== undefined) {
    const profileDir = parseOptionalAbsolutePath(
      extractArgAfterFlag(agy.command.args, '--gemini-dir'),
    );
    out.antigravity = {
      id: 'antigravity',
      configured: profileDir !== undefined,
      ...(profileDir !== undefined ? { profileDir } : {}),
      thoughtLevel: agy.thoughtLevel,
      timeouts: agy.timeouts,
      mcpTransport: agy.mcpTransport,
    };
  }
  const claude = providers['claude-code'];
  if (claude !== undefined) {
    const adapterEntry =
      claude.command.args.length === 1
        ? parseOptionalAbsolutePath(claude.command.args[0])
        : undefined;
    const configDir = parseOptionalAbsolutePath(claude.command.env?.CLAUDE_CONFIG_DIR);
    const claudeExecutable = parseOptionalAbsolutePath(claude.command.env?.CLAUDE_CODE_EXECUTABLE);
    out['claude-code'] = {
      id: 'claude-code',
      configured: adapterEntry !== undefined,
      ...(adapterEntry !== undefined ? { adapterEntry } : {}),
      ...(configDir !== undefined ? { configDir } : {}),
      ...(claudeExecutable !== undefined ? { claudeExecutable } : {}),
      thoughtLevel: claude.thoughtLevel,
      timeouts: claude.timeouts,
      mcpTransport: claude.mcpTransport,
    };
  }
  const codex = providers.codex;
  if (codex !== undefined) {
    out.codex = {
      id: 'codex',
      configured: true,
      thoughtLevel: codex.thoughtLevel,
      timeouts: codex.timeouts,
      mcpTransport: codex.mcpTransport,
    };
  }
  return out;
}

/**
 * Machine-readable reasons matching `ConfigLoadErrorCode` in `apps/desktop/src/main/config-store.ts`.
 * Excludes file paths, raw parser messages, and config content.
 */
export const CONFIG_LOAD_ERROR_REASONS = [
  'config_unreadable',
  'config_invalid_json',
  'config_invalid_schema',
] as const;
export const ConfigLoadErrorReason = z.enum(CONFIG_LOAD_ERROR_REASONS);
export type ConfigLoadErrorReason = z.infer<typeof ConfigLoadErrorReason>;

/**
 * Safe summary of a config load failure returned to renderer (defaults are in use).
 * Strict object: rejects extra keys such as `path`, `paths`, `message`, or config content.
 */
export const ConfigLoadErrorState = z
  .strictObject({
    reason: ConfigLoadErrorReason,
    backupWritten: z
      .boolean()
      .optional()
      .describe('Whether a backup of the invalid config file was written.'),
  })
  .describe(
    'Safe summary of a config load failure (defaults are in use). Contains no file paths, parser messages, or config content.',
  );
export type ConfigLoadErrorState = z.infer<typeof ConfigLoadErrorState>;

/** Safe view of `AppConfig` returned to renderer IPC and safe for logging (secrets and commands stripped). */
export const RedactedAppConfig = z
  .strictObject({
    schemaVersion: z.literal(1),
    libraryPath: AbsolutePath.optional(),
    moodleUrl: MoodleUrl.optional(),
    courses: z.array(PublicCourseConfig).max(50),
    provider: ProviderId,
    providers: RedactedProvidersConfig,
    hotkeys: HotkeysConfig,
    theme: ThemeMode,
    themeClock: z.boolean().optional().describe('Always sent by main; absent means false.'),
    themeSchedule: ThemeSchedule.optional().describe(
      'Always sent by main; absent means 20:00 dark / 07:00 light.',
    ),
    eveningSky: z.boolean().optional().describe('Always sent by main; absent means true.'),
    textScale: TextScale.optional().describe('Always sent by main; absent means "normal".'),
    motion: MotionPreference.optional().describe('Always sent by main; absent means "system".'),
    penColor: PenColor.optional().describe('Always sent by main; absent means "blue".'),
    backdrop: Backdrop.optional().describe('Always sent by main; absent means "pet".'),
    appLanguage: Language.optional().describe('The chosen one; absent when not chosen.'),
    tutorLanguage: Language.optional().describe('The chosen one; absent when not chosen.'),
    effectiveLanguages: EffectiveLanguages.optional().describe(
      'Languages in use, defaults applied. Always sent by main.',
    ),
    penless: z.boolean().optional().describe('Always sent by main; absent means false.'),
    board: BoardConfig,
    dataSources: RedactedDataSourcesConfig,
    learning: LearningConfig,
    loadError: ConfigLoadErrorState.optional().describe(
      'Present when the config file on disk could not be read or validated and defaults are in use.',
    ),
  })
  .describe(
    'Application configuration with secret-bearing fields and provider command/args/env stripped.',
  );
export type RedactedAppConfig = z.infer<typeof RedactedAppConfig>;

/**
 * Strips secret-bearing fields and provider command/args/env before logging or sending over IPC.
 * `systemLocale` gives the default of the app language; main always passes it.
 */
export function redactConfigSecrets(config: AppConfig, systemLocale?: string): RedactedAppConfig {
  return {
    schemaVersion: config.schemaVersion,
    ...(config.libraryPath !== undefined ? { libraryPath: config.libraryPath } : {}),
    ...(config.moodleUrl !== undefined ? { moodleUrl: config.moodleUrl } : {}),
    courses: config.courses.map(({ sources: _, ...course }) => course),
    provider: config.provider,
    providers: redactProvidersConfig(config.providers),
    hotkeys: config.hotkeys,
    theme: config.theme,
    themeClock: config.themeClock,
    themeSchedule: config.themeSchedule,
    eveningSky: config.eveningSky,
    textScale: config.textScale,
    motion: config.motion,
    penColor: config.penColor,
    backdrop: config.backdrop,
    ...(config.appLanguage !== undefined ? { appLanguage: config.appLanguage } : {}),
    ...(config.tutorLanguage !== undefined ? { tutorLanguage: config.tutorLanguage } : {}),
    effectiveLanguages: resolveLanguages(config, systemLocale),
    penless: config.penless,
    board: config.board,
    dataSources: {
      hasFredApiKey: config.dataSources.fredApiKey !== undefined,
    },
    learning: config.learning,
  };
}

// Explicit partial patch schemas (avoids zod 4 `.partial()` keeping `.default()` values inside).
const SessionTimeoutsPatch = z.strictObject({
  initializeMs: z.int().min(1_000).max(300_000).optional(),
  sessionNewMs: z.int().min(1_000).max(300_000).optional(),
  turnMs: z.int().min(5_000).max(900_000).optional(),
  cancelGraceMs: z.int().min(500).max(60_000).optional(),
});

/** Safe renderer-editable settings for `antigravity` (main builds commands via presets). */
export const AntigravityProviderPatch = z
  .strictObject({
    profileDir: AbsolutePath.optional().describe(
      'Absolute path to the isolated Antigravity profile directory (passed to antigravityCommand).',
    ),
    thoughtLevel: ThoughtLevel.optional(),
    timeouts: SessionTimeoutsPatch.optional(),
  })
  .describe(
    'Safe renderer-editable settings for antigravity. Main builds the command via buildAntigravityProviderConfig().',
  );
export type AntigravityProviderPatch = z.infer<typeof AntigravityProviderPatch>;

/** Safe renderer-editable settings for `claude-code` (main builds commands via presets). */
export const ClaudeCodeProviderPatch = z
  .strictObject({
    adapterEntry: AbsolutePath.optional().describe(
      'Absolute path to @agentclientprotocol/claude-agent-acp dist/index.js (passed to claudeCodeCommand).',
    ),
    configDir: AbsolutePath.nullable()
      .optional()
      .describe('Optional isolated CLAUDE_CONFIG_DIR path, or null to clear it.'),
    claudeExecutable: AbsolutePath.nullable()
      .optional()
      .describe('Optional CLAUDE_CODE_EXECUTABLE override path, or null to clear it.'),
    thoughtLevel: ThoughtLevel.optional(),
    timeouts: SessionTimeoutsPatch.optional(),
  })
  .describe(
    'Safe renderer-editable settings for claude-code. Main builds the command via buildClaudeCodeProviderConfig().',
  );
export type ClaudeCodeProviderPatch = z.infer<typeof ClaudeCodeProviderPatch>;

/** Safe renderer-editable settings for `codex` (smoke-only; no command/args/env). */
export const CodexProviderPatch = z
  .strictObject({
    thoughtLevel: ThoughtLevel.optional(),
    timeouts: SessionTimeoutsPatch.optional(),
  })
  .describe('Safe renderer-editable settings for codex (smoke-only).');
export type CodexProviderPatch = z.infer<typeof CodexProviderPatch>;

/**
 * Safe partial provider settings accepted from the renderer via `config:update`.
 * Intentionally excludes `command`, `args`, and `env` to prevent XSS -> RCE escalation:
 * main constructs commands exclusively via `buildAntigravityProviderConfig` /
 * `buildClaudeCodeProviderConfig`.
 */
export const ProvidersConfigPatch = z
  .strictObject({
    antigravity: AntigravityProviderPatch.optional(),
    'claude-code': ClaudeCodeProviderPatch.optional(),
    codex: CodexProviderPatch.optional(),
  })
  .describe(
    'Safe per-provider settings patch from renderer (no command, args, or env). Main builds commands from presets.',
  );
export type ProvidersConfigPatch = z.infer<typeof ProvidersConfigPatch>;

const ThemeSchedulePatch = z
  .strictObject({
    darkFrom: ClockTime.optional(),
    lightFrom: ClockTime.optional(),
  })
  .refine(
    (s) => s.darkFrom === undefined || s.lightFrom === undefined || s.darkFrom !== s.lightFrom,
    'darkFrom and lightFrom must differ',
  );

const HotkeysPatch = z.strictObject({
  check: HotkeyBinding.optional(),
  hint: HotkeyBinding.optional(),
  toggleChat: HotkeyBinding.optional(),
  undo: HotkeyBinding.optional(),
});

const BoardConfigPatch = z.strictObject({
  x11Compat: z.boolean().optional(),
  waylandWindowDecorations: z.boolean().optional(),
});

const DataSourcesPatch = z.strictObject({
  fredApiKey: FredApiKey.nullable()
    .optional()
    .describe('Set a new FRED API key (stored outside repo), or pass null to clear it.'),
});

const EvidenceWeightsPatch = z.strictObject({
  firstAttempt: z.number().min(0).max(100).optional(),
  hint: z.number().min(0).max(100).optional(),
  direction: z.number().min(0).max(100).optional(),
  solvedStep: z.number().min(0).max(100).optional(),
  wrong: z.number().min(-100).max(0).optional(),
});

const LearningConfigPatch = z.strictObject({
  evidenceWeights: EvidenceWeightsPatch.optional(),
  desiredRetention: z.number().min(0.5).max(0.99).optional(),
  fadingThreshold: z.number().min(0.1).max(0.99).optional(),
  masteredUnderstanding: z.number().min(0).max(100).optional(),
  propagationFailureStreak: z.int().min(1).max(20).optional(),
});

/**
 * Partial configuration update accepted by `config:update` IPC. `null` clears optional secrets/paths.
 * Courses are not here: they change only through `course:*` and `source:*`, so a stale copy of the
 * list cannot remove one.
 * Callers must merge the patch onto the current config (building provider commands strictly via
 * presets from `ProvidersConfigPatch`) and re-validate with `AppConfig.parse(...)` so cross-field
 * invariants (distinct hotkeys, `fadingThreshold <= desiredRetention`) always hold.
 */
export const AppConfigPatch = z
  .strictObject({
    libraryPath: AbsolutePath.nullable().optional(),
    moodleUrl: MoodleUrl.nullable().optional(),
    provider: ProviderId.optional(),
    providers: ProvidersConfigPatch.optional(),
    hotkeys: HotkeysPatch.optional(),
    theme: ThemeMode.optional(),
    themeClock: z.boolean().optional(),
    themeSchedule: ThemeSchedulePatch.optional(),
    eveningSky: z.boolean().optional(),
    textScale: TextScale.optional(),
    motion: MotionPreference.optional(),
    penColor: PenColor.optional(),
    backdrop: Backdrop.optional(),
    appLanguage: Language.nullable().optional().describe('null: back to "not chosen".'),
    tutorLanguage: Language.nullable().optional().describe('null: back to "not chosen".'),
    penless: z.boolean().optional(),
    board: BoardConfigPatch.optional(),
    dataSources: DataSourcesPatch.optional(),
    learning: LearningConfigPatch.optional(),
  })
  .describe('Partial update patch for application configuration.');
export type AppConfigPatch = z.infer<typeof AppConfigPatch>;
