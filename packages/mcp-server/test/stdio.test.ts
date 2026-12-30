// The package really runs as a stdio MCP process: SDK client over a child process, a clean
// stdout, and no server started by merely importing the package.
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { describe, expect, it } from 'vitest';
import { M1_TOOL_NAMES } from '../src/index.js';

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

async function expectToolRejected(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<void> {
  try {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, `expected ${name} to fail`).toBe(true);
  } catch (error) {
    expect(error, `expected ${name} to reject with an Error`).toBeInstanceOf(Error);
  }
}

describe('tutor-mcp as a stdio process', () => {
  it('serves only M1 tools by default and answers host tools with not_available', async () => {
    const SECRET_NUMBER = '827364.5519';
    const SECRET_HINT = 'HINT-stdio-secret-42';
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
      expect(tools.map((t) => t.name)).toEqual(M1_TOOL_NAMES);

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

      const taskRes = await client.callTool({
        name: 'lesson_set_micro_task',
        arguments: {
          task: {
            id: 'task-1',
            conceptId: 'concept-a',
            prompt: 'Compute equilibrium price.',
            check: 'number',
            expectedAnswer: { check: 'number', value: Number(SECRET_NUMBER) },
            hints: [{ level: 'hint', text: SECRET_HINT }],
          },
        },
      });
      expect(taskRes.isError).toBe(true);
      expect(JSON.stringify(taskRes.content)).toContain('[not_available]');
      expect(JSON.stringify(taskRes.content)).not.toContain(SECRET_NUMBER);
      expect(JSON.stringify(taskRes.content)).not.toContain(SECRET_HINT);

      const verdictRes = await client.callTool({
        name: 'submit_verdict',
        arguments: {
          taskId: 'task-1',
          frameId: 'answer-1',
          status: 'partial',
          summary: 'Direction is right.',
        },
      });
      expect(verdictRes.isError).toBe(true);
      expect(JSON.stringify(verdictRes.content)).toContain('[not_available]');

      await expectToolRejected(client, 'board_annotate', {
        annotate: 'el-1',
        kind: 'highlight',
      });
      await expectToolRejected(client, 'search_materials', { query: 'elasticity' });
    } finally {
      await client.close();
    }
    expect(errors).toEqual([]);
    expect(stderr).toContain('board_add_frame: bridge_error');
    expect(stderr).toContain('lesson_set_micro_task: not_available');
    expect(stderr).toContain('submit_verdict: not_available');
    expect(stderr).not.toContain('SECRET-frame-title');
    expect(stderr).not.toContain(SECRET_NUMBER);
    expect(stderr).not.toContain(SECRET_HINT);
  }, 30_000);

  it('rejects malformed graphs and plans over MCP before invoking the session handlers', async () => {
    const script = [
      `import { createUnconfiguredBoardBridge, startStdioServer } from ${JSON.stringify(INDEX)};`,
      'let writes = 0;',
      'startStdioServer({',
      '  bridge: createUnconfiguredBoardBridge(),',
      '  learningTools: {',
      '    concepts_save: async ({ courseId }) => ({ courseId, saved: true, conceptCount: ++writes, edgeCount: 0 }),',
      '    plan_save: async ({ courseId }) => ({ courseId, saved: true, itemCount: ++writes, lockedCount: 0 }),',
      '  },',
      '});',
    ].join('\n');
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', HOOK, '--input-type=module', '-e', script],
      stderr: 'pipe',
    });
    const client = new Client({ name: 'learning-test', version: '0.0.0' });
    await client.connect(transport);
    try {
      const course = { courseId: 'course-1', version: 1 };
      const node = { id: 'concept-a', title: 'Concept A' };
      const item = { id: 'item-1', topic: 'Topic', conceptIds: [node.id], order: 0 };
      const invalidGraph = await client.callTool({
        name: 'concepts_save',
        arguments: { ...course, concepts: [node, node], edges: [] },
      });
      const invalidPlan = await client.callTool({
        name: 'plan_save',
        arguments: { ...course, items: [item, { ...item, id: 'item-2' }] },
      });
      expect(invalidGraph.isError).toBe(true);
      expect(JSON.stringify(invalidGraph.content)).toContain('duplicate concept id');
      expect(invalidPlan.isError).toBe(true);
      expect(JSON.stringify(invalidPlan.content)).toContain('duplicate plan item order');
      const valid = await client.callTool({
        name: 'concepts_save',
        arguments: { ...course, concepts: [node], edges: [] },
      });
      expect(valid.structuredContent).toMatchObject({ saved: true, conceptCount: 1 });
    } finally {
      await client.close();
    }
  }, 30_000);

  it('serves a custom tool list to the SDK client and rejects tools outside it', async () => {
    const script = [
      `import { createUnconfiguredBoardBridge, startStdioServer } from ${JSON.stringify(INDEX)};`,
      'startStdioServer({',
      '  bridge: createUnconfiguredBoardBridge(),',
      "  tools: ['board_add_frame', 'board_annotate'],",
      '});',
    ].join('\n');
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', HOOK, '--input-type=module', '-e', script],
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    const client = new Client({ name: 'stdio-custom-test', version: '0.0.0' });
    const errors: Error[] = [];
    client.onerror = (error) => errors.push(error);
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(['board_add_frame', 'board_annotate']);

      const allowed = await client.callTool({
        name: 'board_annotate',
        arguments: { annotate: 'el-1', kind: 'highlight' },
      });
      expect(allowed.isError).toBe(true);
      expect(allowed.content).toEqual([
        {
          type: 'text',
          text: '[bridge_error] Tool "board_annotate": The board is not available.',
        },
      ]);

      await expectToolRejected(client, 'lesson_set_micro_task', {
        task: {
          id: 'task-1',
          conceptId: 'concept-a',
          prompt: 'Compute equilibrium price.',
          check: 'number',
          expectedAnswer: { check: 'number', value: 42 },
        },
      });
    } finally {
      await client.close();
    }
    expect(errors).toEqual([]);
    expect(stderr).toContain('board_annotate: bridge_error');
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
