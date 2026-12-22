// The agent CLI as a child process: spawned from a structured `{command, args, env}` without a
// shell, using the resolved absolute executable path (never a bare name, which libuv resolves
// relative to `cwd` on Windows, and never a `.cmd`/`.bat` shim), with an allowlisted
// environment, and terminated together with its whole process tree.
//
// Agents start their own processes (claude-agent-acp -> claude, agy -> helpers, our stdio MCP
// server), so killing only the direct child would orphan them:
// - POSIX: the agent is spawned `detached` and leads its own process group; we signal the
//   group (`process.kill(-pid, sig)`): SIGTERM -> grace -> SIGKILL. A group that outlives its
//   leader (agent crashed, helpers left) is still terminated.
// - Windows: `taskkill /PID <pid> /T /F` (argument vector, no shell) kills the tree at once;
//   Windows has no graceful signal for console processes without a window. Limitation: a tree
//   whose root already exited cannot be found by `/T`.
// A synchronous safety net kills every live agent tree if the host process exits.
import {
  execFile,
  spawn,
  spawnSync,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { isAbsolutePath, type ProviderCommandConfig } from '@tutor/contracts';
import { agentEnv } from './env.js';
import { AgentBridgeError } from './errors.js';
import { delay } from './timing.js';

const IS_WINDOWS = process.platform === 'win32';
const GROUP_POLL_MS = 25;

export interface ProcessExit {
  readonly code: number | null;
  readonly signal: string | null;
}

export interface AgentProcess {
  readonly pid: number | undefined;
  readonly stdin: WritableStream<Uint8Array>;
  readonly stdout: ReadableStream<Uint8Array>;
  /** Resolves once the agent process has exited (or failed to start). Never rejects. */
  readonly exited: Promise<ProcessExit>;
  readonly hasExited: () => boolean;
  /** Error from `spawn` itself (e.g. ENOENT), if any. */
  readonly spawnError: () => Error | undefined;
  /**
   * Terminates the agent and every process it started: SIGTERM to the group, SIGKILL after
   * `killGraceMs` (POSIX); `taskkill /T /F` (Windows). Safe to call after the agent exited:
   * leftover group members are still terminated. Resolves when the agent is gone.
   */
  terminate(killGraceMs: number): Promise<void>;
}

export interface SpawnAgentOptions {
  readonly command: ProviderCommandConfig;
  readonly cwd: string;
  readonly parentEnv: Readonly<Record<string, string | undefined>>;
}

/** Process groups (POSIX) / root pids (Windows) of agents that may still be running. */
const liveTrees = new Set<number>();
let safetyNetInstalled = false;

function signalGroup(pgid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    return false; // ESRCH: no process left in the group
  }
}

function killTreeSync(pid: number): void {
  if (IS_WINDOWS) {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
  } else {
    signalGroup(pid, 'SIGKILL');
  }
}

function installSafetyNet(): void {
  if (safetyNetInstalled) return;
  safetyNetInstalled = true;
  process.once('exit', () => {
    for (const pid of liveTrees) killTreeSync(pid);
  });
}

function taskkillTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
  });
}

async function waitGroupGone(pgid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!signalGroup(pgid, 0)) return true;
    await delay(GROUP_POLL_MS);
  }
  return !signalGroup(pgid, 0);
}

export function spawnAgentProcess(options: SpawnAgentOptions): AgentProcess {
  const { command, args, env } = options.command;
  // Require the resolved absolute path from `detectCli` so Windows never searches `cwd` first.
  if (!isAbsolutePath(command)) {
    throw new AgentBridgeError(
      'config_invalid',
      `agent command must be a resolved absolute path, got "${command}"`,
    );
  }
  const child: ChildProcessWithoutNullStreams = spawn(command, args, {
    cwd: options.cwd,
    env: agentEnv(options.parentEnv, env),
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
    // POSIX: own process group, so the whole tree can be signalled. Pipes work as usual.
    // Windows: `detached` would open a new console; the tree is killed with taskkill instead.
    detached: !IS_WINDOWS,
  });
  const pid = child.pid;
  if (pid !== undefined) {
    liveTrees.add(pid);
    installSafetyNet();
  }

  let spawnError: Error | undefined;
  let exitInfo: ProcessExit | undefined;
  const exited = new Promise<ProcessExit>((resolve) => {
    child.once('exit', (code, signal) => {
      exitInfo = { code, signal };
      resolve(exitInfo);
    });
    child.once('error', (error) => {
      spawnError ??= error;
      // A failed spawn never emits `exit`.
      if (child.pid === undefined) {
        exitInfo = { code: null, signal: null };
        resolve(exitInfo);
      }
    });
  });
  // Writing to a dead agent raises EPIPE on stdin; the exit path reports it instead.
  child.stdin.on('error', () => {});
  // Drain stderr so a chatty agent never blocks on a full pipe. It is not kept: it may hold
  // account e-mails and home paths.
  child.stderr.resume();

  let terminating: Promise<void> | undefined;
  const terminateTree = async (killGraceMs: number): Promise<void> => {
    if (pid === undefined) return;
    if (IS_WINDOWS) {
      if (!exitInfo) {
        await taskkillTree(pid);
        await Promise.race([exited, delay(killGraceMs)]);
        if (!exitInfo) child.kill('SIGKILL');
        await exited;
      }
    } else {
      if (signalGroup(pid, 'SIGTERM')) {
        const gone = await waitGroupGone(pid, killGraceMs);
        if (!gone) signalGroup(pid, 'SIGKILL');
      }
      if (!exitInfo) {
        await Promise.race([exited, delay(killGraceMs)]);
        if (!exitInfo) child.kill('SIGKILL');
      }
      await exited;
    }
    liveTrees.delete(pid);
  };

  return {
    pid,
    stdin: Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    stdout: Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    exited,
    hasExited: () => exitInfo !== undefined,
    spawnError: () => spawnError,
    terminate(killGraceMs) {
      terminating ??= terminateTree(killGraceMs);
      return terminating;
    },
  };
}
