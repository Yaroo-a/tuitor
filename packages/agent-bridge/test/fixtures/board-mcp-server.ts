// MCP server process of the board integration test: the real `@tutor/mcp-server` stdio server,
// its board bridge connected to a local socket given in TUTOR_TEST_BOARD (one JSON per line).
// Plays the part of `apps/desktop/src/main/mcp/`. Run by Node with `@tutor/mcp-server/ts-resolve`.
import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import { createPendingBoardBridge, startStdioServer } from '@tutor/mcp-server';

const socket = connect(process.env.TUTOR_TEST_BOARD ?? '');
const bridge = createPendingBoardBridge({
  transport: { send: (payload) => void socket.write(`${JSON.stringify(payload)}\n`) },
  timeoutMs: 5000,
});
createInterface({ input: socket }).on('line', (line) => bridge.resolve(JSON.parse(line)));
socket.on('close', () => bridge.dispose());
socket.on('error', () => bridge.dispose());
process.stdin.once('end', () => process.exit(0));

startStdioServer({ bridge });
