// Log of the fake agent: one JSON object per line, written by `fake-agent.ts`, read by tests.
// Imported by the agent process: only node built-ins, explicit `.ts` extensions.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

export interface PromptBlockLog {
  readonly type: string;
  readonly mimeType?: string;
  /** Present for text blocks. */
  readonly text?: string;
  /** Present for image blocks: base64 length, never the image itself. */
  readonly dataLength?: number;
}

export type AgentLogEntry =
  | {
      readonly event: 'initialize';
      readonly params: unknown;
      readonly envNames: readonly string[];
      readonly cwd: string;
    }
  | {
      readonly event: 'session/new';
      readonly params: unknown;
      readonly mcpServers: readonly string[];
      readonly attempt: number;
      /** Id given to the client; absent when the scenario failed the request. */
      readonly sessionId?: string;
    }
  | { readonly event: 'grandchild'; readonly agent: number; readonly pid: number }
  | {
      readonly event: 'prompt';
      readonly turn: number;
      readonly blocks: readonly PromptBlockLog[];
      /** Text blocks joined with newlines. */
      readonly text: string;
      readonly images: number;
    }
  | { readonly event: 'turn_mismatch'; readonly turn: number; readonly reason: string }
  | { readonly event: 'no_turn'; readonly turn: number }
  | { readonly event: 'permission'; readonly toolCallId: string; readonly outcome: unknown }
  | {
      readonly event: 'mcp_call';
      readonly server: string;
      readonly tool: string;
      readonly input: unknown;
      readonly isError: boolean;
      readonly result: unknown;
    }
  | { readonly event: 'cancel' }
  | { readonly event: 'set_mode'; readonly params: unknown }
  | { readonly event: 'set_config_option'; readonly params: unknown };

export function appendAgentLog(file: string | undefined, entry: AgentLogEntry): void {
  if (file) appendFileSync(file, JSON.stringify(redactLogEntry(entry)) + '\n');
}

export const REDACTED = '[redacted]';
const SECRET_KEY = /token|secret|password|passwd|api[-_]?key|authorization|cookie|credential/i;
const MAP_KEYS = new Set(['env', 'headers']);

function redactValue(value: unknown, key: string | undefined): unknown {
  if (key !== undefined && MAP_KEYS.has(key.toLowerCase())) return redactMap(value);
  if (key !== undefined && SECRET_KEY.test(key)) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, undefined));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactValue(v, k)]));
  }
  return value;
}

/** `env`/`headers`: keep names, hide values (record form and ACP `[{name, value}]` form). */
function redactMap(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item: unknown): unknown =>
      item !== null && typeof item === 'object'
        ? { ...(item as Record<string, unknown>), value: REDACTED }
        : item,
    );
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).map((k) => [k, REDACTED]));
  }
  return value;
}

/** Secrets (MCP env/headers, token-like keys) never reach the log file; names are kept. */
export function redactLogEntry(entry: AgentLogEntry): AgentLogEntry {
  // Prompt text is the point of the log; its blocks carry no secret-bearing fields.
  if (entry.event === 'prompt') return entry;
  return redactValue(entry, undefined) as AgentLogEntry;
}

/** Reads the log; an absent file (agent never started) is an empty log. */
export function readAgentLog(file: string): AgentLogEntry[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as AgentLogEntry);
}

type Of<E extends AgentLogEntry['event']> = Extract<AgentLogEntry, { event: E }>;

/** Entries of one kind, typed. */
export function logEntries<E extends AgentLogEntry['event']>(
  log: readonly AgentLogEntry[],
  event: E,
): Of<E>[] {
  return log.filter((e): e is Of<E> => e.event === event);
}

/** Every prompt the agent received, in order. */
export function loggedPrompts(log: readonly AgentLogEntry[]): Of<'prompt'>[] {
  return logEntries(log, 'prompt');
}

/** Total number of image blocks across all prompts (product rule: only the answer frame). */
export function loggedImageCount(log: readonly AgentLogEntry[]): number {
  return loggedPrompts(log).reduce((sum, p) => sum + p.images, 0);
}
