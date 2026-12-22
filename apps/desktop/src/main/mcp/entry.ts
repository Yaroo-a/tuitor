// Entry of the MCP server process: built to `out/main/mcp-server.js` (electron.vite.config.ts).
//
// The body is loaded with a dynamic import so it lands in a separate chunk. `@tutor/mcp-server`'s
// `bin.ts` auto-starts an unconfigured stdio server when `import.meta.url` equals `argv[1]`; in a
// separate chunk `import.meta.url` is the chunk's own file, never `argv[1]`, so exactly one
// server (ours, with the board channel) talks on stdio.
void import('./host.js')
  .then((host) => host.main())
  .catch((error: unknown) => {
    process.stderr.write(
      `[tutor-mcp] failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
