// Which external programs are on this computer (SHELL-04, ADR 0023). Runs only when the UI asks:
// nothing here happens at start, and no other part of the app waits for it.
//
// - No shell, no network, no model. Agent CLIs and LibreOffice are only looked for; the one program
//   that is started is `yt-dlp --version`, with a time limit and without the user's yt-dlp config.
// - A path from the app config wins over the search and is never replaced by a found program.
// - Paths stay in main: the status carries codes only, and so does the log.
import { spawn } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { posix, win32 } from 'node:path';
import {
  agentEnv,
  detectCli,
  isWindowsShim,
  normalizeParentEnv,
  resolveExecutable,
  type DetectFs,
} from '@tutor/agent-bridge';
import {
  EXTERNAL_TOOL_IDS,
  ExternalToolStatus,
  isAbsolutePath,
  type AppConfig,
  type ExternalToolId,
  type ExternalToolProblem,
  type ProviderId,
  type ToolsStatusResponse,
} from '@tutor/contracts';
import { errorSummary, type FileLogger } from './logger.js';

/** A one-file build of yt-dlp unpacks itself first, which takes seconds on a slow disk. */
export const DEFAULT_TOOL_TIMEOUT_MS = 8_000;
const MAX_OUTPUT_CHARS = 4_096;

const PROGRAM_NAMES: Readonly<Record<ExternalToolId, readonly string[]>> = {
  'yt-dlp': ['yt-dlp'],
  libreoffice: ['soffice', 'libreoffice'],
  antigravity: ['agy'],
  'claude-code': ['claude'],
  codex: ['codex'],
};

type Env = Readonly<Record<string, string | undefined>>;
type ToolsConfig = Pick<AppConfig, 'providers' | 'externalTools'>;

export type ExternalToolsOptions = {
  readonly getConfig: () => ToolsConfig;
  readonly logger: Pick<FileLogger, 'info' | 'error'>;
  readonly env?: Env;
  readonly platform?: NodeJS.Platform;
  readonly home?: string;
  readonly fs?: DetectFs;
  readonly timeoutMs?: number;
};

type RunOutcome = { readonly output: string } | 'timeout' | 'failed';
type Located = { readonly path: string } | { readonly problem: ExternalToolProblem };

/** Usual places that are not in `PATH` of an app started from the desktop. */
function usualDirs(platform: NodeJS.Platform, env: Env, home: string): string[] {
  if (platform === 'win32') {
    return [env['ProgramFiles'], env['ProgramFiles(x86)']]
      .filter((dir) => dir !== undefined)
      .map((dir) => win32.join(dir, 'LibreOffice', 'program'));
  }
  const user = posix.join(home, '.local', 'bin');
  if (platform !== 'darwin') return [user];
  const office = '/Applications/LibreOffice.app/Contents/MacOS';
  return ['/opt/homebrew/bin', '/usr/local/bin', user, office];
}

function killTree(pid: number, env: Env): void {
  if (process.platform === 'win32') {
    const taskkill = win32.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    spawn(taskkill, ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on(
      'error',
      () => {},
    );
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // The group is already gone.
  }
}

export class ExternalTools {
  private readonly env: Env;
  private readonly platform: NodeJS.Platform;
  private readonly searchEnv: Env;
  private readonly timeoutMs: number;
  private readonly running = new Set<() => void>();
  private stopped = false;
  private pending: { config: ToolsConfig; result: Promise<ToolsStatusResponse> } | null = null;

  constructor(private readonly options: ExternalToolsOptions) {
    this.platform = options.platform ?? process.platform;
    this.env = normalizeParentEnv(options.env ?? process.env, this.platform);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    const dirs = usualDirs(this.platform, this.env, options.home ?? homedir());
    const path = [this.env['PATH'] ?? '', ...dirs].join(this.platform === 'win32' ? ';' : ':');
    this.searchEnv = { ...this.env, PATH: path };
  }

  /** Checks every tool now. Calls made during a check share it. Never rejects. */
  status(): Promise<ToolsStatusResponse> {
    const config = this.options.getConfig();
    if (this.pending?.config === config) return this.pending.result;
    const result = this.checkAll(config);
    const pending = { config, result };
    this.pending = pending;
    void result.finally(() => {
      if (this.pending === pending) this.pending = null;
    });
    return result;
  }

  /** The program to run, for the parts of main that use it; `null` when there is none. */
  async locate(id: 'yt-dlp' | 'libreoffice'): Promise<string | null> {
    const found = await this.find(id, this.options.getConfig());
    return 'path' in found ? found.path : null;
  }

  /** The app quits: ends a running program, and a check that still searches starts none. */
  stop(): void {
    this.stopped = true;
    for (const kill of [...this.running]) kill();
  }

  private async checkAll(config: ToolsConfig): Promise<ToolsStatusResponse> {
    const entries = await Promise.all(
      EXTERNAL_TOOL_IDS.map(async (id) => {
        const status = await this.checkInTime(id, config);
        if (status.state === 'unavailable') {
          this.options.logger.info('tools', `${id}: ${status.problem}`);
        }
        return [id, status] as const;
      }),
    );
    return { tools: Object.fromEntries(entries) as ToolsStatusResponse['tools'] };
  }

  /** One tool never spoils the others: neither by an error nor by a file system that hangs. */
  private async checkInTime(id: ExternalToolId, config: ToolsConfig): Promise<ExternalToolStatus> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<ExternalToolStatus>((resolve) => {
      timer = setTimeout(
        () => resolve({ state: 'unavailable', problem: 'not_responding' }),
        this.timeoutMs * 1.25,
      );
    });
    try {
      return await Promise.race([this.check(id, config), late]);
    } catch (error) {
      this.options.logger.error('tools', `${id}: check failed: ${errorSummary(error)}`);
      return { state: 'unavailable', problem: 'check_failed' };
    } finally {
      clearTimeout(timer);
    }
  }

  private async check(id: ExternalToolId, config: ToolsConfig): Promise<ExternalToolStatus> {
    if (id !== 'yt-dlp' && id !== 'libreoffice') return this.checkAgent(id, config);
    const found = await this.find(id, config);
    if ('problem' in found) return { state: 'unavailable', problem: found.problem };
    return id === 'yt-dlp' ? this.ytDlpVersion(found.path) : { state: 'ready' };
  }

  private async checkAgent(id: ProviderId, config: ToolsConfig): Promise<ExternalToolStatus> {
    const unavailable = (problem: ExternalToolProblem) =>
      ({ state: 'unavailable', problem }) as const;
    const { platform } = this;
    const command = config.providers[id]?.command;
    if (command === undefined) {
      const found = await this.search(id);
      return unavailable('path' in found ? 'not_configured' : found.problem);
    }
    // The environment the agent itself will get, so the answer is the one a lesson would give.
    const env = agentEnv(this.env, command.env, platform);
    const detection = await detectCli(id, command, { env, platform, ...this.fsOption() });
    switch (detection.status) {
      case 'found':
        return { state: 'ready' };
      case 'unsupported_shim':
        return unavailable('unsupported_wrapper');
      case 'invalid':
        return unavailable('adapter_missing');
      case 'missing':
        if (detection.what === 'adapter') return unavailable('adapter_missing');
        if (isAbsolutePath(command.command)) return unavailable('configured_path_invalid');
        return unavailable(command.command === 'node' ? 'node_missing' : 'not_installed');
    }
  }

  private find(id: 'yt-dlp' | 'libreoffice', config: ToolsConfig): Promise<Located> {
    const { ytDlpPath, libreOfficePath } = config.externalTools;
    return this.search(id, id === 'yt-dlp' ? ytDlpPath : libreOfficePath);
  }

  private async search(id: ExternalToolId, configured?: string): Promise<Located> {
    const { platform } = this;
    for (const name of configured === undefined ? PROGRAM_NAMES[id] : [configured]) {
      const path = await resolveExecutable(name, {
        env: this.searchEnv,
        platform,
        ...this.fsOption(),
      });
      if (path === null) continue;
      return platform === 'win32' && isWindowsShim(path)
        ? { problem: 'unsupported_wrapper' }
        : { path };
    }
    return { problem: configured === undefined ? 'not_installed' : 'configured_path_invalid' };
  }

  private fsOption(): { fs?: DetectFs } {
    return this.options.fs ? { fs: this.options.fs } : {};
  }

  private async ytDlpVersion(path: string): Promise<ExternalToolStatus> {
    const outcome = await this.run(path, ['--ignore-config', '--version']);
    if (outcome === 'timeout') return { state: 'unavailable', problem: 'not_responding' };
    if (outcome === 'failed') return { state: 'unavailable', problem: 'broken' };
    const status = ExternalToolStatus.safeParse({ state: 'ready', version: outcome.output.trim() });
    return status.success ? status.data : { state: 'unavailable', problem: 'broken' };
  }

  /** The output of a program that ended well; `timeout` also when `stop` ended it. */
  private run(path: string, args: readonly string[]): Promise<RunOutcome> {
    if (this.stopped) return Promise.resolve('timeout');
    return new Promise((resolve) => {
      const child = spawn(path, args, {
        cwd: tmpdir(),
        // Allowlisted variables only: the app's own may hold keys.
        env: agentEnv(this.env, undefined, this.platform),
        stdio: ['ignore', 'pipe', 'ignore'],
        shell: false,
        detached: process.platform !== 'win32', // own process group, killed as a whole
        windowsHide: true,
      });
      let output = '';
      const done = (result: RunOutcome): void => {
        clearTimeout(timer);
        this.running.delete(kill);
        resolve(result);
      };
      // Does not wait for the end of the process: a child of it may keep the pipe open.
      const kill = (): void => {
        if (child.pid !== undefined) killTree(child.pid, this.env);
        child.stdout.destroy();
        done('timeout');
      };
      const timer = setTimeout(kill, this.timeoutMs);
      this.running.add(kill);
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        if (output.length < MAX_OUTPUT_CHARS) output += chunk;
      });
      child.on('error', () => done('failed'));
      child.on('close', (code) => done(code === 0 ? { output } : 'failed'));
    });
  }
}
