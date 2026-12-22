import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname } from 'node:path';
import type { BoardCommand, BoardCommandResult } from '@tutor/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostToolRequest, HostToolResult } from '@tutor/mcp-server';
import { BoardCommandBroker, DEFAULT_BOARD_COMMAND_TIMEOUT_MS } from './board-command-broker.js';
import {
  BOARD_TIMEOUT_TEXT,
  BoardIpcServer,
  createBrokerCommandHandler,
  type HostToolHandler,
} from './board-ipc-server.js';
import { encodeMessage } from './board-ipc-protocol.js';
import type { PushTarget } from './ipc.js';
import { createMemoryLogger } from './logger.js';
import { connectBoardClient, MCP_BOARD_TIMEOUT_MS } from './mcp/board-client.js';

const frame: BoardCommand = { method: 'add', input: { element: { frame: 'Step 1' } } };
const added: BoardCommandResult = { ok: true, data: { method: 'add', output: { id: 'frame-1' } } };

const servers: BoardIpcServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function startServer(
  handleCommand = vi.fn((_c: BoardCommand) => Promise.resolve(added)),
  authTimeoutMs?: number,
) {
  const logger = createMemoryLogger();
  const server = new BoardIpcServer({
    handleCommand,
    logger,
    ...(authTimeoutMs ? { authTimeoutMs } : {}),
  });
  servers.push(server);
  const address = await server.listen();
  return { server, address, logger, handleCommand };
}

/** Raw socket: resolves when the server closes it. */
function rawClient(address: string, lines: string[]): Promise<'closed'> {
  return new Promise((resolve) => {
    const socket = connect(address, () => {
      for (const line of lines) socket.write(line);
    });
    socket.on('error', () => undefined);
    socket.on('close', () => resolve('closed'));
  });
}

describe('BoardIpcServer + MCP board client', () => {
  it('relays an MCP board command to main and the result back (round trip)', async () => {
    const { server, address, handleCommand, logger } = await startServer();
    const token = server.openSession();
    const client = await connectBoardClient({ address, token, logError: () => undefined });
    await expect(client.bridge.request(frame)).resolves.toEqual(added);
    expect(handleCommand).toHaveBeenCalledWith(frame);
    expect(server.connectionCount).toBe(1);
    // The token never reaches the log, even if some message carried it.
    logger.info('x', `t=${token}`);
    expect(logger.lines.join('\n')).not.toContain(token);
    client.close();
    await client.closed;
  });

  it('listens on a local socket only: a private dir (POSIX) or a named pipe (Windows)', async () => {
    const { server, address } = await startServer();
    if (process.platform === 'win32') {
      expect(address).toMatch(/^\\\\\.\\pipe\\tutor-board-[0-9a-f]{32}$/);
    } else {
      expect(existsSync(address)).toBe(true);
      const { statSync } = await import('node:fs');
      expect(statSync(dirname(address)).mode & 0o777).toBe(0o700);
    }
    await server.close();
    if (process.platform !== 'win32') expect(existsSync(dirname(address))).toBe(false);
  });

  it('drops a connection with a wrong token and never runs its commands', async () => {
    const { server, address, handleCommand } = await startServer();
    server.openSession();
    const closed = await rawClient(address, [
      encodeMessage({ t: 'hello', token: '0'.repeat(64) }),
      encodeMessage({ t: 'command', requestId: 'r1', command: frame }),
    ]);
    expect(closed).toBe('closed');
    expect(handleCommand).not.toHaveBeenCalled();
  });

  it('drops a command sent before hello, garbage, and silent connections', async () => {
    const { server, address, handleCommand } = await startServer(undefined, 100);
    server.openSession();
    await rawClient(address, [encodeMessage({ t: 'command', requestId: 'r1', command: frame })]);
    await rawClient(address, ['{not json\n']);
    await rawClient(address, []); // no hello: auth timeout
    expect(handleCommand).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(server.connectionCount).toBe(0));
  });

  it('refuses connections when no session is open and after revoke', async () => {
    const { server, address } = await startServer();
    await expect(rawClient(address, [])).resolves.toBe('closed');
    const token = server.openSession();
    const client = await connectBoardClient({ address, token, logError: () => undefined });
    await client.bridge.request(frame);
    server.revokeSession();
    await client.closed;
    await expect(client.bridge.request(frame)).rejects.toThrow(/disposed/);
    const stale = await rawClient(address, [encodeMessage({ t: 'hello', token })]);
    expect(stale).toBe('closed');
  });

  it('a new session token invalidates the previous one', async () => {
    const { server, address, handleCommand } = await startServer();
    const first = server.openSession();
    const old = await connectBoardClient({ address, token: first, logError: () => undefined });
    const second = server.openSession();
    await old.closed;
    const fresh = await connectBoardClient({ address, token: second, logError: () => undefined });
    await expect(fresh.bridge.request(frame)).resolves.toEqual(added);
    expect(handleCommand).toHaveBeenCalledTimes(1);
    fresh.close();
  });

  it('answers a failing handler with a tool-level error instead of hanging', async () => {
    const { server, address, logger } = await startServer(
      vi.fn(() => Promise.reject(new Error('renderer exploded'))),
    );
    const token = server.openSession();
    const client = await connectBoardClient({ address, token, logError: () => undefined });
    await expect(client.bridge.request(frame)).resolves.toEqual({
      ok: false,
      error: { code: 'internal', message: 'the board command failed' },
    });
    expect(logger.lines.join('\n')).toMatch(/command handler failed: Error < .*\.test\.ts:/);
    expect(logger.lines.join('\n')).not.toContain('renderer exploded');
    client.close();
  });

  it('refuses snapshotFrame and update from the socket without running them', async () => {
    const { server, address, handleCommand } = await startServer();
    const token = server.openSession();
    const client = await connectBoardClient({ address, token, logError: () => undefined });
    const commands: BoardCommand[] = [
      { method: 'snapshotFrame', input: { frameId: 'frame-1' } },
      { method: 'update', input: { id: 'frame-1', element: { frame: 'Step 2' } } },
    ];
    for (const command of commands) {
      await expect(client.bridge.request(command)).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      });
    }
    expect(handleCommand).not.toHaveBeenCalled();
    // The connection stays usable.
    await expect(client.bridge.request(frame)).resolves.toEqual(added);
    client.close();
  });
});

describe('host tools over the socket', () => {
  const secret = 'expected 73.1945';
  const request: HostToolRequest = {
    toolName: 'lesson_set_micro_task',
    input: {
      task: {
        id: 'task-1',
        conceptId: 'demand',
        prompt: 'Sketch.',
        check: 'freehand',
        rubric: secret,
      },
    },
  };

  async function connected(handleTool?: HostToolHandler, timeoutMs?: number) {
    const logger = createMemoryLogger();
    const server = new BoardIpcServer({
      handleCommand: () => Promise.resolve(added),
      ...(handleTool ? { handleTool } : {}),
      logger,
    });
    servers.push(server);
    const clientLog: string[] = [];
    const client = await connectBoardClient({
      address: await server.listen(),
      token: server.openSession(),
      logError: (line) => clientLog.push(line),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    return { client, logger, clientLog, server };
  }

  it('carries the call to main and the result or refusal back', async () => {
    const output = { taskId: 'task-1', check: 'freehand' as const };
    const refusal = { code: 'no_active_turn', message: 'No stage turn is active.' };
    const handleTool = vi
      .fn<HostToolHandler>()
      .mockResolvedValueOnce({ ok: true, output })
      .mockResolvedValueOnce({ ok: false, error: refusal });
    const { client } = await connected(handleTool);
    await expect(client.hostToolBridge.request(request)).resolves.toEqual({ ok: true, output });
    expect(handleTool).toHaveBeenCalledWith(request.toolName, request.input);
    await expect(client.hostToolBridge.request(request)).resolves.toEqual({
      ok: false,
      error: refusal,
    });
  });

  it('a throwing handler or a refusal outside the format becomes `internal`, not a timeout', async () => {
    const handleTool = vi
      .fn<HostToolHandler>()
      .mockRejectedValueOnce(new Error(secret))
      .mockResolvedValueOnce({ ok: false, error: { code: 'Bad Code', message: secret } })
      .mockResolvedValueOnce({ ok: false, error: { code: 'ok_code', message: 'x'.repeat(501) } });
    const { client, logger } = await connected(handleTool);
    for (let i = 0; i < 3; i++) {
      await expect(client.hostToolBridge.request(request)).resolves.toMatchObject({
        ok: false,
        error: { code: 'internal' },
      });
    }
    expect(logger.lines).toHaveLength(3);
    expect(logger.lines.join('\n')).not.toContain(secret);
  });

  it('answers `not_available` without a handler and drops an unknown tool name', async () => {
    const { client, server, logger } = await connected();
    await expect(client.hostToolBridge.request(request)).resolves.toMatchObject({
      ok: false,
      error: { code: 'not_available' },
    });
    const raw = { t: 'tool', requestId: 'r1', toolName: 'plan_save', input: { secret } };
    const token = server.openSession();
    await rawClient(server.address!, [
      encodeMessage({ t: 'hello', token }),
      `${JSON.stringify(raw)}\n`,
    ]);
    expect(logger.lines.join('\n')).toContain('invalid message at toolName');
    expect(logger.lines.join('\n')).not.toContain(secret);
  });

  it('logs a late result without its content', async () => {
    let finish!: (result: HostToolResult) => void;
    const { client, clientLog } = await connected(
      () => new Promise((resolve) => (finish = resolve)),
      30,
    );
    await expect(client.hostToolBridge.request(request)).rejects.toMatchObject({
      code: 'bridge_timeout',
    });
    finish({ ok: false, error: { code: 'late', message: secret } });
    await vi.waitFor(() => expect(clientLog).toHaveLength(1));
    expect(clientLog[0]).toContain('ignored a tool-result from main');
    expect(clientLog[0]).not.toContain(secret);
  });

  it('the MCP side waits longer than main can take', () => {
    expect(MCP_BOARD_TIMEOUT_MS).toBeGreaterThanOrEqual(20_000);
    expect(MCP_BOARD_TIMEOUT_MS).toBeGreaterThan(DEFAULT_BOARD_COMMAND_TIMEOUT_MS);
  });
});

describe('createBrokerCommandHandler', () => {
  function target(onSend: (channel: string, payload: unknown) => void): PushTarget {
    return { send: onSend, isDestroyed: () => false };
  }

  it('forwards to the renderer through the broker and returns its result', async () => {
    const broker = new BoardCommandBroker({ logError: () => undefined });
    const wc = target((_channel, payload) => {
      const { requestId } = payload as { requestId: string };
      queueMicrotask(() => broker.handleResult(requestId, added));
    });
    const handle = createBrokerCommandHandler(broker, () => wc, createMemoryLogger());
    await expect(handle(frame)).resolves.toEqual(added);
  });

  it('turns no window, timeout and window close into error results (no rejection)', async () => {
    const logger = createMemoryLogger();
    const broker = new BoardCommandBroker({ defaultTimeoutMs: 20, logError: () => undefined });
    const silent = target(() => undefined);

    await expect(createBrokerCommandHandler(broker, () => null, logger)(frame)).resolves.toEqual({
      ok: false,
      error: { code: 'internal', message: 'the board window is not open' },
    });
    await expect(createBrokerCommandHandler(broker, () => silent, logger)(frame)).resolves.toEqual({
      ok: false,
      error: { code: 'timeout', message: BOARD_TIMEOUT_TEXT },
    });

    const slowBroker = new BoardCommandBroker({ logError: () => undefined });
    const pending = createBrokerCommandHandler(slowBroker, () => silent, logger)(frame);
    slowBroker.dispose();
    await expect(pending).resolves.toEqual({
      ok: false,
      error: { code: 'internal', message: 'the board was closed' },
    });
  });
});
