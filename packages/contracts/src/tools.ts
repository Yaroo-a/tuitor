// External programs on this computer (SHELL-04, ADR 0023): yt-dlp, LibreOffice and the agent CLIs.
//
// - The app works without any of them; the status only tells the student what is missing and why.
// - Main sends codes, never paths or texts: the renderer has one text per tool and problem.
import { z } from 'zod';
import { PROVIDER_IDS } from './provider.js';

export const EXTERNAL_TOOL_IDS = ['yt-dlp', 'libreoffice', ...PROVIDER_IDS] as const;
export const ExternalToolId = z.enum(EXTERNAL_TOOL_IDS);
export type ExternalToolId = z.infer<typeof ExternalToolId>;

/** Why a tool cannot be used. Each one has its own advice for the student. */
export const EXTERNAL_TOOL_PROBLEMS = [
  /** Not found: install it. */
  'not_installed',
  /** Agent CLI: the program is here, but the provider is not set up in the app. */
  'not_configured',
  /** The path in the app config leads to no program: correct or remove it. */
  'configured_path_invalid',
  /** Claude Code: the ACP adapter script is missing or its path is wrong. */
  'adapter_missing',
  /** Claude Code: its adapter needs Node.js, which was not found. */
  'node_missing',
  /** Windows: found only a `.cmd`/`.bat` wrapper, which the app does not run. */
  'unsupported_wrapper',
  /** It did not answer in time. */
  'not_responding',
  /** It starts with an error: reinstall it. */
  'broken',
  /** The check itself failed: try again. */
  'check_failed',
] as const;
export const ExternalToolProblem = z.enum(EXTERNAL_TOOL_PROBLEMS);
export type ExternalToolProblem = z.infer<typeof ExternalToolProblem>;

export const ExternalToolStatus = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('ready'),
    version: z
      .string()
      .regex(/^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/)
      .optional()
      .describe('Only of yt-dlp: other programs are not started for it.'),
  }),
  z.strictObject({ state: z.literal('unavailable'), problem: ExternalToolProblem }),
]);
export type ExternalToolStatus = z.infer<typeof ExternalToolStatus>;

export const ToolsStatusRequest = z.strictObject({});
export type ToolsStatusRequest = z.infer<typeof ToolsStatusRequest>;

export const ToolsStatusResponse = z.strictObject({
  tools: z
    .strictObject({
      'yt-dlp': ExternalToolStatus,
      libreoffice: ExternalToolStatus,
      antigravity: ExternalToolStatus,
      'claude-code': ExternalToolStatus,
      codex: ExternalToolStatus,
    } satisfies Record<ExternalToolId, z.ZodType>)
    .describe('Every tool, always.'),
});
export type ToolsStatusResponse = z.infer<typeof ToolsStatusResponse>;
