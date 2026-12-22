// Runs the fake ACP agent as a child process from a scenario: writes the scenario JSON and a log
// path into a temp dir and hands back the `{ command, args }` a provider config needs.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAgentLog, type AgentLogEntry } from './agent-log.ts';
import { parseScenario } from './scenario.ts';
import type { ScenarioInput } from './scenario.ts';

/** Absolute path of the fake agent executable (a TypeScript file Node runs directly). */
export const FAKE_AGENT_PATH = fileURLToPath(new URL('./fake-agent.ts', import.meta.url));

/** The provider-config command shape (`ProviderCommandConfig` in `@tutor/contracts`). */
export interface FakeAgentCommand {
  readonly command: string;
  readonly args: string[];
  readonly env?: Record<string, string>;
}

export interface FakeAgent {
  readonly dir: string;
  readonly scenarioFile: string;
  readonly recordFile: string;
  /** Command to put into a provider config (`providers.<id>.command`). */
  readonly command: FakeAgentCommand;
  /** What the agent saw so far: prompts, permission outcomes, MCP calls, cancels. */
  log(): AgentLogEntry[];
  cleanup(): void;
}

export interface FakeAgentOptions {
  /** Existing directory to put files into; otherwise a fresh temp dir (removed by `cleanup`). */
  readonly dir?: string;
}

/**
 * Validates `scenario` (data), writes it next to a log file and returns the command that runs the
 * agent. The path of the record file goes in the arguments: the app filters the agent's env.
 */
export function createFakeAgent(
  scenario: ScenarioInput,
  options: FakeAgentOptions = {},
): FakeAgent {
  const valid = parseScenario(scenario);
  const ownsDir = options.dir === undefined;
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'tutor-fake-agent-'));
  const scenarioFile = join(dir, 'scenario.json');
  const recordFile = join(dir, 'agent-log.jsonl');
  writeFileSync(scenarioFile, JSON.stringify(valid, null, 2));
  return {
    dir,
    scenarioFile,
    recordFile,
    command: {
      // Absolute path: the contract allows spaces only inside absolute paths.
      command: process.execPath,
      args: [FAKE_AGENT_PATH, '--scenario', scenarioFile, '--record', recordFile],
    },
    log: () => readAgentLog(recordFile),
    // Windows releases a dead process's handle on its cwd with a delay (EBUSY): retry.
    cleanup: () => {
      if (ownsDir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
