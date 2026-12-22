// Config of the mock MCP server, in the shape of `McpServerConfig` (`@tutor/contracts`), plus a
// reader of the calls it received.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MOCK_MCP_PATH = fileURLToPath(new URL('./mock-mcp-server.ts', import.meta.url));

export interface MockMcpCall {
  readonly tool: string;
  readonly input: unknown;
}

export interface MockMcpServerOptions {
  /** Server name the agent sees (`mcp(<name>/<tool>)`). Default `tutor`. */
  readonly name?: string;
  readonly tools: readonly string[];
  /** File the server appends every call to. */
  readonly recordFile: string;
}

export function mockMcpServerConfig(options: MockMcpServerOptions) {
  return {
    name: options.name ?? 'tutor',
    transport: 'stdio' as const,
    command: {
      command: process.execPath,
      args: [MOCK_MCP_PATH, '--tools', options.tools.join(','), '--record', options.recordFile],
    },
  };
}

export function readMockMcpCalls(recordFile: string): MockMcpCall[] {
  if (!existsSync(recordFile)) return [];
  return readFileSync(recordFile, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as MockMcpCall);
}
