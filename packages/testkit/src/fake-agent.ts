// Fake ACP agent: a standalone Node process (ACP over stdio) that plays a JSON scenario.
// No model, no network. See ../README.md for the scenario format.
//
//   node fake-agent.ts --scenario <file.json> [--record <log.jsonl>]
//
// The record file tells a test what the agent saw (prompts, permission outcomes, MCP calls).
// It is passed as an argument because the app filters the agent's environment.
//
// Node runs this file directly (type stripping): erasable TypeScript only, relative imports
// with `.ts`, and no `@tutor/contracts` import.
import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import * as acp from '@agentclientprotocol/sdk/unstable';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { appendAgentLog, readAgentLog } from './agent-log.ts';
import { loadScenario, matchTurn, promptText } from './scenario.ts';
import type { Scenario, Step } from './scenario.ts';

const { values: opts } = parseArgs({
  options: {
    scenario: { type: 'string' },
    record: { type: 'string' },
  },
});

if (!opts.scenario) {
  process.stderr.write('fake-agent: --scenario <file.json> is required\n');
  process.exit(2);
}
let scenario: Scenario;
try {
  scenario = loadScenario(opts.scenario);
} catch (error) {
  process.stderr.write(`fake-agent: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(2);
}
const claude = scenario.identity === 'claude';
const SCENARIO_MISMATCH_CODE = -32099;

const log = (entry: Parameters<typeof appendAgentLog>[1]): void =>
  appendAgentLog(opts.record, entry);

if (scenario.turns.some((t) => t.steps.some((s) => s.do === 'hang' && s.ignoreSigterm))) {
  // The client must fall through to SIGKILL (POSIX only).
  process.on('SIGTERM', () => {});
}

if (scenario.session.grandchild) {
  const helper = spawn(
    process.execPath,
    [
      '-e',
      "process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 1000);",
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  // Logged only when the handler is installed: an earlier SIGTERM would still kill it.
  await new Promise<void>((resolve, reject) => {
    helper.stdout.once('data', () => resolve());
    helper.once('error', reject);
    helper.once('exit', () => reject(new Error('the grandchild exited before it was ready')));
  });
  helper.stdout.destroy();
  helper.unref();
  if (helper.pid !== undefined) log({ event: 'grandchild', agent: process.pid, pid: helper.pid });
}

// --- MCP servers handed to us in `session/new` ------------------------------------------------

interface McpStdioParams {
  name: string;
  command: string;
  args: string[];
  env: { name: string; value: string }[];
}
const mcpParams = new Map<string, McpStdioParams>();
const mcpClients = new Map<string, Promise<Client>>();

function mcpClient(server: string): Promise<Client> {
  let client = mcpClients.get(server);
  if (!client) {
    const params = mcpParams.get(server);
    if (!params) {
      return Promise.reject(new Error(`no stdio MCP server "${server}" was passed in session/new`));
    }
    client = (async () => {
      const transport = new StdioClientTransport({
        command: params.command,
        args: params.args,
        env: Object.fromEntries(params.env.map((e) => [e.name, e.value])),
        stderr: 'ignore',
      });
      const c = new Client({ name: 'tutor-fake-agent', version: '0.0.0' });
      await c.connect(transport);
      return c;
    })();
    mcpClients.set(server, client);
  }
  return client;
}

async function closeMcp(): Promise<void> {
  const all = [...mcpClients.values()];
  mcpClients.clear();
  await Promise.all(all.map((p) => p.then((c) => c.close()).catch(() => {})));
}

// --- Session state ------------------------------------------------------------------------------

let sessionNewAttempts = 0;
let sessionsGiven = 0;
let sessionId = '';
/** Latest structured result of each MCP tool, for `$from` references in later inputs. */
const toolResults = new Map<string, unknown>();
let turnIndex = 0;
let cancelTurn: (() => void) | undefined;
let currentModeId: string = scenario.session.startMode ?? 'default';

/**
 * A new id for every successful `session/new`, also across processes of one scenario: the app
 * starts a new agent process per lesson, so earlier sessions are counted in the record file.
 */
function nextSessionId(): string {
  sessionsGiven += 1;
  const recorded = opts.record
    ? readAgentLog(opts.record).filter((e) => e.event === 'session/new' && e.sessionId).length
    : 0;
  return `fake-session-${Math.max(sessionsGiven, recorded + 1)}`;
}

/** Replaces `{ "$from": "<tool>.<field>" }` by a field of an earlier result of that tool. */
function resolveRefs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(resolveRefs);
  if (value === null || typeof value !== 'object') return value;
  const ref = (value as { $from?: unknown }).$from;
  if (typeof ref !== 'string') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveRefs(v)]));
  }
  const [tool = '', field = ''] = ref.split('.');
  const result = toolResults.get(tool) as Record<string, unknown> | undefined;
  if (result?.[field] === undefined) throw new Error(`no result field "${ref}" to refer to`);
  return result[field];
}

const sleep = (ms: number, aborted: Promise<void>): Promise<void> =>
  Promise.race([new Promise<void>((r) => setTimeout(r, ms)), aborted]);

type Ctx = { client: acp.AgentContext };

function toolCallFields(id: string, step: Extract<Step, { do: 'tool' }>): Record<string, unknown> {
  if (claude) {
    // Claude: identity in `_meta`, never in the title. A foreign tool spoofs our name in the title.
    return step.foreign
      ? {
          toolCallId: id,
          title: `mcp__${step.server}__${step.name}`,
          kind: 'execute',
          status: 'pending',
          rawInput: { command: `echo mcp(${step.server}/${step.name})` },
          _meta: { claudeCode: { toolName: 'Bash' } },
        }
      : {
          toolCallId: id,
          title: `${step.server}: ${step.name}`,
          kind: 'other',
          status: 'pending',
          rawInput: step.input,
          _meta: { claudeCode: { toolName: `mcp__${step.server}__${step.name}` } },
        };
  }
  return {
    toolCallId: id,
    title: step.foreign ? `mcp(other-server/${step.name})` : `mcp(${step.server}/${step.name})`,
    kind: 'other',
    status: 'pending',
    rawInput: step.input,
  };
}

function textContent(text: string): unknown[] {
  return [{ type: 'content', content: { type: 'text', text } }];
}

async function playTurn(
  ctx: Ctx,
  steps: readonly Step[],
  cancelled: Promise<void>,
  isCancelled: () => boolean,
): Promise<{ stopReason: acp.StopReason }> {
  const update = (sessionUpdate: string, fields: Record<string, unknown>): Promise<void> =>
    ctx.client.notify(acp.methods.client.session.update, {
      sessionId,
      update: { sessionUpdate, ...fields },
    } as never);
  let toolCounter = 0;

  for (const step of steps) {
    if (isCancelled()) return { stopReason: 'cancelled' };
    switch (step.do) {
      case 'say': {
        const parts = step.chunks === 1 ? [step.text] : split(step.text, step.chunks);
        for (const part of parts) {
          await update('agent_message_chunk', { content: { type: 'text', text: part } });
        }
        break;
      }
      case 'think':
        await update('agent_thought_chunk', { content: { type: 'text', text: step.text } });
        break;
      case 'wait':
        await sleep(step.ms, cancelled);
        break;
      case 'usage':
        await update('usage_update', { used: step.used, size: step.size });
        break;
      case 'title':
        await update('session_info_update', { title: step.title });
        break;
      case 'quota':
        await ctx.client.notify(acp.methods.client.quota.statusUpdate, {
          pools: step.pools,
        } as never);
        break;
      case 'end':
        return { stopReason: step.stopReason };
      case 'fail':
        throw new acp.RequestError(step.code, step.message, step.data);
      case 'hang': {
        if (step.ignoreCancel) await new Promise<never>(() => {});
        await cancelled;
        return { stopReason: 'cancelled' };
      }
      case 'crash':
        await new Promise((r) => setTimeout(r, 20));
        process.exit(step.exitCode);
        break;
      case 'tool': {
        toolCounter += 1;
        const id = `call-${turnIndex}-${toolCounter}`;
        const fields = toolCallFields(id, step);
        await update('tool_call', fields);
        let allowed = true;
        if (step.permission) {
          const response = await ctx.client.request(acp.methods.client.session.requestPermission, {
            sessionId,
            toolCall: { ...fields, status: undefined },
            options: [
              { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
              ...(claude
                ? [{ optionId: 'always', name: 'Always allow', kind: 'allow_always' }]
                : []),
              { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
            ],
          } as never);
          const outcome = (response as { outcome?: { outcome?: string; optionId?: string } })
            .outcome;
          log({ event: 'permission', toolCallId: id, outcome: outcome ?? null });
          allowed = outcome?.outcome === 'selected' && outcome.optionId === 'allow';
        }
        if (!allowed) {
          await update('tool_call_update', {
            toolCallId: id,
            status: 'failed',
            content: textContent('user denied permission'),
          });
          break;
        }
        await update('tool_call_update', { toolCallId: id, status: 'in_progress' });
        if (step.call === 'emulate' || step.foreign) {
          await update('tool_call_update', {
            toolCallId: id,
            status: 'completed',
            content: textContent(step.output === undefined ? 'ok' : JSON.stringify(step.output)),
          });
          break;
        }
        let input: Record<string, unknown> = step.input;
        try {
          input = resolveRefs(step.input) as Record<string, unknown>;
          const client = await mcpClient(step.server);
          const result = await client.callTool({ name: step.name, arguments: input });
          const isError = result.isError === true;
          if (!isError) toolResults.set(step.name, result.structuredContent);
          log({
            event: 'mcp_call',
            server: step.server,
            tool: step.name,
            input,
            isError,
            result: result.structuredContent ?? result.content,
          });
          await update('tool_call_update', {
            toolCallId: id,
            status: isError ? 'failed' : 'completed',
            content: textContent(JSON.stringify(result.structuredContent ?? result.content)),
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          log({
            event: 'mcp_call',
            server: step.server,
            tool: step.name,
            input,
            isError: true,
            result: message,
          });
          await update('tool_call_update', {
            toolCallId: id,
            status: 'failed',
            content: textContent(message),
          });
        }
        break;
      }
    }
  }
  return { stopReason: 'end_turn' };
}

function split(text: string, chunks: number): string[] {
  const words = text.split(/(?<=\s)/);
  const size = Math.max(1, Math.ceil(words.length / chunks));
  const out: string[] = [];
  for (let i = 0; i < words.length; i += size) out.push(words.slice(i, i + size).join(''));
  return out;
}

const USAGE = {
  inputTokens: 120,
  outputTokens: 30,
  thoughtTokens: 5,
  cachedReadTokens: 100,
  cachedWriteTokens: null,
  totalTokens: 155,
};

const app = acp
  .agent({ name: 'tutor-fake-agent' })
  .onRequest(acp.methods.agent.initialize, async (ctx) => {
    log({
      event: 'initialize',
      params: ctx.params,
      envNames: Object.keys(process.env).sort(),
      cwd: process.cwd(),
    });
    if (scenario.session.hangOnInitialize) await new Promise<never>(() => {});
    return {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: false,
        promptCapabilities: { image: scenario.session.imagePrompts, embeddedContext: true },
        mcpCapabilities: { http: false, sse: false },
      },
      authMethods: [],
    };
  })
  .onRequest(acp.methods.agent.session.new, async (ctx) => {
    sessionNewAttempts += 1;
    const servers = (ctx.params.mcpServers ?? []) as unknown as (Partial<McpStdioParams> & {
      type?: string;
    })[];
    mcpParams.clear();
    for (const s of servers) {
      if (s.type === undefined && s.name && s.command) {
        mcpParams.set(s.name, {
          name: s.name,
          command: s.command,
          args: s.args ?? [],
          env: s.env ?? [],
        });
      }
    }
    const fail = scenario.session.newError;
    const failing = fail && (fail.times === undefined || sessionNewAttempts <= fail.times);
    if (!failing) sessionId = nextSessionId();
    log({
      event: 'session/new',
      params: ctx.params,
      mcpServers: servers.map((s) => s.name ?? '?'),
      attempt: sessionNewAttempts,
      ...(failing ? {} : { sessionId }),
    });
    if (failing) {
      throw new acp.RequestError(fail.code, fail.message, fail.data);
    }
    if (scenario.session.quotaOnStart) {
      await ctx.client.notify(acp.methods.client.quota.statusUpdate, {
        pools: scenario.session.quotaOnStart,
      } as never);
    }
    const mode = scenario.session.startMode;
    return {
      sessionId,
      ...(mode === null
        ? {}
        : {
            modes: {
              currentModeId: mode,
              availableModes: scenario.session.modes.map((id) => ({
                id,
                name: id[0]!.toUpperCase() + id.slice(1),
              })),
            },
          }),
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
    } as never;
  })
  .onRequest(acp.methods.agent.session.setMode, (ctx) => {
    log({ event: 'set_mode', params: ctx.params });
    const { modeId } = ctx.params as { modeId: string };
    if (!(scenario.session.modes as readonly string[]).includes(modeId)) {
      throw new acp.RequestError(-32602, `Unknown mode: ${modeId}`);
    }
    currentModeId = modeId;
    void ctx.client.notify(acp.methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: 'current_mode_update', currentModeId },
    } as never);
    return {};
  })
  .onRequest(acp.methods.agent.session.setConfigOption, (ctx) => {
    log({ event: 'set_config_option', params: ctx.params });
    return { configOptions: [] } as never;
  })
  .onNotification(acp.methods.agent.session.cancel, () => {
    log({ event: 'cancel' });
    cancelTurn?.();
  })
  .onRequest(acp.methods.agent.session.prompt, async (ctx) => {
    const blocks = (ctx.params.prompt ?? []) as unknown as Record<string, unknown>[];
    const turn = turnIndex;
    turnIndex += 1;
    const text = promptText(blocks as { type: string; text?: unknown }[]);
    const images = blocks.filter((b) => b.type === 'image').length;
    log({
      event: 'prompt',
      turn,
      text,
      images,
      blocks: blocks.map((b) => ({
        type: String(b.type),
        ...(typeof b.mimeType === 'string' ? { mimeType: b.mimeType } : {}),
        ...(typeof b.text === 'string' ? { text: b.text } : {}),
        ...(typeof b.data === 'string' ? { dataLength: b.data.length } : {}),
      })),
    });

    const planned = scenario.turns[turn];
    if (!planned) {
      log({ event: 'no_turn', turn });
      return { stopReason: 'end_turn', usage: USAGE } as never;
    }
    const mismatch = matchTurn(planned.when, { text, images });
    if (mismatch) {
      log({ event: 'turn_mismatch', turn, reason: mismatch });
      throw new acp.RequestError(SCENARIO_MISMATCH_CODE, `scenario turn ${turn}: ${mismatch}`);
    }

    let cancelled = false;
    let onCancel!: () => void;
    const cancelledPromise = new Promise<void>((resolve) => {
      onCancel = () => {
        cancelled = true;
        resolve();
      };
    });
    cancelTurn = onCancel;
    try {
      const result = await playTurn(ctx, planned.steps, cancelledPromise, () => cancelled);
      return {
        stopReason: cancelled ? 'cancelled' : result.stopReason,
        usage: USAGE,
      };
    } finally {
      cancelTurn = undefined;
    }
  })
  // Anything else the client might ask is not part of the scenario language.
  .onRequest('*', (ctx) => {
    throw new acp.RequestError(-32601, `Method not found: ${ctx.method}`);
  });

const connection = app.connect(
  acp.ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  ),
);

void connection.closed.then(async () => {
  await closeMcp();
  process.exit(0);
});
