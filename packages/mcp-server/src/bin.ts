// Executable stdio entry point of the package, run through `bin/tutor-mcp.mjs`. Importing
// `@tutor/mcp-server` never loads this file, so it never starts a server by accident.
//
// Standalone there is no board: board tools answer with an error. The desktop app runs its own
// MCP process (`apps/desktop/src/main/mcp/`), which connects the bridge to Electron main.
import { createUnconfiguredBoardBridge } from './bridge.js';
import { startStdioServer } from './stdio.js';

startStdioServer({ bridge: createUnconfiguredBoardBridge() });
