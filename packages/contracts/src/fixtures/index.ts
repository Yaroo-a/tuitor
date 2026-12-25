// Test fixtures for @tutor/contracts consumers (board, lesson, checkers, learning, mcp-server, testkit).
// Exported via `@tutor/contracts/fixtures` — intentionally NOT re-exported from the main
// `@tutor/contracts` entrypoint so test fixtures never reach production bundles.
export * from './board.js';
export * from './learning.js';
export * from './lesson.js';
export * from './mcp.js';
export * from './lesson-view.js';
export * from './course.js';
