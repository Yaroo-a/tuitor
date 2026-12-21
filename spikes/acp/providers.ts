// SPIKE-03: how the spike starts an ACP agent.
//
// A provider is a structure {command, args, env}, never a shell string: `env VAR=... cmd`
// does not exist on Windows, and splitting a string on spaces breaks paths with spaces.
// The app will read the same structure from its provider config (AGENT-*).
//
// Sources, first match wins:
//   --agent-json '{"command":"agy","args":["acp"],"env":{"K":"V"}}'
//   SPIKE_ACP_AGENT='<same JSON>'
//   --provider agy|claude|codex   (presets below; default agy)

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

export interface AgentCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export type ProviderId = 'agy' | 'claude' | 'codex' | 'custom';

export interface ProviderSpec {
  id: ProviderId;
  agent: AgentCommand;
  /**
   * `_meta` for `session/new`. Claude's adapter passes `_meta.claudeCode.options` straight to
   * the Claude Agent SDK `query()` options, which is how a session is isolated from the
   * user's own Claude Code setup (see `claudeIsolation`).
   */
  sessionMeta?: Record<string, unknown>;
  /** Config option that sets reasoning effort and the cheapest value, if the agent has one. */
  effort?: { configId: string; value: string };
}

const require = createRequire(import.meta.url);

/** Absolute path of an npm package's `bin` entry, resolved from this spike's node_modules. */
function packageBin(pkg: string, bin: string): string {
  const manifestPath = require.resolve(`${pkg}/package.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    bin?: string | Record<string, string>;
  };
  const rel = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[bin];
  if (!rel) throw new Error(`${pkg} has no bin "${bin}"`);
  return join(dirname(manifestPath), rel);
}

/**
 * Options for Claude's adapter that keep the user's own Claude Code setup out of the tutor
 * session: no settings.json/CLAUDE.md/plugins (`settingSources: []`), no MCP servers other
 * than ours (`strictMcpConfig`), no built-in tools (Bash, Read, Edit, ...), no skills,
 * no transcript written to the user's ~/.claude/projects.
 */
export const claudeIsolation = {
  claudeCode: {
    options: {
      settingSources: [],
      strictMcpConfig: true,
      tools: [],
      skills: [],
      persistSession: false,
    },
  },
} as const;

export function preset(id: Exclude<ProviderId, 'custom'>, isolate: boolean): ProviderSpec {
  switch (id) {
    case 'agy':
      // Isolation for agy is a separate --gemini-dir profile with its own token file (ADR 0002).
      return {
        id,
        agent: isolate
          ? {
              command: 'agy',
              args: [
                'acp',
                '--gemini-dir',
                process.env.SPIKE_AGY_PROFILE ?? join(homedir(), '.gemini', 'tutor-profile'),
                '--app-data-dir',
                'antigravity-cli',
              ],
              env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true' },
            }
          : { command: 'agy', args: ['acp'], env: {} },
        effort: { configId: 'thought_level', value: 'low' },
      };
    case 'claude':
      return {
        id,
        agent: {
          command: process.execPath,
          args: [packageBin('@agentclientprotocol/claude-agent-acp', 'claude-agent-acp')],
          // v1 only: v2 is "Preview" in this adapter and our SDK client speaks v1.
          env: { CLAUDE_AGENT_ACP_PROTOCOL: 'v1' },
        },
        ...(isolate ? { sessionMeta: claudeIsolation } : {}),
        effort: { configId: 'effort', value: 'low' },
      };
    case 'codex':
      return {
        id,
        agent: {
          command: process.execPath,
          args: [packageBin('@agentclientprotocol/codex-acp', 'codex-acp')],
          // Start read-only: the agent may not write files or run commands without asking.
          env: { INITIAL_AGENT_MODE: 'read-only' },
        },
        effort: { configId: 'reasoning_effort', value: 'low' },
      };
  }
}

/** Parse and validate a JSON agent command. Throws a readable error on bad input. */
export function parseAgentJson(text: string): AgentCommand {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('agent JSON is not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('agent JSON must be an object {command, args?, env?}');
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.command !== 'string' || o.command.length === 0) {
    throw new Error('agent JSON: "command" must be a non-empty string');
  }
  const args = o.args ?? [];
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) {
    throw new Error('agent JSON: "args" must be an array of strings');
  }
  const env = o.env ?? {};
  if (
    typeof env !== 'object' ||
    env === null ||
    Array.isArray(env) ||
    !Object.values(env).every((v) => typeof v === 'string')
  ) {
    throw new Error('agent JSON: "env" must be an object of string values');
  }
  return { command: o.command, args: args as string[], env: env as Record<string, string> };
}

export function resolveProvider(opts: {
  provider?: string;
  agentJson?: string;
  isolate: boolean;
}): ProviderSpec {
  const json = opts.agentJson ?? process.env.SPIKE_ACP_AGENT;
  if (json) return { id: 'custom', agent: parseAgentJson(json) };
  const id = opts.provider ?? 'agy';
  if (id !== 'agy' && id !== 'claude' && id !== 'codex') {
    throw new Error(`--provider must be agy, claude or codex, got ${id}`);
  }
  return preset(id, opts.isolate);
}

/**
 * Environment for the agent process: a small allowlist from ours plus the provider's own env.
 * Never the whole parent env: when the app (or this spike) runs inside another agent, the
 * parent carries that agent's variables (ANTHROPIC_BASE_URL, CLAUDE_CODE_*, session tokens),
 * which would redirect or confuse the agent under test.
 */
export function agentEnv(extra: Record<string, string>): Record<string, string> {
  const keep =
    /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z_]+|TERM|TMPDIR|TEMP|TMP|XDG_[A-Z_]+|DBUS_SESSION_BUS_ADDRESS|SystemRoot|APPDATA|LOCALAPPDATA|USERPROFILE|ComSpec|PATHEXT)$/;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && keep.test(k)) env[k] = v;
  }
  return { ...env, ...extra };
}
