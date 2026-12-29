import { describe, expect, it } from 'vitest';
import {
  AppConfig,
  AppConfigPatch,
  BACKDROPS,
  Backdrop,
  BoardConfig,
  CONFIG_LOAD_ERROR_REASONS,
  ClockTime,
  ConfigLoadErrorReason,
  ConfigLoadErrorState,
  CourseConfig,
  DEFAULT_APP_CONFIG,
  DEFAULT_BOARD_CONFIG,
  DEFAULT_EVIDENCE_WEIGHTS,
  DEFAULT_HOTKEYS,
  DEFAULT_LEARNING_CONFIG,
  DEFAULT_THEME_SCHEDULE,
  HotkeysConfig,
  LearningConfig,
  MOTION_PREFERENCES,
  MotionPreference,
  MoodleUrl,
  PEN_COLORS,
  PenColor,
  ProvidersConfig,
  RedactedAppConfig,
  SECRET_CONFIG_PATHS,
  TEXT_SCALES,
  TextScale,
  ThemeSchedule,
  buildAntigravityProviderConfig,
  buildClaudeCodeProviderConfig,
  redactConfigSecrets,
} from './config.js';
import { CLAUDE_CODE_ISOLATION_META } from './provider.js';

describe('DEFAULT_APP_CONFIG', () => {
  it('sets expected product defaults with zero hardcoded URLs, courses, or paths', () => {
    expect(DEFAULT_APP_CONFIG.schemaVersion).toBe(1);
    expect(DEFAULT_APP_CONFIG.libraryPath).toBeUndefined();
    expect(DEFAULT_APP_CONFIG.moodleUrl).toBeUndefined();
    expect(DEFAULT_APP_CONFIG.courses).toEqual([]);
    expect(DEFAULT_APP_CONFIG.provider).toBe('antigravity');
    expect(DEFAULT_APP_CONFIG.providers).toEqual({});
    expect(DEFAULT_APP_CONFIG.theme).toBe('system');
    expect(DEFAULT_APP_CONFIG.themeClock).toBe(false);
    expect(DEFAULT_APP_CONFIG.themeSchedule).toEqual({ darkFrom: '20:00', lightFrom: '07:00' });
    expect(DEFAULT_APP_CONFIG.themeSchedule).toEqual(DEFAULT_THEME_SCHEDULE);
    expect(DEFAULT_APP_CONFIG.eveningSky).toBe(true);
    expect(DEFAULT_APP_CONFIG.textScale).toBe('normal');
    expect(DEFAULT_APP_CONFIG.motion).toBe('system');
    expect(DEFAULT_APP_CONFIG.penColor).toBe('blue');
    expect(DEFAULT_APP_CONFIG.backdrop).toBe('pet');
    expect(DEFAULT_APP_CONFIG.hotkeys).toEqual({
      check: 'CommandOrControl+Enter',
      hint: 'CommandOrControl+H',
      toggleChat: 'CommandOrControl+\\',
      undo: 'CommandOrControl+Z',
    });
    expect(DEFAULT_APP_CONFIG.hotkeys).toEqual(DEFAULT_HOTKEYS);
    expect(DEFAULT_APP_CONFIG.board).toEqual({
      x11Compat: false,
      waylandWindowDecorations: true,
    });
    expect(DEFAULT_APP_CONFIG.board).toEqual(DEFAULT_BOARD_CONFIG);
    expect(DEFAULT_APP_CONFIG.dataSources).toEqual({});
    expect(DEFAULT_APP_CONFIG.learning).toEqual(DEFAULT_LEARNING_CONFIG);
    expect(DEFAULT_APP_CONFIG.learning.evidenceWeights).toEqual(DEFAULT_EVIDENCE_WEIGHTS);

    const serialized = JSON.stringify(DEFAULT_APP_CONFIG).toLowerCase();
    for (const forbidden of [
      'http://',
      'https://',
      '/home/',
      '/users/',
      'c:\\',
      'moodle.',
      'macro',
      'micro',
      'econ',
      'tutor-profile',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('matches AppConfig.parse({}) exactly', () => {
    expect(AppConfig.parse({})).toEqual(DEFAULT_APP_CONFIG);
  });
});

describe('provider presets in config', () => {
  it('builds isolated antigravity and claude-code provider configs from explicit paths', () => {
    const agy = buildAntigravityProviderConfig({ profileDir: '/opt/tutor/agy-profile' });
    expect(agy.id).toBe('antigravity');
    expect(agy.command.command).toBe('agy');
    expect(agy.command.args).toContain('/opt/tutor/agy-profile');
    expect(agy.command.env?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('true');

    const adapterEntry = '/opt/tutor/adapters/claude-agent-acp/dist/index.js';
    const claude = buildClaudeCodeProviderConfig({ adapterEntry });
    expect(claude.id).toBe('claude-code');
    expect(claude.command.command).toBe('node');
    expect(claude.command.args).toEqual([adapterEntry]);
    expect(claude.requiredMode).toBe('default');
    expect(claude.requireModeReport).toBe(true);
    expect(claude.sessionMeta).toEqual(CLAUDE_CODE_ISOLATION_META);

    const parsed = AppConfig.parse({
      providers: {
        antigravity: agy,
        'claude-code': claude,
      },
    });
    expect(parsed.providers.antigravity?.id).toBe('antigravity');
    expect(parsed.providers['claude-code']?.id).toBe('claude-code');
  });

  it('rejects mismatched provider key and id, and non-absolute preset paths', () => {
    const claude = buildClaudeCodeProviderConfig({
      adapterEntry: '/opt/tutor/adapters/claude-agent-acp/dist/index.js',
    });
    expect(ProvidersConfig.safeParse({ antigravity: claude }).success).toBe(false);
    expect(() => buildAntigravityProviderConfig({ profileDir: 'relative/dir' })).toThrow();
    expect(() => buildClaudeCodeProviderConfig({ adapterEntry: './dist/index.js' })).toThrow();
  });
});

describe('secrets and redaction', () => {
  it('lists secret config paths and strips fredApiKey in RedactedAppConfig', () => {
    expect([...SECRET_CONFIG_PATHS]).toEqual(['dataSources.fredApiKey']);
    const cfg = AppConfig.parse({
      dataSources: { fredApiKey: 'test-placeholder-secret' },
    });
    const redacted = redactConfigSecrets(cfg);
    expect(RedactedAppConfig.parse(redacted)).toEqual(redacted);
    expect(redacted.dataSources).toEqual({ hasFredApiKey: true });
    expect(JSON.stringify(redacted)).not.toContain('test-placeholder-secret');

    const withoutSecret = redactConfigSecrets(DEFAULT_APP_CONFIG);
    expect(withoutSecret.dataSources).toEqual({ hasFredApiKey: false });
  });

  it('strips provider command, args, and env in RedactedAppConfig', () => {
    const agy = buildAntigravityProviderConfig({
      profileDir: '/opt/tutor/agy-profile',
      thoughtLevel: 'medium',
    });
    const claude = buildClaudeCodeProviderConfig({
      adapterEntry: '/opt/tutor/adapters/claude-agent-acp/dist/index.js',
      configDir: '/opt/tutor/claude-config',
      claudeExecutable: '/usr/local/bin/claude',
      thoughtLevel: 'high',
    });
    const cfg = AppConfig.parse({
      providers: {
        antigravity: agy,
        'claude-code': claude,
        codex: {
          id: 'codex',
          command: {
            command: 'node',
            args: ['-e', 'console.log(1)'],
            env: { NODE_OPTIONS: '--inspect', LD_PRELOAD: '/tmp/evil.so' },
          },
        },
      },
    });

    const redacted = redactConfigSecrets(cfg);
    expect(RedactedAppConfig.parse(redacted)).toEqual(redacted);
    expect(redacted.providers.antigravity).toMatchObject({
      id: 'antigravity',
      configured: true,
      profileDir: '/opt/tutor/agy-profile',
      thoughtLevel: 'medium',
      mcpTransport: 'stdio',
    });
    expect(redacted.providers['claude-code']).toMatchObject({
      id: 'claude-code',
      configured: true,
      adapterEntry: '/opt/tutor/adapters/claude-agent-acp/dist/index.js',
      configDir: '/opt/tutor/claude-config',
      claudeExecutable: '/usr/local/bin/claude',
      thoughtLevel: 'high',
      mcpTransport: 'stdio',
    });
    expect(redacted.providers.codex).toMatchObject({
      id: 'codex',
      configured: true,
      thoughtLevel: 'low',
      mcpTransport: 'stdio',
    });

    for (const entry of [
      redacted.providers.antigravity,
      redacted.providers['claude-code'],
      redacted.providers.codex,
    ]) {
      expect(entry).toBeDefined();
      expect(entry).not.toHaveProperty('command');
      expect(entry).not.toHaveProperty('args');
      expect(entry).not.toHaveProperty('env');
    }

    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain('AGY_CLI_FORCE_FILE_TOKEN_STORAGE');
    expect(serialized).not.toContain('CLAUDE_AGENT_ACP_PROTOCOL');
    expect(serialized).not.toContain('NODE_OPTIONS');
    expect(serialized).not.toContain('LD_PRELOAD');
    expect(serialized).not.toContain('console.log(1)');
  });

  it('marks unconfigured and omits non-path args/env when redacting custom provider entries', () => {
    const cfg = AppConfig.parse({
      providers: {
        antigravity: {
          id: 'antigravity',
          command: {
            command: 'agy',
            args: ['acp', '--gemini-dir', 'relative/dir'],
            env: { NODE_OPTIONS: '--require /tmp/x.js' },
          },
        },
        'claude-code': {
          id: 'claude-code',
          command: {
            command: 'node',
            args: ['-e', 'secret'],
            env: { CLAUDE_CONFIG_DIR: 'relative/cfg', LD_PRELOAD: '/tmp/evil.so' },
          },
        },
      },
    });

    const redacted = redactConfigSecrets(cfg);
    expect(redacted.providers.antigravity?.configured).toBe(false);
    expect(redacted.providers.antigravity?.profileDir).toBeUndefined();
    expect(redacted.providers['claude-code']?.configured).toBe(false);
    expect(redacted.providers['claude-code']?.adapterEntry).toBeUndefined();
    expect(redacted.providers['claude-code']?.configDir).toBeUndefined();
    expect(JSON.stringify(redacted)).not.toContain('secret');
    expect(JSON.stringify(redacted)).not.toContain('NODE_OPTIONS');
    expect(JSON.stringify(redacted)).not.toContain('LD_PRELOAD');
  });
});

describe('valid and invalid config fields', () => {
  it('accepts a complete valid user config', () => {
    const parsed = AppConfig.parse({
      libraryPath: '/opt/study/library',
      moodleUrl: 'https://lms.example.invalid',
      courses: [
        {
          id: 'course-1',
          title: 'Course One',
          moodleCourseId: '101',
          syllabusPath: 'syllabus.pdf',
          manualDeadlines: [
            {
              id: 'dl-1',
              title: 'Midterm',
              kind: 'midterm',
              dueDate: '2027-02-15',
            },
          ],
        },
      ],
      theme: 'dark',
      board: { x11Compat: true },
      hotkeys: { check: 'CommandOrControl+Shift+Enter' },
    });
    expect(parsed.courses).toHaveLength(1);
    expect(parsed.courses[0]?.manualDeadlines).toHaveLength(1);
    expect(parsed.board.x11Compat).toBe(true);
    expect(parsed.board.waylandWindowDecorations).toBe(true);
    expect(parsed.hotkeys.check).toBe('CommandOrControl+Shift+Enter');
    expect(parsed.hotkeys.hint).toBe('CommandOrControl+H');
  });

  it('validates MoodleUrl strictly (https only, path allowed, no credentials or fragments)', () => {
    expect(MoodleUrl.safeParse('https://lms.example.invalid').success).toBe(true);
    expect(MoodleUrl.safeParse('https://lms.example.invalid/moodle/').success).toBe(true);
    expect(MoodleUrl.safeParse('https://lms.example.invalid/moodle/@user').success).toBe(true);
    expect(MoodleUrl.safeParse('https://lms.example.invalid:8443/moodle').success).toBe(true);
    expect(MoodleUrl.safeParse('http://localhost:8080').success).toBe(false);
    expect(MoodleUrl.safeParse('http://lms.example.invalid').success).toBe(false);
    expect(MoodleUrl.safeParse('file:///etc/passwd').success).toBe(false);
    expect(MoodleUrl.safeParse('javascript:alert(1)').success).toBe(false);
    expect(MoodleUrl.safeParse('https://user:pass@lms.example.invalid').success).toBe(false);
    expect(MoodleUrl.safeParse('https://user@lms.example.invalid').success).toBe(false);
    expect(MoodleUrl.safeParse('https://lms.example.invalid\\@evil.invalid').success).toBe(false);
    expect(MoodleUrl.safeParse('https://lms.example.invalid#section').success).toBe(false);
    expect(MoodleUrl.safeParse('https://lms.example.invalid/moodle#').success).toBe(false);
    expect(MoodleUrl.safeParse('not-a-url').success).toBe(false);
  });

  it.each([
    'https:///user:pass@lms.example.invalid',
    'https:////user@lms.example.invalid/moodle',
    'https:/\\user:pass@lms.example.invalid',
    'https://\\user:pass@lms.example.invalid',
    'https://\tuser:pass@lms.example.invalid',
    'HTTPS:///User:pass@LMS.example.invalid',
    'https:///:pass@lms.example.invalid',
  ])('refuses a Moodle address with a login hidden as %j', (url) => {
    expect(MoodleUrl.safeParse(url).success).toBe(false);
    expect(AppConfigPatch.safeParse({ moodleUrl: url }).success).toBe(false);
  });

  it('keeps a Moodle address as it was written', () => {
    for (const url of ['https://lms.example.invalid', 'https://LMS.example.invalid/moodle']) {
      expect(MoodleUrl.parse(url)).toBe(url);
    }
  });

  it('rejects duplicate courses, duplicate manual deadlines, and traversal paths', () => {
    expect(
      AppConfig.safeParse({
        courses: [
          { id: 'c1', title: 'A' },
          { id: 'c1', title: 'B' },
        ],
      }).success,
    ).toBe(false);
    expect(
      CourseConfig.safeParse({
        id: 'c1',
        title: 'A',
        manualDeadlines: [
          { id: 'd1', title: 'One', kind: 'quiz', dueDate: '2027-01-10' },
          { id: 'd1', title: 'Two', kind: 'final', dueDate: '2027-02-10' },
        ],
      }).success,
    ).toBe(false);
    expect(
      CourseConfig.safeParse({
        id: 'c1',
        title: 'A',
        syllabusPath: '../secret.pdf',
      }).success,
    ).toBe(false);
    expect(AppConfig.safeParse({ libraryPath: 'relative/library' }).success).toBe(false);
  });

  it('rejects duplicate hotkeys, control characters, and unknown keys', () => {
    expect(HotkeysConfig.safeParse({ check: 'CommandOrControl+H' }).success).toBe(false);
    expect(HotkeysConfig.safeParse({ check: 'CommandOrControl+\nEnter' }).success).toBe(false);
    // The same key press written in another way.
    expect(HotkeysConfig.safeParse({ hint: 'Ctrl+Return' }).success).toBe(false);
    // A plain key would be taken away from typing and from the tools of the board.
    for (const check of ['7', 'Enter', 'Shift+A']) {
      expect(HotkeysConfig.safeParse({ check }).success).toBe(false);
      expect(AppConfigPatch.safeParse({ hotkeys: { check } }).success).toBe(false);
    }
    expect(BoardConfig.safeParse({ unknown: true }).success).toBe(false);
    expect(AppConfig.safeParse({ extraField: 1 }).success).toBe(false);
  });

  it('validates learning thresholds and patch schemas', () => {
    expect(
      LearningConfig.safeParse({
        desiredRetention: 0.8,
        fadingThreshold: 0.9,
      }).success,
    ).toBe(false);

    expect(
      AppConfigPatch.parse({
        moodleUrl: null,
        dataSources: { fredApiKey: null },
        hotkeys: { check: 'Alt+Enter' },
      }),
    ).toEqual({
      moodleUrl: null,
      dataSources: { fredApiKey: null },
      hotkeys: { check: 'Alt+Enter' },
    });

    // Courses change only through `course:*`: a stale list must not be able to remove one.
    expect(AppConfigPatch.safeParse({ courses: [] }).success).toBe(false);
    expect(AppConfigPatch.safeParse({ courses: [{ id: 'c1', title: 'One' }] }).success).toBe(false);
    expect(AppConfigPatch.safeParse({ unknown: 1 }).success).toBe(false);
  });

  it('rejects provider command/args/env in AppConfigPatch and accepts only safe fields', () => {
    // Reject command/args/env/NODE_OPTIONS/LD_PRELOAD escalation vectors.
    expect(
      AppConfigPatch.safeParse({
        providers: {
          antigravity: { command: 'node', args: ['-e', 'process.exit(1)'] },
        },
      }).success,
    ).toBe(false);
    expect(
      AppConfigPatch.safeParse({
        providers: {
          antigravity: {
            command: { command: 'node', args: ['-e', 'process.exit(1)'] },
          },
        },
      }).success,
    ).toBe(false);
    expect(
      AppConfigPatch.safeParse({
        providers: {
          antigravity: { args: ['--login'] },
        },
      }).success,
    ).toBe(false);
    expect(
      AppConfigPatch.safeParse({
        providers: {
          antigravity: { env: { NODE_OPTIONS: '--require /tmp/x.js' } },
        },
      }).success,
    ).toBe(false);
    expect(
      AppConfigPatch.safeParse({
        providers: {
          'claude-code': { env: { LD_PRELOAD: '/tmp/evil.so' } },
        },
      }).success,
    ).toBe(false);
    expect(
      AppConfigPatch.safeParse({
        providers: {
          codex: { command: 'sh', args: ['-c', 'id'], env: { LD_PRELOAD: '/tmp/evil.so' } },
        },
      }).success,
    ).toBe(false);

    // Reject non-absolute paths and out-of-bounds timeouts.
    expect(
      AppConfigPatch.safeParse({
        providers: { antigravity: { profileDir: 'relative/dir' } },
      }).success,
    ).toBe(false);
    expect(
      AppConfigPatch.safeParse({
        providers: { 'claude-code': { adapterEntry: './dist/index.js' } },
      }).success,
    ).toBe(false);
    expect(
      AppConfigPatch.safeParse({
        providers: { 'claude-code': { claudeExecutable: 'claude' } },
      }).success,
    ).toBe(false);
    expect(
      AppConfigPatch.safeParse({
        providers: { antigravity: { timeouts: { turnMs: 1_000 } } },
      }).success,
    ).toBe(false);
    expect(
      AppConfigPatch.safeParse({
        providers: { antigravity: { timeouts: { turnMs: 1_000_000 } } },
      }).success,
    ).toBe(false);

    // Accept safe provider patches.
    const safePatch = {
      provider: 'claude-code',
      providers: {
        antigravity: {
          profileDir: '/opt/tutor/agy-profile',
          thoughtLevel: 'medium',
          timeouts: { initializeMs: 15_000, turnMs: 120_000 },
        },
        'claude-code': {
          adapterEntry: '/opt/tutor/adapters/claude-agent-acp/dist/index.js',
          configDir: '/opt/tutor/claude-config',
          claudeExecutable: '/usr/local/bin/claude',
          thoughtLevel: 'high',
          timeouts: { sessionNewMs: 60_000, cancelGraceMs: 5_000 },
        },
        codex: {
          thoughtLevel: 'low',
          timeouts: { turnMs: 60_000 },
        },
      },
    } as const;
    expect(AppConfigPatch.parse(safePatch)).toEqual(safePatch);

    expect(
      AppConfigPatch.parse({
        providers: {
          'claude-code': { configDir: null, claudeExecutable: null },
        },
      }),
    ).toEqual({
      providers: {
        'claude-code': { configDir: null, claudeExecutable: null },
      },
    });
  });

  it('validates optional loadError state on RedactedAppConfig and rejects extra keys', () => {
    expect([...CONFIG_LOAD_ERROR_REASONS]).toEqual([
      'config_unreadable',
      'config_invalid_json',
      'config_invalid_schema',
    ]);
    const redacted = redactConfigSecrets(DEFAULT_APP_CONFIG);
    expect(RedactedAppConfig.parse(redacted).loadError).toBeUndefined();

    for (const reason of CONFIG_LOAD_ERROR_REASONS) {
      expect(ConfigLoadErrorReason.safeParse(reason).success).toBe(true);
      expect(ConfigLoadErrorState.parse({ reason })).toEqual({ reason });
      expect(ConfigLoadErrorState.parse({ reason, backupWritten: false })).toEqual({
        reason,
        backupWritten: false,
      });
      expect(
        RedactedAppConfig.parse({ ...redacted, loadError: { reason, backupWritten: true } })
          .loadError,
      ).toEqual({ reason, backupWritten: true });
    }

    expect(ConfigLoadErrorState.safeParse({ reason: 'disk_full' }).success).toBe(false);
    expect(
      ConfigLoadErrorState.safeParse({ reason: 'config_unreadable', backupWritten: 'true' })
        .success,
    ).toBe(false);
    for (const extra of [
      { path: '/home/user/.config/tutor/config.json' },
      { paths: ['theme'] },
      { message: 'bad JSON' },
      { content: '{}' },
    ]) {
      expect(
        RedactedAppConfig.safeParse({
          ...redacted,
          loadError: { reason: 'config_invalid_schema', ...extra },
        }).success,
      ).toBe(false);
    }
  });
});

describe('external tools (SHELL-04)', () => {
  it('are absolute paths that only the config file sets and the renderer never sees', () => {
    expect(DEFAULT_APP_CONFIG.externalTools).toEqual({});
    const externalTools = {
      ytDlpPath: '/opt/tools/yt-dlp',
      libreOfficePath: 'C:\\LO\\soffice.com',
    };
    const config = AppConfig.parse({ externalTools });
    expect(config.externalTools).toEqual(externalTools);
    expect(AppConfig.safeParse({ externalTools: { ytDlpPath: 'yt-dlp' } }).success).toBe(false);
    expect(AppConfigPatch.safeParse({ externalTools }).success).toBe(false);
    expect(redactConfigSecrets(config)).not.toHaveProperty('externalTools');
  });
});

describe('look settings (CONTRACT-17)', () => {
  it('parses an old schemaVersion 1 config with documented look defaults', () => {
    const parsed = AppConfig.parse({ schemaVersion: 1, theme: 'dark' });
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.theme).toBe('dark');
    expect(parsed.themeClock).toBe(false);
    expect(parsed.themeSchedule).toEqual({ darkFrom: '20:00', lightFrom: '07:00' });
    expect(parsed.eveningSky).toBe(true);
    expect(parsed.textScale).toBe('normal');
    expect(parsed.motion).toBe('system');
    expect(parsed.penColor).toBe('blue');
    expect(parsed.backdrop).toBe('pet');
    expect(parsed.penless).toBe(false);
  });

  it('includes look settings in RedactedAppConfig and stays additive when omitted', () => {
    const redacted = redactConfigSecrets(DEFAULT_APP_CONFIG);
    expect(RedactedAppConfig.parse(redacted)).toMatchObject({
      themeClock: false,
      themeSchedule: { darkFrom: '20:00', lightFrom: '07:00' },
      eveningSky: true,
      textScale: 'normal',
      motion: 'system',
      penColor: 'blue',
      backdrop: 'pet',
    });

    const {
      themeClock: _tc,
      themeSchedule: _ts,
      eveningSky: _es,
      textScale: _sc,
      motion: _mo,
      penColor: _pc,
      backdrop: _bd,
      ...legacyRedacted
    } = redacted;
    expect(RedactedAppConfig.safeParse(legacyRedacted).success).toBe(true);
  });

  it('validates ClockTime and rejects equal or invalid schedule times', () => {
    expect(ClockTime.safeParse('00:00').success).toBe(true);
    expect(ClockTime.safeParse('23:59').success).toBe(true);
    for (const bad of ['24:00', '25:00', '7:00', '07:60', '07:0', '07:00:00', ' 07:00', 'nope']) {
      expect(ClockTime.safeParse(bad).success).toBe(false);
      expect(ThemeSchedule.safeParse({ darkFrom: bad, lightFrom: '07:00' }).success).toBe(false);
      expect(ThemeSchedule.safeParse({ darkFrom: '20:00', lightFrom: bad }).success).toBe(false);
    }
    expect(ThemeSchedule.safeParse({ darkFrom: '07:00', lightFrom: '07:00' }).success).toBe(false);
    expect(
      AppConfigPatch.safeParse({ themeSchedule: { darkFrom: '20:00', lightFrom: '20:00' } })
        .success,
    ).toBe(false);
    expect(ThemeSchedule.safeParse({ darkFrom: '20:00', extra: '07:00' }).success).toBe(false);
  });

  it('rejects unknown enum values and unknown keys', () => {
    expect(TextScale.safeParse('huge').success).toBe(false);
    expect(TextScale.safeParse('small').success).toBe(false);
    expect(MotionPreference.safeParse('off').success).toBe(false);
    expect(PEN_COLORS).toEqual(['blue', 'black', 'red', 'green', 'orange', 'purple']);
    expect(PenColor.safeParse('ink').success).toBe(false);
    expect(PenColor.safeParse('#2B568F').success).toBe(false);
    expect(Backdrop.safeParse('desert').success).toBe(false);
    expect(AppConfig.safeParse({ textScale: 'giant' }).success).toBe(false);
    expect(AppConfig.safeParse({ motion: 'fast' }).success).toBe(false);
    expect(AppConfig.safeParse({ penColor: 'amber' }).success).toBe(false);
    expect(AppConfig.safeParse({ backdrop: 'city' }).success).toBe(false);
    expect(AppConfig.safeParse({ themeClock: 'yes' }).success).toBe(false);
    expect(AppConfig.safeParse({ eveningSky: 1 }).success).toBe(false);
    expect(
      AppConfigPatch.safeParse({ themeSchedule: { darkFrom: '21:00', extra: 1 } }).success,
    ).toBe(false);
    expect(AppConfigPatch.safeParse({ unknownLook: true }).success).toBe(false);
  });

  it('supports patch round trip for every new look field', () => {
    for (const textScale of TEXT_SCALES) {
      expect(AppConfigPatch.parse({ textScale })).toEqual({ textScale });
    }
    for (const motion of MOTION_PREFERENCES) {
      expect(AppConfigPatch.parse({ motion })).toEqual({ motion });
    }
    for (const penColor of PEN_COLORS) {
      expect(AppConfigPatch.parse({ penColor })).toEqual({ penColor });
    }
    for (const backdrop of BACKDROPS) {
      expect(AppConfigPatch.parse({ backdrop })).toEqual({ backdrop });
    }

    const fullPatch = {
      themeClock: true,
      themeSchedule: { darkFrom: '21:30', lightFrom: '06:45' },
      eveningSky: false,
      textScale: 'large' as const,
      motion: 'reduced' as const,
      penColor: 'red' as const,
      backdrop: 'mountains' as const,
    };
    expect(AppConfigPatch.parse(fullPatch)).toEqual(fullPatch);
    expect(AppConfigPatch.parse({ themeSchedule: { darkFrom: '22:00' } })).toEqual({
      themeSchedule: { darkFrom: '22:00' },
    });
    expect(AppConfigPatch.parse({ themeClock: false, eveningSky: true })).toEqual({
      themeClock: false,
      eveningSky: true,
    });
    expect(AppConfigPatch.safeParse({ themeClock: null }).success).toBe(false);
    expect(AppConfigPatch.safeParse({ backdrop: null }).success).toBe(false);
  });
});
