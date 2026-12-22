// fake ACP agent -> ACP client -> real stdio MCP server -> IPC socket -> stand-in board broker.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  parseIpcRequest,
  type AgentSession,
  type BoardCommand,
  type BoardCommandResult,
} from '@tutor/contracts';
import { loggedImageCount, logEntries } from '@tutor/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createToolAllowlistHandler } from '../src/index.js';
import { collect, fakeProvider, harness, type Harness } from './helpers.js';

const resolveHook = createRequire(import.meta.url).resolve('@tutor/mcp-server/ts-resolve');
const serverFile = fileURLToPath(new URL('./fixtures/board-mcp-server.ts', import.meta.url));

let h: Harness;
let socketDir: string;
let address: string;
let server: Server;
const sockets: Socket[] = [];
const sessions: AgentSession[] = [];
let commands: BoardCommand[];
let answer: (command: BoardCommand) => BoardCommandResult;

beforeEach(async () => {
  h = harness();
  commands = [];
  socketDir = mkdtempSync(join(tmpdir(), 'tb-'));
  address =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\tutor-test-${randomBytes(8).toString('hex')}`
      : join(socketDir, 'b.sock');
  server = createServer((socket) => {
    sockets.push(socket);
    createInterface({ input: socket }).on('line', (line) => {
      const parsed = parseIpcRequest('board:command', JSON.parse(line));
      if (!parsed.ok) throw new Error('the MCP server sent an invalid board:command');
      const { requestId, command } = parsed.data;
      commands.push(command);
      socket.write(`${JSON.stringify({ requestId, result: answer(command) })}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(address, resolve));
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.kill()));
  for (const socket of sockets.splice(0)) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  h.cleanup();
  rmSync(socketDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function runTurn(tools: { name: string; input: Record<string, unknown> }[]) {
  const provider = fakeProvider(h, {
    scenario: { turns: [{ steps: tools.map((t) => ({ do: 'tool' as const, ...t })) }] },
  });
  const session = await provider.spawn({
    mcpServers: [
      {
        name: 'tutor',
        transport: 'stdio',
        command: {
          command: process.execPath,
          args: ['--import', pathToFileURL(resolveHook).href, serverFile],
          env: { TUTOR_TEST_BOARD: address },
        },
      },
    ],
    onPermissionRequest: createToolAllowlistHandler('tutor'),
  });
  sessions.push(session);
  const events = collect(session);
  const result = await session.prompt([{ type: 'text', text: 'explain' }]);
  const log = h.agents[0]?.log() ?? [];
  return { result, events, log, calls: logEntries(log, 'mcp_call') };
}

describe('board tools end to end', () => {
  it('places three primitives and an answer frame on the board', async () => {
    let next = 0;
    answer = (command) => ({
      ok: true,
      data: { method: command.method as 'add', output: { id: `el-${++next}` } },
    });

    const { result, events, log, calls } = await runTurn([
      { name: 'board_add_frame', input: { element: { frame: 'Step 1' } } },
      { name: 'board_add_text', input: { frameId: 'el-1', element: { text: 'Y = C + I' } } },
      { name: 'board_add_curve', input: { frameId: 'el-1', element: { curve: 'demand' } } },
      {
        name: 'board_add_answer_frame',
        input: { frameId: 'el-1', element: { answer: 'task-1', check: 'number' } },
      },
    ]);

    expect(result.stopReason).toBe('end_turn');
    expect(calls.map((c) => [c.tool, c.isError, c.result])).toEqual([
      ['board_add_frame', false, { id: 'el-1' }],
      ['board_add_text', false, { id: 'el-2' }],
      ['board_add_curve', false, { id: 'el-3' }],
      ['board_add_answer_frame', false, { id: 'el-4' }],
    ]);
    expect(commands.map((c) => c.method)).toEqual(['add', 'add', 'add', 'add']);
    expect(commands.map((c) => Object.keys((c.input as { element: object }).element)[0])).toEqual([
      'frame',
      'text',
      'curve',
      'answer',
    ]);
    expect(
      events.filter((e) => e.type === 'tool_call_update' && e.status === 'completed'),
    ).toHaveLength(4);
    expect(loggedImageCount(log)).toBe(0);
  }, 30_000);

  it('turns malformed input and board failures into tool errors without touching more', async () => {
    answer = () => ({ ok: false, error: { code: 'internal', message: 'renderer stack trace' } });

    const { result, calls } = await runTurn([
      { name: 'board_add_text', input: { element: { text: 'no frame id' } } },
      { name: 'board_add_frame', input: { element: { frame: 'Step 1', x: 10 } } },
      { name: 'board_add_frame', input: { element: { frame: 'Step 1' } } },
    ]);

    expect(result.stopReason).toBe('end_turn');
    expect(calls.map((c) => c.isError)).toEqual([true, true, true]);
    expect(JSON.stringify(calls[0]?.result)).toContain('frameId');
    expect(JSON.stringify(calls[2]?.result)).toContain('The board command failed.');
    expect(JSON.stringify(calls[2]?.result)).not.toContain('stack trace');
    // Only the valid call reached the board.
    expect(commands).toHaveLength(1);
  }, 30_000);
});
