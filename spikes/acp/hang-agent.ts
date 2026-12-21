// SPIKE-03: a deliberately broken ACP agent for the timeout chain, no model involved.
// Answers initialize and session/new, then never answers session/prompt and ignores
// session/cancel, so roundtrip.ts has to escalate to killing the process.
//
//   node roundtrip.ts --agent-json '{"command":"node","args":["hang-agent.ts"]}' \
//     --timeout 2 --cancel-grace 1        (cwd of the agent is a temp dir: pass an absolute path)

import { createInterface } from 'node:readline';

const send = (msg: unknown): void => {
  process.stdout.write(JSON.stringify(msg) + '\n');
};

// Ignore SIGTERM too: the client must fall through to SIGKILL.
process.on('SIGTERM', () => {});

for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line) as { id?: number; method?: string };
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] },
    });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'hang' } });
  }
  // session/prompt and session/cancel: silence.
}
