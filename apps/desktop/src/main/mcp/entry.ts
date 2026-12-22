// Entry of the MCP server process: built to `out/main/mcp-server.js` (electron.vite.config.ts).
//
// The body is loaded with a dynamic import so it lands in a separate chunk. Importing
// `@tutor/mcp-server` has no side effects (its standalone entry lives in `bin.ts`), so only the
// server started by `host.ts` (connected to Electron main's board channel) talks on stdio.
const SAFE_ERROR_CODE_RE = /^[A-Z0-9_]{1,40}$/;

function formatStartupError(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const code = 'code' in error ? error.code : undefined;
  const suffix = typeof code === 'string' && SAFE_ERROR_CODE_RE.test(code) ? ` (${code})` : '';
  return `${error.name}${suffix}`;
}

void import('./host.js')
  .then((host) => host.main())
  .catch((error: unknown) => {
    process.stderr.write(`[tutor-mcp] failed to start: ${formatStartupError(error)}\n`);
    process.exit(1);
  });
