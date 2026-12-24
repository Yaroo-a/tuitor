// Minimal ACP client for testing the fake agent process itself (independent of agent-bridge).
import { spawn, type ChildProcess } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk/unstable';
import {
  createFakeAgent,
  mockMcpServerConfig,
  type FakeAgent,
  type ScenarioInput,
} from '../src/index.ts';

export interface TestClient {
  readonly agent: FakeAgent;
  readonly proc: ChildProcess;
  readonly updates: acp.SessionUpdate[];
  readonly permissionRequests: acp.RequestPermissionRequest[];
  readonly connection: acp.ClientConnection;
  readonly mcpRecord: string;
  exited(): Promise<number | null>;
  /** initialize + session/new with the mock MCP server named `tutor`. */
  start(): Promise<acp.NewSessionResponse>;
  prompt(...blocks: acp.ContentBlock[]): Promise<acp.PromptResponse>;
  close(): void;
}

export function startClient(
  scenario: ScenarioInput,
  options: {
    permission?: 'allow' | 'reject';
    tools?: string[];
    mcpEnv?: acp.EnvVariable[];
    /** Run the command of an existing agent again (a second process of one scenario). */
    agent?: FakeAgent;
  } = {},
): TestClient {
  const agent = options.agent ?? createFakeAgent(scenario);
  const proc = spawn(agent.command.command, agent.command.args, {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  proc.stdin.on('error', () => {});
  const exitedPromise = new Promise<number | null>((resolve) => proc.once('exit', resolve));
  const updates: acp.SessionUpdate[] = [];
  const permissionRequests: acp.RequestPermissionRequest[] = [];
  const decision = options.permission ?? 'allow';

  const app = acp
    .client({ name: 'testkit-test' })
    .onNotification(acp.methods.client.session.update, ({ params }) => {
      updates.push(params.update);
    })
    .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
      permissionRequests.push(params);
      return { outcome: { outcome: 'selected', optionId: decision } };
    })
    .onNotification('*', () => {});
  const connection = app.connect(
    acp.ndJsonStream(
      Writable.toWeb(proc.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(proc.stdout) as ReadableStream<Uint8Array>,
    ),
  );
  const mcpRecord = `${agent.dir}/mcp-calls.jsonl`;
  let sessionId = '';

  return {
    agent,
    proc,
    updates,
    permissionRequests,
    connection,
    mcpRecord,
    exited: () => exitedPromise,
    async start() {
      await connection.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      const cfg = mockMcpServerConfig({
        tools: options.tools ?? ['board_add_text'],
        recordFile: mcpRecord,
      });
      const created = await connection.agent.request(acp.methods.agent.session.new, {
        cwd: agent.dir,
        mcpServers: [
          {
            name: cfg.name,
            command: cfg.command.command,
            args: cfg.command.args,
            env: options.mcpEnv ?? [],
          },
        ],
      });
      sessionId = created.sessionId;
      return created;
    },
    prompt(...blocks) {
      return connection.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: blocks,
      });
    },
    close() {
      connection.close();
      proc.kill('SIGKILL');
      agent.cleanup();
    },
  };
}

export const text = (t: string): acp.ContentBlock => ({ type: 'text', text: t });
