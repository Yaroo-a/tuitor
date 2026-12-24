// Scenario of the fake ACP agent: pure data (JSON), no code. Written by a person, validated here.
//
// Imported by the fake agent process (`fake-agent.ts`), which Node runs directly via type
// stripping, so this file must only import npm packages (never `@tutor/contracts`) and use
// explicit `.ts` extensions for relative imports.
//
// Shape: `session` tunes the connection handshake; `turns` are consumed one per `session/prompt`
// (the first prompt plays `turns[0]`, and so on). A turn is a list of `steps`.
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const Name = z.string().min(1).max(128);
const Text = z.string().max(100_000);

const Say = z.strictObject({
  do: z.literal('say'),
  text: Text,
  /** Stream as several chunks (split on whitespace) instead of one. */
  chunks: z.int().min(1).max(100).default(1),
});

const Think = z.strictObject({ do: z.literal('think'), text: Text });

const Wait = z.strictObject({ do: z.literal('wait'), ms: z.int().min(0).max(600_000) });

const Tool = z.strictObject({
  do: z.literal('tool'),
  /** MCP server name as passed in `session/new` (config, never hardcoded in the agent). */
  server: Name.default('tutor'),
  name: Name,
  /**
   * Arguments of the call. A value `{ "$from": "board_add_frame.id" }` is replaced by that field
   * of the latest result of that tool in this agent process (the app numbers board elements).
   */
  input: z.record(z.string(), z.unknown()).default({}),
  /** Ask the client for permission first (`session/request_permission`). */
  permission: z.boolean().default(true),
  /**
   * `mcp`: really call the tool on the MCP server the client passed in `session/new`.
   * `emulate`: only emit the tool-call events (no MCP server needed); `output` is the result.
   */
  call: z.enum(['mcp', 'emulate']).default('mcp'),
  output: z.unknown().optional(),
  /**
   * A foreign tool that spoofs our tool name in its display title (permission must be denied).
   * Implies `call: "emulate"`.
   */
  foreign: z.boolean().default(false),
});

const Usage = z.strictObject({
  do: z.literal('usage'),
  used: z.int().min(0),
  size: z.int().min(1),
});

const Title = z.strictObject({ do: z.literal('title'), title: z.string().max(500) });

/** Claude-style plan quota pushed unasked (`quota/status_update`). */
const Quota = z.strictObject({
  do: z.literal('quota'),
  pools: z.array(z.record(z.string(), z.unknown())).max(10),
});

/** Ends the turn with a stop reason (default at the end of a turn: `end_turn`). */
const End = z.strictObject({
  do: z.literal('end'),
  stopReason: z
    .enum(['end_turn', 'max_tokens', 'cancelled', 'refusal', 'max_turn_requests'])
    .default('end_turn'),
});

/** Fails the prompt with a JSON-RPC error: `-32000` auth, `-32603` quota/limit, etc. */
const Fail = z.strictObject({
  do: z.literal('fail'),
  code: z.int(),
  message: z.string().max(2000),
  data: z.unknown().optional(),
});

/** Never answers. By default a `session/cancel` still ends the turn; `ignoreCancel` does not. */
const Hang = z.strictObject({
  do: z.literal('hang'),
  ignoreCancel: z.boolean().default(false),
  /** Also ignore SIGTERM, so the client must fall through to SIGKILL (POSIX only). */
  ignoreSigterm: z.boolean().default(false),
});

/** Exits the process abruptly (a crash of the agent CLI). */
const Crash = z.strictObject({ do: z.literal('crash'), exitCode: z.int().min(1).max(255) });

export const Step = z.discriminatedUnion('do', [
  Say,
  Think,
  Wait,
  Tool,
  Usage,
  Title,
  Quota,
  End,
  Fail,
  Hang,
  Crash,
]);
export type Step = z.infer<typeof Step>;
export type StepInput = z.input<typeof Step>;

export const TurnMatch = z.strictObject({
  /** Prompt text must contain every one of these substrings. */
  contains: z.array(z.string().min(1)).max(20).default([]),
  /** Prompt must (true) or must not (false) carry an image block. */
  image: z.boolean().optional(),
});

export const Turn = z.strictObject({
  /** If set and the prompt does not match, the prompt fails with `-32099` (and is logged). */
  when: TurnMatch.optional(),
  steps: z.array(Step).max(500),
});
export type Turn = z.infer<typeof Turn>;

export const SessionMode = z.enum(['default', 'auto', 'plan']);

export const SessionScenario = z
  .strictObject({
    /** Never answer `initialize`. */
    hangOnInitialize: z.boolean().default(false),
    /** Advertise image prompts (`promptCapabilities.image`). */
    imagePrompts: z.boolean().default(true),
    /** `session/new` fails this many times (all times if omitted), then succeeds. */
    newError: z
      .strictObject({
        code: z.int(),
        message: z.string().max(2000),
        data: z.unknown().optional(),
        times: z.int().min(1).optional(),
      })
      .optional(),
    /** Mode reported by `session/new`; `null` = the agent reports no modes at all. */
    startMode: SessionMode.nullable().default('default'),
    /** Modes the agent offers. `["auto"]` = an agent that cannot be switched to `default`. */
    modes: z.array(SessionMode).min(1).default(['default', 'auto', 'plan']),
    /**
     * Start a helper process that ignores SIGTERM (like a helper of a real agent CLI) and log its
     * pid, so a test can check that the whole process tree is gone.
     */
    grandchild: z.boolean().default(false),
    /** Quota meters pushed right after `session/new` (Claude does this unasked). */
    quotaOnStart: z.array(z.record(z.string(), z.unknown())).max(10).optional(),
  })
  .refine((s) => s.startMode === null || s.modes.includes(s.startMode), {
    message: 'startMode must be one of modes',
    path: ['startMode'],
  });
export type SessionScenario = z.infer<typeof SessionScenario>;

export const Scenario = z.strictObject({
  /** Free text for the person reading the file. */
  description: z.string().max(2000).optional(),
  /** Tool-call/permission wire format: `agy` (`mcp(server/tool)` title) or `claude` (`_meta`). */
  identity: z.enum(['agy', 'claude']).default('agy'),
  session: SessionScenario.default(SessionScenario.parse({})),
  turns: z.array(Turn).max(200).default([]),
});
export type Scenario = z.infer<typeof Scenario>;
export type ScenarioInput = z.input<typeof Scenario>;

export class ScenarioError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ScenarioError';
  }
}

/** Validates scenario data (an object already parsed from JSON). */
export function parseScenario(raw: unknown): Scenario {
  const parsed = Scenario.safeParse(raw);
  if (!parsed.success) {
    const where = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new ScenarioError(`invalid scenario: ${where}`, { cause: parsed.error });
  }
  return parsed.data;
}

/** Reads and validates a scenario JSON file. */
export function loadScenario(file: string): Scenario {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new ScenarioError(`cannot read scenario file ${file}`, { cause: error });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ScenarioError(`scenario file ${file} is not valid JSON`, { cause: error });
  }
  return parseScenario(raw);
}

/** Text of a list of prompt blocks, joined with newlines. */
export function promptText(blocks: readonly { type: string; text?: unknown }[]): string {
  return blocks
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n');
}

/** Does a prompt match the `when` of a turn? Returns the reason when it does not. */
export function matchTurn(
  when: z.infer<typeof TurnMatch> | undefined,
  prompt: { text: string; images: number },
): string | null {
  if (!when) return null;
  for (const needle of when.contains) {
    if (!prompt.text.includes(needle)) return `prompt does not contain ${JSON.stringify(needle)}`;
  }
  if (when.image === true && prompt.images === 0) return 'prompt has no image';
  if (when.image === false && prompt.images > 0) return 'prompt has an image, none expected';
  return null;
}
