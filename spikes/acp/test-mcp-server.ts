// SPIKE-02: minimal MCP server with one test tool.
//
// Two ways to serve it:
//   - stdio: `node test-mcp-server.ts` (the agent spawns it from `session/new`);
//   - HTTP:  `startHttpServer()` from the ACP client process, bound to 127.0.0.1,
//            random port, bearer token required.
//
// Every tool call is appended to the JSONL file in SPIKE_CALL_LOG, so the client can
// prove that the call reached *our* process, not only that the agent claimed it.

import { appendFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';

export const TOOL_NAME = 'report_image';

const ReportInput = z.object({
  background: z.string().min(1).max(40).describe('Background colour of the image, one word'),
  shape_color: z.string().min(1).max(40).describe('Colour of the shape in the centre, one word'),
});

function logCall(entry: unknown): void {
  const path = process.env.SPIKE_CALL_LOG;
  if (path) appendFileSync(path, JSON.stringify(entry) + '\n');
}

export function buildServer(transport: string): McpServer {
  const server = new McpServer({ name: 'tutor-spike', version: '0.0.0' });
  server.registerTool(
    TOOL_NAME,
    {
      title: 'Report image colours',
      description: 'Report what you see in the image the student attached. Call exactly once.',
      inputSchema: ReportInput,
    },
    async (args) => {
      // The SDK already validated args against the schema; invalid input never gets here
      // and the agent receives an `isError` tool result instead.
      logCall({ at: new Date().toISOString(), transport, tool: TOOL_NAME, args });
      return {
        content: [{ type: 'text', text: `ok: recorded ${args.background}/${args.shape_color}` }],
      };
    },
  );
  return server;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function tokenMatches(header: string | undefined, token: string): boolean {
  const expected = Buffer.from(`Bearer ${token}`);
  const got = Buffer.from(header ?? '');
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export interface HttpHandle {
  url: string;
  token: string;
  close(): Promise<void>;
}

/** Streamable HTTP MCP endpoint on 127.0.0.1:<random>/mcp with a per-run bearer token. */
export async function startHttpServer(): Promise<HttpHandle> {
  const token = randomBytes(24).toString('hex');
  const handler = createMcpHandler(() => buildServer('http'));
  const server: Server = createServer((req, res) => {
    void (async () => {
      if (!tokenMatches(req.headers.authorization, token)) {
        res.writeHead(401).end();
        return;
      }
      const body = await readBody(req);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(', '));
      }
      const request = new Request(`http://127.0.0.1${req.url ?? '/'}`, {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : new Uint8Array(body),
      });
      const response = await handler.fetch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) {
        for await (const chunk of response.body) res.write(chunk);
      }
      res.end();
    })().catch((err: unknown) => {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(err));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no TCP address');
  return {
    url: `http://127.0.0.1:${addr.port}/mcp`,
    token,
    close: async () => {
      await handler.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  logCall({
    at: new Date().toISOString(),
    transport: 'stdio',
    event: 'server-started',
    pid: process.pid,
  });
  serveStdio(() => buildServer('stdio'), {
    onerror: (e) => process.stderr.write(`[mcp] ${e.message}\n`),
  });
}
