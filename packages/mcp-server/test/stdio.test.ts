// The package really runs as a stdio MCP process: SDK client over a child process, a clean
// stdout, and no server started by merely importing the package.
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { MCP_TOOL_NAMES } from '@tutor/contracts';
import { describe, expect, it } from 'vitest';

const file = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const BIN = file('../bin/tutor-mcp.mjs');
const HOOK = pathToFileURL(file('../bin/ts-resolve.mjs')).href;
const INDEX = pathToFileURL(file('../src/index.ts')).href;

/** Runs `node <args>`, feeds `input`, closes stdin once `until` holds, returns the streams. */
function run(
  args: string[],
  input: string,
  until: (stdout: string) => boolean,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`timed out; stderr: ${stderr}`));
    }, 20_000);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (until(stdout)) child.stdin.end();
    });
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });
    if (input) child.stdin.write(input);
  });
}

describe('tutor-mcp as a stdio process', () => {
  it('serves the catalog to the SDK client and answers board calls with a generic error', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN],
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    const client = new Client({ name: 'stdio-test', version: '0.0.0' });
    const errors: Error[] = [];
    client.onerror = (error) => errors.push(error);
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(MCP_TOOL_NAMES);

      const result = await client.callTool({
        name: 'board_add_frame',
        arguments: { element: { frame: 'SECRET-frame-title' } },
      });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([
        {
          type: 'text',
          text: '[bridge_error] Tool "board_add_frame": The board is not available.',
        },
      ]);

      const invalid = await client.callTool({
        name: 'board_add_frame',
        arguments: { element: { frame: 'Step 1', x: 10 } },
      });
      expect(invalid.isError).toBe(true);
      expect(JSON.stringify(invalid.content)).toContain('element');
    } finally {
      await client.close();
    }
    expect(errors).toEqual([]);
    expect(stderr).toContain('board_add_frame: bridge_error');
    expect(stderr).not.toContain('SECRET-frame-title');
  }, 30_000);

  it('writes only JSON-RPC to stdout', async () => {
    const request = (id: number, method: string, params: object): string =>
      `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
    const input =
      request(1, 'initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'raw', version: '0' },
      }) +
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n` +
      'this is not json\n' +
      request(2, 'tools/call', {
        name: 'board_add_frame',
        arguments: { element: { frame: 'Step 1' } },
      });

    const { stdout, code } = await run([BIN], input, (out) => out.includes('"id":2'));

    const lines = stdout.split('\n').filter((line) => line !== '');
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) expect(JSON.parse(line)).toMatchObject({ jsonrpc: '2.0' });
    expect(code).toBe(0);
  }, 30_000);

  it('does not start a server when the package is imported', async () => {
    const script = `await import(${JSON.stringify(INDEX)}); process.stderr.write('imported');`;
    // stdin stays open: a started server would keep the process alive and time out.
    const { stdout, stderr, code } = await run(
      ['--import', HOOK, '--input-type=module', '-e', script],
      '',
      () => false,
    );
    expect(stderr).toContain('imported');
    expect(stdout).toBe('');
    expect(code).toBe(0);
  }, 30_000);
});
