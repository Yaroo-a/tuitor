// @tutor/testkit (qa): a fake ACP agent that plays JSON scenarios, its log, an in-memory
// `AgentSession` for unit tests. The Playwright-Electron harness is a separate entry point,
// `@tutor/testkit/electron`, so unit tests of other packages never load Playwright.
export * from './agent-log.ts';
export * from './agent-process.ts';
export * from './fake-session.ts';
export * from './scenario.ts';
export * from './mock-mcp.ts';
