// `tools:status` (SHELL-04, ADR 0023).
import type { ExternalTools } from './external-tools.js';
import type { InvokeHandlers } from './ipc.js';

export type ToolsHandlers = Pick<InvokeHandlers, 'tools:status'>;

export function createToolsHandlers(tools: Pick<ExternalTools, 'status'>): ToolsHandlers {
  return { 'tools:status': () => tools.status() };
}
