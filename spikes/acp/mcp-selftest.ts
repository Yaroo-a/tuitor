// Offline self-test of test-mcp-server.ts over stdio and HTTP (no agent, no model):
// initialize -> tools/list -> tools/call valid -> tools/call invalid -> HTTP without token.
//   node mcp-selftest.ts

import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { TOOL_NAME, startHttpServer } from './test-mcp-server.ts';

const here = dirname(fileURLToPath(import.meta.url));
const PROTOCOL = '2025-06-18'; // the 2025-era handshake most agent MCP clients still use

const requests = [
  {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'selftest', version: '0' },
    },
  },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: TOOL_NAME, arguments: { background: 'red', shape_color: 'blue' } },
  },
  {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: TOOL_NAME, arguments: { background: 42 } },
  },
];

function check(label: string, cond: boolean, detail: unknown): void {
  process.stdout.write(
    `${cond ? 'PASS' : 'FAIL'} ${label}${cond ? '' : ' ' + JSON.stringify(detail)}\n`,
  );
  if (!cond) process.exitCode = 1;
}

type Rpc = { id?: number; result?: Record<string, unknown>; error?: unknown };

function verify(transport: string, byId: Map<number, Rpc>): void {
  const tools = (byId.get(2)?.result?.tools ?? []) as { name: string }[];
  check(
    `${transport}: tools/list has ${TOOL_NAME}`,
    tools.some((t) => t.name === TOOL_NAME),
    byId.get(2),
  );
  check(
    `${transport}: valid call ok`,
    byId.get(3)?.result?.isError !== true && !byId.get(3)?.error,
    byId.get(3),
  );
  const bad = byId.get(4);
  check(
    `${transport}: invalid input -> isError tool result`,
    bad?.result?.isError === true || Boolean(bad?.error),
    bad,
  );
}

async function stdio(): Promise<void> {
  const child = spawn(process.execPath, [join(here, 'test-mcp-server.ts')], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const byId = new Map<number, Rpc>();
  const rl = createInterface({ input: child.stdout });
  const done = new Promise<void>((resolve) => {
    rl.on('line', (line) => {
      const msg = JSON.parse(line) as Rpc;
      if (typeof msg.id === 'number') byId.set(msg.id, msg);
      if (byId.size === 4) resolve();
    });
  });
  for (const r of requests) child.stdin.write(JSON.stringify(r) + '\n');
  await Promise.race([done, new Promise((r) => setTimeout(r, 5000))]);
  child.kill();
  verify('stdio', byId);
}

async function http(): Promise<void> {
  const h = await startHttpServer();
  const unauth = await fetch(h.url, { method: 'POST', body: '{}' });
  check('http: request without token -> 401', unauth.status === 401, unauth.status);
  const byId = new Map<number, Rpc>();
  for (const r of requests) {
    const res = await fetch(h.url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${h.token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': PROTOCOL,
      },
      body: JSON.stringify(r),
    });
    const text = await res.text();
    if (r.id === undefined) continue;
    const json = text.startsWith('{')
      ? text
      : (text
          .split('\n')
          .find((l) => l.startsWith('data:'))
          ?.slice(5) ?? '{}');
    const msg = JSON.parse(json) as Rpc;
    byId.set(r.id, msg);
  }
  await h.close();
  verify('http', byId);
}

await stdio();
await http();
