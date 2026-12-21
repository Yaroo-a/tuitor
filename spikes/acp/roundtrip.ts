// SPIKE-02/03: ACP client -> ACP agent (agy, Claude Code, Codex) -> our MCP server roundtrip.
//
//   node roundtrip.ts [--provider agy|claude|codex] [--agent-json '{...}'] [--isolate]
//                     [--transport stdio|http] [--no-image] [--init-only] [--deny]
//                     [--effort low|""] [--timeout 180] [--cancel-grace 10]
//
// The agent is a structure {command, args, env} from --agent-json / SPIKE_ACP_AGENT or a
// --provider preset (providers.ts), never a shell string. Every JSON-RPC message is written (redacted) to
// out/<run>/wire.jsonl; the MCP server writes the calls it actually received to
// out/<run>/calls.jsonl; a short summary goes to stdout and out/<run>/summary.json.
//
// Cost: --init-only makes no model call. A full run is ONE short prompt.

import { spawn } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  existsSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as acp from '@agentclientprotocol/sdk/unstable';
import { makeTestPng } from './make-png.ts';
import { isOurTool } from './permission.ts';
import { agentEnv, resolveProvider } from './providers.ts';
import { TOOL_NAME, startHttpServer, type HttpHandle } from './test-mcp-server.ts';

const here = dirname(fileURLToPath(import.meta.url));
const MCP_SERVER_NAME = 'tutor-spike';

const { values: opts } = parseArgs({
  options: {
    transport: { type: 'string', default: 'stdio' },
    provider: { type: 'string', default: 'agy' },
    'agent-json': { type: 'string' },
    // Keep the user's own agent setup (settings, skills, MCP servers) out of the session.
    isolate: { type: 'boolean', default: false },
    'no-image': { type: 'boolean', default: false },
    'init-only': { type: 'boolean', default: false },
    // Reject even our own tool: shows what the agent does after a denied permission.
    deny: { type: 'boolean', default: false },
    // Turn timeout: then session/cancel, then --cancel-grace seconds, then kill the agent.
    timeout: { type: 'string', default: '180' },
    'cancel-grace': { type: 'string', default: '10' },
    // Cheapest reasoning level of the provider by default; empty string keeps the agent's default.
    effort: { type: 'string' },
  },
});
if (opts.transport !== 'stdio' && opts.transport !== 'http') {
  throw new Error(`--transport must be stdio or http, got ${opts.transport}`);
}

const provider = resolveProvider({
  provider: opts.provider,
  agentJson: opts['agent-json'],
  isolate: opts.isolate,
});
const runId =
  `${new Date().toISOString().replace(/[:.]/g, '-')}-${provider.id}-${opts.transport}` +
  (opts.isolate ? '-isolated' : '');
const outDir = join(here, 'out', runId);
mkdirSync(outDir, { recursive: true });
const wireLog = join(outDir, 'wire.jsonl');
const callLog = join(outDir, 'calls.jsonl');
// Empty workspace: the agent has nothing to read or edit besides our MCP tool.
const sessionCwd = mkdtempSync(join(tmpdir(), 'spike-acp-cwd-'));

let httpHandle: HttpHandle | undefined;
const secrets: string[] = [];
const home = homedir();

function redact(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, v: unknown) => {
      if (typeof v !== 'string') return v;
      if (key === 'data' && v.length > 64) return `<base64 ${v.length} chars>`;
      let s = v;
      for (const secret of secrets) s = s.split(secret).join('<redacted>');
      // Account e-mails (Claude's adapter reports them in auth status) and home paths.
      s = s.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>');
      if (home) s = s.split(home).join('~');
      return s;
    }),
  );
}

function wire(dir: '->' | '<-', msg: unknown): void {
  appendFileSync(wireLog, JSON.stringify({ t: Date.now(), dir, msg: redact(msg) }) + '\n');
}

/** Tap an ACP stream so every message in both directions lands in wire.jsonl. */
function tap(stream: acp.Stream): acp.Stream {
  const inbound = new TransformStream<acp.AnyMessage, acp.AnyMessage>({
    transform(msg, ctl) {
      wire('<-', msg);
      ctl.enqueue(msg);
    },
  });
  const outbound = new TransformStream<acp.AnyMessage, acp.AnyMessage>({
    transform(msg, ctl) {
      wire('->', msg);
      ctl.enqueue(msg);
    },
  });
  void stream.readable.pipeTo(inbound.writable).catch(() => {});
  void outbound.readable.pipeTo(stream.writable).catch(() => {});
  return { readable: inbound.readable, writable: outbound.writable };
}

// ---- summary collected during the run ----
const summary = {
  runId,
  provider: provider.id,
  // Only the program name: args/env can hold home paths.
  command: provider.agent.command.split(/[\\/]/).pop(),
  isolate: opts.isolate,
  transport: opts.transport,
  image: !opts['no-image'],
  initialize: undefined as unknown,
  authMethods: undefined as unknown,
  sessionNew: undefined as unknown,
  quota: undefined as unknown,
  setConfig: undefined as unknown,
  setMode: undefined as unknown,
  availableCommands: undefined as unknown,
  authStatus: undefined as unknown,
  sessionNewRetries: 0,
  quotaUpdates: [] as unknown[],
  turnMs: undefined as number | undefined,
  updateCounts: {} as Record<string, number>,
  toolCalls: [] as unknown[],
  permissionRequests: [] as unknown[],
  usageUpdates: [] as unknown[],
  agentText: '',
  stopReason: undefined as unknown,
  promptResponse: undefined as unknown,
  mcpCallsReceived: [] as unknown[],
  errors: [] as unknown[],
  stderrTail: '',
};

function errorInfo(err: unknown): unknown {
  if (err instanceof acp.RequestError)
    return { code: err.code, message: err.message, data: err.data };
  if (err instanceof Error) return { message: err.message };
  return err;
}

/**
 * Claude's adapter refuses `session/new` with -32603 `org_config_required_unavailable` while
 * Claude Code is still fetching an organisation's managed settings (Team/Enterprise plans).
 * It is transient: retry a few times with a short pause.
 */
async function newSessionWithRetry<T>(create: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await create();
    } catch (e) {
      const transient =
        e instanceof acp.RequestError &&
        (e.data as { startupFailureReason?: string } | undefined)?.startupFailureReason ===
          'org_config_required_unavailable';
      if (!transient || attempt >= 5) throw e;
      summary.sessionNewRetries = attempt;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

async function main(): Promise<void> {
  const { command, args, env } = provider.agent;
  const child = spawn(command, args, {
    cwd: sessionCwd,
    env: agentEnv(env),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  let stderr = '';
  child.stderr.on('data', (c: Buffer) => {
    stderr = (stderr + c.toString()).slice(-4000);
  });
  child.on('error', (e) => summary.errors.push({ spawn: e.message }));

  const stream = tap(
    acp.ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    ),
  );

  const app = acp
    .client({ name: 'tutor-spike' })
    .onNotification(acp.methods.client.session.update, ({ params }) => {
      const u = params.update;
      summary.updateCounts[u.sessionUpdate] = (summary.updateCounts[u.sessionUpdate] ?? 0) + 1;
      switch (u.sessionUpdate) {
        case 'agent_message_chunk':
          if (u.content.type === 'text') {
            summary.agentText += u.content.text;
            process.stdout.write(u.content.text);
          }
          break;
        case 'tool_call':
        case 'tool_call_update':
          summary.toolCalls.push(redact(u));
          break;
        case 'usage_update':
          summary.usageUpdates.push(u);
          break;
        case 'available_commands_update':
          summary.availableCommands = u.availableCommands.map((c) => c.name);
          break;
        default:
          break;
      }
    })
    .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
      // Policy under test: allow only our MCP tool (by exact identity), once; reject the rest.
      const ours =
        !opts.deny && isOurTool(params.toolCall, [{ server: MCP_SERVER_NAME, tool: TOOL_NAME }]);
      const pick = params.options.find((o) => o.kind === (ours ? 'allow_once' : 'reject_once'));
      summary.permissionRequests.push({
        toolCall: redact(params.toolCall),
        options: params.options,
        decided: pick?.optionId ?? 'cancelled',
      });
      if (!pick) return { outcome: { outcome: 'cancelled' } };
      return { outcome: { outcome: 'selected', optionId: pick.optionId } };
    })
    .onNotification('*', ({ method, params }) => {
      // Claude's adapter pushes account status (plan, org, e-mail). Keep only the state.
      if (method === 'auth/status_update' || method === '_auth/status_update') {
        const state = (params as { state?: unknown } | undefined)?.state;
        if (state !== undefined) summary.authStatus = state;
        return;
      }
      // Claude's adapter pushes plan usage (5-hour / weekly meters) unasked; agy has no quota.
      if (method === 'quota/status_update') {
        summary.quotaUpdates.push(params);
        return;
      }
      summary.errors.push({ unhandledNotification: method, params: redact(params) });
    });

  const timeoutMs = Number(opts.timeout) * 1000;
  const graceMs = Number(opts['cancel-grace']) * 1000;

  await app.connectWith(stream, async (ctx) => {
    const init = await ctx.request(acp.methods.agent.initialize, {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'tutor-spike', version: '0.0.0' },
    });
    summary.initialize = init;
    summary.authMethods = init.authMethods;

    const caps = init.agentCapabilities ?? {};
    if (caps.quota) {
      try {
        summary.quota = await ctx.request(acp.methods.agent.quota.status, {});
      } catch (e) {
        summary.errors.push({ quotaStatus: errorInfo(e) });
      }
    }

    let mcpServer: acp.McpServer;
    if (opts.transport === 'stdio') {
      mcpServer = {
        name: MCP_SERVER_NAME,
        command: process.execPath,
        args: [join(here, 'test-mcp-server.ts')],
        env: [{ name: 'SPIKE_CALL_LOG', value: callLog }],
      };
    } else {
      process.env.SPIKE_CALL_LOG = callLog;
      httpHandle = await startHttpServer();
      secrets.push(httpHandle.token);
      mcpServer = {
        type: 'http',
        name: MCP_SERVER_NAME,
        url: httpHandle.url,
        headers: [{ name: 'Authorization', value: `Bearer ${httpHandle.token}` }],
      };
    }

    let sessionId: string;
    let configOptions: acp.SessionConfigOption[] = [];
    try {
      const res = await newSessionWithRetry(() =>
        ctx.request(acp.methods.agent.session.new, {
          cwd: sessionCwd,
          mcpServers: [mcpServer],
          ...(provider.sessionMeta ? { _meta: provider.sessionMeta } : {}),
        }),
      );
      summary.sessionNew = redact(res);
      sessionId = res.sessionId;
      configOptions = res.configOptions ?? [];
      // Our permission policy only works if the agent asks. Claude's adapter starts in `auto`
      // (its own classifier approves tools) when the user's settings name no default mode,
      // so we force `default` whenever the agent offers it.
      const modes = res.modes;
      if (
        modes &&
        modes.currentModeId !== 'default' &&
        modes.availableModes.some((m) => m.id === 'default')
      ) {
        summary.setMode = {
          from: modes.currentModeId,
          res: await ctx.request(acp.methods.agent.session.setMode, {
            sessionId,
            modeId: 'default',
          }),
        };
      }
    } catch (e) {
      summary.errors.push({ sessionNew: errorInfo(e) });
      return;
    }
    if (opts['init-only']) return;

    // Cheapest reasoning effort, only if the agent exposes that config option.
    const effortValue = opts.effort ?? provider.effort?.value;
    const effortId = provider.effort?.configId;
    if (effortValue && effortId) {
      if (configOptions.some((o) => o.id === effortId)) {
        try {
          summary.setConfig = await ctx.request(acp.methods.agent.session.setConfigOption, {
            sessionId,
            configId: effortId,
            value: effortValue,
          });
        } catch (e) {
          summary.errors.push({ setConfigOption: errorInfo(e) });
        }
      } else {
        summary.setConfig = { skipped: `no config option ${effortId}` };
      }
    }

    const prompt: acp.ContentBlock[] = [
      {
        type: 'text',
        text:
          `Look at the attached image. Call the MCP tool \`${TOOL_NAME}\` exactly once with the ` +
          'background colour and the colour of the square, then reply with one short sentence. ' +
          'Do not use any other tools.',
      },
    ];
    if (!opts['no-image']) {
      prompt.push({ type: 'image', mimeType: 'image/png', data: makeTestPng().toString('base64') });
    }

    // Timeout chain: turn timeout -> session/cancel -> grace -> SIGTERM -> 3 s -> SIGKILL.
    // A hung agent must never hold the lesson hostage (agy once hung 190 s after a tool result).
    const timers: NodeJS.Timeout[] = [];
    timers.push(
      setTimeout(() => {
        summary.errors.push({ timeout: `${opts.timeout}s, sent session/cancel` });
        void ctx.notify(acp.methods.agent.session.cancel, { sessionId });
        timers.push(
          setTimeout(() => {
            summary.errors.push({ cancelGrace: `${opts['cancel-grace']}s, killing agent` });
            child.kill('SIGTERM');
            timers.push(setTimeout(() => child.kill('SIGKILL'), 3000));
          }, graceMs),
        );
      }, timeoutMs),
    );
    const started = Date.now();
    try {
      const outcome = await Promise.race([
        ctx.request(acp.methods.agent.session.prompt, { sessionId, prompt }),
        exited.then(() => 'exited' as const),
      ]);
      if (outcome === 'exited') {
        summary.errors.push({ prompt: 'agent process exited before the turn ended' });
      } else {
        summary.promptResponse = outcome;
        summary.stopReason = outcome.stopReason;
      }
    } catch (e) {
      summary.errors.push({ prompt: errorInfo(e) });
    } finally {
      summary.turnMs = Date.now() - started;
      for (const t of timers) clearTimeout(t);
    }
  });

  child.kill('SIGTERM');
  await httpHandle?.close();
  summary.stderrTail = String(redact(stderr));
  if (existsSync(callLog)) {
    summary.mcpCallsReceived = readFileSync(callLog, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as unknown);
  }
}

try {
  await main();
} catch (e) {
  summary.errors.push({ fatal: errorInfo(e) });
}
writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write(
  '\n\n' + JSON.stringify({ ...summary, initialize: '<see summary.json>' }, null, 2) + '\n',
);
process.stdout.write(`\nartifacts: ${outDir}\n`);
process.exit(summary.errors.length === 0 ? 0 : 1);
