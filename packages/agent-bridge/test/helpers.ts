// Shared setup for integration tests against the fake ACP agent.
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgentSessionEvent,
  McpServerConfig,
  PermissionRequest,
  ProviderId,
} from '@tutor/contracts';
import { AcpAgentProvider, type AcpProviderOptions } from '../src/index.js';

export const FAKE_AGENT = fileURLToPath(new URL('./fixtures/fake-agent.ts', import.meta.url));

/** `node` binary for the fake agent. The contract forbids whitespace in `command`. */
const NODE = /\s/.test(process.execPath) ? 'node' : process.execPath;

export const TUTOR_MCP: McpServerConfig = {
  name: 'tutor',
  transport: 'stdio',
  command: { command: 'node', args: ['tutor-mcp.js'], env: { TUTOR_IPC: 'pipe-1' } },
};

export interface Harness {
  readonly dir: string;
  readonly recordPath: string;
  records(): Record<string, unknown>[];
  cleanup(): void;
}

export function harness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-test-'));
  const recordPath = join(dir, 'record.jsonl');
  return {
    dir,
    recordPath,
    records: () =>
      existsSync(recordPath)
        ? readFileSync(recordPath, 'utf8')
            .trim()
            .split('\n')
            .filter((l) => l.length > 0)
            .map((l) => JSON.parse(l) as Record<string, unknown>)
        : [],
    // Windows releases a dead process's handle on its cwd with a delay (EBUSY): retry.
    cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

export interface FakeProviderOptions {
  readonly scenario: string;
  readonly id?: ProviderId;
  readonly identity?: 'agy' | 'claude';
  readonly timeouts?: Partial<{
    initializeMs: number;
    sessionNewMs: number;
    turnMs: number;
    cancelGraceMs: number;
  }>;
  readonly extra?: Partial<AcpProviderOptions>;
  readonly command?: string;
  readonly extraArgs?: readonly string[];
  /** Extra `ProviderConfig` fields (requiredMode, sessionMeta, ...). */
  readonly config?: Partial<ProviderConfigInput>;
}

export type ProviderConfigInput = AcpProviderOptions['config'];

/** Provider config that runs the fake agent (as it would come from app config). */
export function fakeConfig(h: Harness, options: FakeProviderOptions): ProviderConfigInput {
  const id = options.id ?? 'antigravity';
  return {
    id,
    command: {
      command: options.command ?? NODE,
      args: [
        FAKE_AGENT,
        '--scenario',
        options.scenario,
        '--identity',
        options.identity ?? (id === 'claude-code' ? 'claude' : 'agy'),
        '--record',
        h.recordPath,
        ...(options.extraArgs ?? []),
      ],
      env: { FAKE_PROVIDER_VAR: '1' },
    },
    timeouts: {
      initializeMs: 10_000,
      sessionNewMs: 10_000,
      turnMs: 30_000,
      cancelGraceMs: 2_000,
      ...options.timeouts,
    },
    ...options.config,
  };
}

/** Variables of a parent agent that must not reach the agent we start. */
export function parentEnv(): Record<string, string | undefined> {
  return { ...process.env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', CLAUDE_CODE_X: '1' };
}

export function fakeProvider(h: Harness, options: FakeProviderOptions): AcpAgentProvider {
  return new AcpAgentProvider({
    config: fakeConfig(h, options),
    cwd: h.dir,
    parentEnv: parentEnv(),
    killGraceMs: 300,
    ...options.extra,
  });
}

export interface PermissionLog {
  readonly calls: PermissionRequest[];
  readonly handler: (request: PermissionRequest) => Promise<'allow' | 'deny'>;
}

/** Host handler that allows only `tutor/board_add_text` and records what it was asked. */
export function permissionLog(): PermissionLog {
  const calls: PermissionRequest[] = [];
  return {
    calls,
    handler: (request) => {
      calls.push(request);
      const ok =
        request.identity?.serverName === 'tutor' && request.identity.toolName === 'board_add_text';
      return Promise.resolve(ok ? 'allow' : 'deny');
    },
  };
}

export function collect(session: {
  onEvent(l: (e: AgentSessionEvent) => void): () => void;
}): AgentSessionEvent[] {
  const events: AgentSessionEvent[] = [];
  session.onEvent((e) => events.push(e));
  return events;
}

export function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('waitFor timed out'));
      setTimeout(tick, 10);
    };
    tick();
  });
}

/** 1x1 PNG, base64. */
export const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** True while a process with this pid exists (signal 0 only checks). */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
