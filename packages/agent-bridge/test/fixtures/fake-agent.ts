// Fake ACP agent for agent-bridge tests: speaks ACP v1 NDJSON over stdio, no model involved.
// TODO(QA-01): move into `packages/testkit` (role qa) and import it from there.
//
// It replays the sequence observed in SPIKE-02/03 (ADR 0002, «Наслідки»): `tool_call` ->
// `session/request_permission` -> `tool_call_update` (in_progress -> completed | failed) ->
// `agent_message_chunk`, `usage_update`, `PromptResponse.usage`.
//
//   node fake-agent.ts --scenario <name> [--identity agy|claude] [--record <file.jsonl>]
//                      [--grandchild]
//
// `--grandchild` starts a helper process that ignores SIGTERM (like an MCP server or a CLI
// helper of a real agent) and records `{event: 'pids', agent, grandchild}`, so a test can
// check that the whole tree is gone.
//
// The record file (JSON lines) tells the test what the agent saw: the parameters of
// `initialize`/`session/new`, prompt blocks, permission outcomes, cancels, env names.
// It is passed as an argument because the bridge filters the agent's environment.
//
// Only erasable TypeScript syntax: Node runs this file directly (type stripping).
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

const { values: opts } = parseArgs({
  options: {
    scenario: { type: 'string', default: 'chat' },
    identity: { type: 'string', default: 'agy' },
    record: { type: 'string' },
    grandchild: { type: 'boolean', default: false },
  },
});
const scenario = opts.scenario;
const claude = opts.identity === 'claude';

type Json = Record<string, unknown>;
type Id = string | number;
interface Message {
  id?: Id;
  method?: string;
  params?: Json;
  result?: Json;
  error?: Json;
}

function record(entry: Json): void {
  if (opts.record) appendFileSync(opts.record, JSON.stringify(entry) + '\n');
}
function send(message: Json): void {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}
function reply(id: Id | undefined, result: Json): void {
  send({ id, result });
}
function replyError(id: Id | undefined, code: number, message: string, data?: unknown): void {
  send({ id, error: { code, message, ...(data === undefined ? {} : { data }) } });
}

const SESSION_ID = 'fake-session-1';
function update(sessionUpdate: string, fields: Json): void {
  send({
    method: 'session/update',
    params: { sessionId: SESSION_ID, update: { sessionUpdate, ...fields } },
  });
}

let nextRequestId = 1;
const waiting = new Map<Id, (message: Message) => void>();
function request(method: string, params: Json): Promise<Message> {
  const id = `fake-${nextRequestId++}`;
  send({ id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}

let cancelRequested: (() => void) | undefined;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A tool call that is ours (`tutor/board_add_text`) or a foreign one, in the agent's form. */
function toolCall(id: string, ours: boolean): Json {
  if (claude) {
    // Foreign tool whose display title spoofs our tool name: must still be denied.
    return ours
      ? {
          toolCallId: id,
          title: 'tutor: board_add_text',
          kind: 'other',
          status: 'pending',
          rawInput: { frameId: 'f1' },
          _meta: { claudeCode: { toolName: 'mcp__tutor__board_add_text' } },
        }
      : {
          toolCallId: id,
          title: 'mcp__tutor__board_add_text',
          kind: 'execute',
          status: 'pending',
          rawInput: { command: 'echo mcp(tutor/board_add_text)' },
          _meta: { claudeCode: { toolName: 'Bash' } },
        };
  }
  return {
    toolCallId: id,
    title: ours ? 'mcp(tutor/board_add_text)' : 'mcp(other-server/board_add_text)',
    kind: 'other',
    status: 'pending',
    rawInput: { frameId: 'f1' },
  };
}

async function runTool(id: string, ours: boolean): Promise<void> {
  const call = toolCall(id, ours);
  update('tool_call', call);
  const response = await request('session/request_permission', {
    sessionId: SESSION_ID,
    toolCall: { ...call, status: undefined },
    options: [
      { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
      ...(claude ? [{ optionId: 'always', name: 'Always allow', kind: 'allow_always' }] : []),
      { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
    ],
  });
  const outcome = (response.result?.outcome ?? {}) as { outcome?: string; optionId?: string };
  record({ event: 'permission', toolCallId: id, outcome });
  if (outcome.outcome === 'selected' && outcome.optionId === 'allow') {
    update('tool_call_update', { toolCallId: id, status: 'in_progress' });
    update('tool_call_update', {
      toolCallId: id,
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
    });
  } else {
    update('tool_call_update', {
      toolCallId: id,
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'user denied permission' } }],
    });
  }
}

const USAGE = {
  inputTokens: 120,
  outputTokens: 30,
  thoughtTokens: 5,
  cachedReadTokens: 100,
  cachedWriteTokens: null,
  totalTokens: 155,
};

async function onPrompt(id: Id | undefined, params: Json): Promise<void> {
  const blocks = (params.prompt ?? []) as Json[];
  record({
    event: 'prompt',
    blocks: blocks.map((b) => ({
      type: b.type,
      ...(typeof b.mimeType === 'string' ? { mimeType: b.mimeType } : {}),
      ...(typeof b.text === 'string' ? { text: b.text } : {}),
      ...(typeof b.data === 'string' ? { dataLength: b.data.length } : {}),
    })),
  });
  switch (scenario) {
    case 'hang':
      return; // never answers, ignores cancel
    case 'crash':
      update('agent_message_chunk', { content: { type: 'text', text: 'about to crash' } });
      await sleep(20);
      process.exit(3);
      return;
    case 'prompt-error':
      replyError(id, -32603, 'Quota exceeded for model: resource exhausted');
      return;
    case 'prompt-auth':
      replyError(id, -32000, 'Authentication required');
      return;
    case 'cancel': {
      update('agent_message_chunk', { content: { type: 'text', text: 'thinking...' } });
      await new Promise<void>((resolve) => {
        cancelRequested = resolve;
      });
      reply(id, { stopReason: 'cancelled', usage: USAGE });
      return;
    }
    default:
      break;
  }
  update('agent_thought_chunk', { content: { type: 'text', text: 'Plan the answer.' } });
  update('agent_message_chunk', { content: { type: 'text', text: 'Hello, ' } });
  update('agent_message_chunk', {
    content: { type: 'image', mimeType: 'image/png', data: 'AA==' },
  });
  await runTool('call-ours', true);
  await runTool('call-foreign', false);
  update('usage_update', { used: 3700, size: 1_000_000 });
  update('session_info_update', { title: 'Fake lesson' });
  update('available_commands_update', { availableCommands: [] });
  update('agent_message_chunk', { content: { type: 'text', text: 'world.' } });
  reply(id, { stopReason: 'end_turn', usage: USAGE });
}

let sessionNewAttempts = 0;

function onRequest(message: Message): void {
  const { id, method } = message;
  const params = message.params ?? {};
  switch (method) {
    case 'initialize':
      record({
        event: 'initialize',
        params,
        envNames: Object.keys(process.env).sort(),
        cwd: process.cwd(),
        argv0: process.argv0,
      });
      if (scenario === 'init-hang') return;
      reply(id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: false,
          promptCapabilities: { image: scenario !== 'no-image', embeddedContext: true },
          mcpCapabilities: { http: false, sse: false },
        },
        authMethods: [],
      });
      return;
    case 'session/new': {
      sessionNewAttempts += 1;
      record({ event: 'session/new', params, attempt: sessionNewAttempts });
      if (scenario === 'auth') {
        replyError(id, -32000, 'Authentication required');
        return;
      }
      if ((scenario === 'org-retry' && sessionNewAttempts <= 2) || scenario === 'org-always') {
        replyError(id, -32603, 'Internal error', {
          startupFailureReason: 'org_config_required_unavailable',
        });
        return;
      }
      if (scenario === 'quota') {
        // Claude pushes plan quota unasked (SPIKE-03); a connection-level notification.
        send({
          method: 'quota/status_update',
          params: {
            pools: [
              {
                poolId: 'plan',
                meters: [
                  {
                    meterId: 'five_hour',
                    usedPercent: 12,
                    resetsAt: '2026-12-21T18:00:00Z',
                    status: 'ok',
                  },
                  { meterId: 'seven_day', usedPercent: 80, status: 'warning' },
                ],
              },
              { poolId: 'extra_usage', state: 'unavailable', meters: [] },
            ],
          },
        });
      }
      const auto =
        scenario === 'auto-mode' ||
        scenario === 'no-default-mode' ||
        (claude && scenario === 'quota');
      const available =
        scenario === 'no-default-mode'
          ? [{ id: 'auto', name: 'Auto' }]
          : [
              { id: 'default', name: 'Default' },
              { id: 'auto', name: 'Auto' },
              { id: 'plan', name: 'Plan' },
            ];
      reply(id, {
        sessionId: SESSION_ID,
        ...(scenario === 'no-modes'
          ? {}
          : { modes: { currentModeId: auto ? 'auto' : 'default', availableModes: available } }),
        configOptions: [
          {
            id: claude ? 'effort' : 'thought_level',
            name: 'Effort',
            type: 'select',
            currentValue: 'medium',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
            ],
          },
        ],
      });
      return;
    }
    case 'session/set_mode':
      record({ event: 'set_mode', params });
      reply(id, {});
      update('current_mode_update', { currentModeId: params.modeId });
      return;
    case 'session/set_config_option':
      record({ event: 'set_config_option', params });
      reply(id, { configOptions: [] });
      return;
    case 'session/prompt':
      void onPrompt(id, params);
      return;
    default:
      replyError(id, -32601, `Method not found: ${String(method)}`);
  }
}

if (scenario === 'hang') {
  // Ignore SIGTERM too: the client must fall through to SIGKILL (POSIX only).
  process.on('SIGTERM', () => {});
}

if (opts.grandchild) {
  const helper = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
    { stdio: 'ignore' },
  );
  record({ event: 'pids', agent: process.pid, grandchild: helper.pid });
}

for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim() === '') continue;
  const message = JSON.parse(line) as Message;
  if (message.method === undefined) {
    // A response to one of our requests (permission).
    if (message.id !== undefined) waiting.get(message.id)?.(message);
    continue;
  }
  if (message.id === undefined) {
    // Notifications from the client.
    if (message.method === 'session/cancel') {
      record({ event: 'cancel' });
      if (scenario !== 'hang') cancelRequested?.();
    }
    continue;
  }
  onRequest(message);
}
