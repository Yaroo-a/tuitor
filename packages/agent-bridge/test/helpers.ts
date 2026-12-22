// Shared setup for integration tests against the testkit fake ACP agent.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import type {
  AgentSessionEvent,
  McpServerConfig,
  PermissionRequest,
  ProviderId,
} from '@tutor/contracts';
import { createFakeAgent, type FakeAgent, type ScenarioInput } from '@tutor/testkit';
import { AcpAgentProvider, type AcpProviderOptions } from '../src/index.js';
import { SCENARIOS, type ScenarioName } from './scenarios.js';

const PROBE = pathToFileURL(fileURLToPath(new URL('./fixtures/probe.mjs', import.meta.url))).href;

export const TUTOR_MCP: McpServerConfig = {
  name: 'tutor',
  transport: 'stdio',
  command: { command: 'node', args: ['tutor-mcp.js'], env: { TUTOR_IPC: 'pipe-1' } },
};

export interface Harness {
  readonly dir: string;
  readonly probePath: string;
  /** Fake agents created by this test, in creation order. */
  readonly agents: FakeAgent[];
  /** What the agents saw, plus what the probe preload reported. */
  records(): Record<string, unknown>[];
  cleanup(): void;
}

export function harness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-test-'));
  const probePath = join(dir, 'probe.jsonl');
  const agents: FakeAgent[] = [];
  return {
    dir,
    probePath,
    agents,
    records: () => [
      ...agents.flatMap((agent) => agent.log() as unknown as Record<string, unknown>[]),
      ...(existsSync(probePath)
        ? readFileSync(probePath, 'utf8')
            .split('\n')
            .filter((line) => line.length > 0)
            .map((line) => JSON.parse(line) as Record<string, unknown>)
        : []),
    ],
    // Windows releases a dead process's handle on its cwd with a delay (EBUSY): retry.
    cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

export interface FakeProviderOptions {
  readonly scenario: ScenarioName | ScenarioInput;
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
  /** The agent starts a helper process that ignores SIGTERM. */
  readonly grandchild?: boolean;
  /** Extra `ProviderConfig` fields (requiredMode, sessionMeta, ...). */
  readonly config?: Partial<ProviderConfigInput>;
}

export type ProviderConfigInput = AcpProviderOptions['config'];

/** Provider config that runs the fake agent (as it would come from app config). */
export function fakeConfig(h: Harness, options: FakeProviderOptions): ProviderConfigInput {
  const id = options.id ?? 'antigravity';
  const scenario: ScenarioInput =
    typeof options.scenario === 'string' ? SCENARIOS[options.scenario] : options.scenario;
  const agent = createFakeAgent(
    { identity: options.identity ?? (id === 'claude-code' ? 'claude' : 'agy'), ...scenario },
    { dir: mkdtempSync(join(h.dir, 'agent-')) },
  );
  h.agents.push(agent);
  return {
    id,
    command: {
      command: options.command ?? agent.command.command,
      args: agent.command.args,
      env: {
        FAKE_PROVIDER_VAR: '1',
        NODE_OPTIONS: `--import ${PROBE}`,
        TUTOR_PROBE_FILE: h.probePath,
        ...(options.grandchild ? { TUTOR_PROBE_GRANDCHILD: '1' } : {}),
        ...(options.scenario === 'no-default-mode' ? { TUTOR_PROBE_NO_DEFAULT_MODE: '1' } : {}),
      },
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
