// SPIKE-02: ACP client -> `agy acp` (or any ACP agent) -> our MCP server roundtrip.
//
//   node roundtrip.ts [--transport stdio|http] [--no-image] [--init-only]
//                     [--deny] [--thought low] [--command "agy acp"] [--timeout 180]
//
// The agent command comes from --command or SPIKE_ACP_COMMAND (default `agy acp`),
// never hardcoded elsewhere. Every JSON-RPC message is written (redacted) to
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
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as acp from '@agentclientprotocol/sdk/unstable';
import { makeTestPng } from './make-png.ts';
import { TOOL_NAME, startHttpServer, type HttpHandle } from './test-mcp-server.ts';

const here = dirname(fileURLToPath(import.meta.url));
const MCP_SERVER_NAME = 'tutor-spike';

const { values: opts } = parseArgs({
  options: {
    transport: { type: 'string', default: 'stdio' },
    command: { type: 'string', default: process.env.SPIKE_ACP_COMMAND ?? 'agy acp' },
    'no-image': { type: 'boolean', default: false },
    'init-only': { type: 'boolean', default: false },
    // Reject even our own tool: shows what the agent does after a denied permission.
    deny: { type: 'boolean', default: false },
    timeout: { type: 'string', default: '180' },
    // Cheapest reasoning level by default; empty string keeps the agent's default.
    thought: { type: 'string', default: 'low' },
  },
});
if (opts.transport !== 'stdio' && opts.transport !== 'http') {
  throw new Error(`--transport must be stdio or http, got ${opts.transport}`);
}

const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${opts.transport}`;
const outDir = join(here, 'out', runId);
mkdirSync(outDir, { recursive: true });
const wireLog = join(outDir, 'wire.jsonl');
const callLog = join(outDir, 'calls.jsonl');
// Empty workspace: the agent has nothing to read or edit besides our MCP tool.
const sessionCwd = mkdtempSync(join(tmpdir(), 'spike-acp-cwd-'));

let httpHandle: HttpHandle | undefined;
const secrets: string[] = [];

function redact(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, v: unknown) => {
      if (typeof v !== 'string') return v;
      if (key === 'data' && v.length > 64) return `<base64 ${v.length} chars>`;
      let s = v;
      for (const secret of secrets) s = s.split(secret).join('<redacted>');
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
  command: opts.command,
  transport: opts.transport,
  image: !opts['no-image'],
  initialize: undefined as unknown,
  authMethods: undefined as unknown,
  sessionNew: undefined as unknown,
  quota: undefined as unknown,
  setConfig: undefined as unknown,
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

async function main(): Promise<void> {
  const [cmd, ...args] = opts.command.split(/\s+/).filter(Boolean);
  if (!cmd) throw new Error('empty --command');
  const child = spawn(cmd, args, { cwd: sessionCwd, stdio: ['pipe', 'pipe', 'pipe'] });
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
        default:
          break;
      }
    })
    .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
      // Policy under test: allow only our MCP tool, once; reject everything else.
      const blob = JSON.stringify(params.toolCall);
      const ours = !opts.deny && (blob.includes(TOOL_NAME) || blob.includes(MCP_SERVER_NAME));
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
      summary.errors.push({ unhandledNotification: method, params: redact(params) });
    });

  const timeoutMs = Number(opts.timeout) * 1000;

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
    try {
      const res = await ctx.request(acp.methods.agent.session.new, {
        cwd: sessionCwd,
        mcpServers: [mcpServer],
      });
      summary.sessionNew = redact(res);
      sessionId = res.sessionId;
    } catch (e) {
      summary.errors.push({ sessionNew: errorInfo(e) });
      return;
    }
    if (opts['init-only']) return;

    if (opts.thought) {
      try {
        summary.setConfig = await ctx.request(acp.methods.agent.session.setConfigOption, {
          sessionId,
          configId: 'thought_level',
          value: opts.thought,
        });
      } catch (e) {
        summary.errors.push({ setConfigOption: errorInfo(e) });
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

    const timer = setTimeout(() => {
      summary.errors.push({ timeout: `${opts.timeout}s, sent session/cancel` });
      void ctx.notify(acp.methods.agent.session.cancel, { sessionId });
    }, timeoutMs);
    try {
      const res = await ctx.request(acp.methods.agent.session.prompt, { sessionId, prompt });
      summary.promptResponse = res;
      summary.stopReason = res.stopReason;
    } catch (e) {
      summary.errors.push({ prompt: errorInfo(e) });
    } finally {
      clearTimeout(timer);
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
