// Mock MCP server over stdio: stands in for the tutor MCP server when a test needs the fake agent
// to make real MCP calls without the board. Each tool accepts any object, returns
// `{ ok: true, echo: <input> }` and appends the call to the record file.
//
//   node mock-mcp-server.ts --tools board_add_text,board_add_frame [--record <calls.jsonl>]
//
// stdout is the MCP stream; diagnostics go to stderr. Node runs this file directly (type
// stripping): erasable TypeScript only.
import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';

const { values: opts } = parseArgs({
  options: {
    tools: { type: 'string', default: '' },
    record: { type: 'string' },
  },
});

const names = (opts.tools ?? '').split(',').filter((n) => n !== '');

serveStdio(
  () => {
    const server = new McpServer({ name: 'tutor-mock-mcp', version: '0.0.0' });
    for (const name of names) {
      server.registerTool(
        name,
        {
          description: `Mock of ${name}: echoes its input.`,
          inputSchema: z.looseObject({}),
          outputSchema: z.looseObject({ ok: z.boolean() }),
        },
        (args: Record<string, unknown>) => {
          if (opts.record)
            appendFileSync(opts.record, JSON.stringify({ tool: name, input: args }) + '\n');
          return {
            content: [{ type: 'text', text: 'ok' }],
            structuredContent: { ok: true, echo: args },
          };
        },
      );
    }
    return server;
  },
  { onerror: (error: Error) => process.stderr.write(`[mock-mcp] ${error.message}\n`) },
);
