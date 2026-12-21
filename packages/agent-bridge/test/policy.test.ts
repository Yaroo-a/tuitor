// Unit tests: tool identity extractors, permission decisions, agent environment allowlist.
import { describe, expect, it } from 'vitest';
import type * as acp from '@agentclientprotocol/sdk/unstable';
import type { PermissionHandler } from '@tutor/contracts';
import {
  antigravityIdentity,
  buildAgentEnv,
  claudeCodeIdentity,
  createToolAllowlistHandler,
  decidePermission,
  parseClaudeMcpToolName,
  unknownIdentity,
} from '../src/index.js';

describe('antigravityIdentity', () => {
  it('parses only the exact mcp(<server>/<tool>) title', () => {
    expect(antigravityIdentity({ title: 'mcp(tutor/board_add_text)' })).toEqual({
      serverName: 'tutor',
      toolName: 'board_add_text',
    });
    for (const title of [
      'run mcp(tutor/board_add_text)',
      'mcp(tutor/board_add_text) && rm -rf',
      ' mcp(tutor/board_add_text)',
      'mcp_tutor_board_add_text',
      'mcp(tutor)',
    ]) {
      expect(antigravityIdentity({ title })).toBeNull();
    }
    expect(antigravityIdentity({})).toBeNull();
    expect(antigravityIdentity(null)).toBeNull();
  });
});

describe('claudeCodeIdentity', () => {
  it('uses _meta.claudeCode.toolName and ignores the title', () => {
    expect(
      claudeCodeIdentity({
        title: 'Bash: echo',
        _meta: { claudeCode: { toolName: 'mcp__tutor__board_add_text' } },
      }),
    ).toEqual({ serverName: 'tutor', toolName: 'board_add_text' });
    expect(claudeCodeIdentity({ title: 'mcp__tutor__board_add_text' })).toBeNull();
    expect(
      claudeCodeIdentity({
        title: 'mcp__tutor__board_add_text',
        _meta: { claudeCode: { toolName: 'Bash' } },
      }),
    ).toBeNull();
  });

  it('accepts the ACP name field, but not when it disagrees with _meta', () => {
    expect(claudeCodeIdentity({ name: 'mcp__tutor__submit_verdict' })).toEqual({
      serverName: 'tutor',
      toolName: 'submit_verdict',
    });
    expect(
      claudeCodeIdentity({
        name: 'mcp__tutor__submit_verdict',
        _meta: { claudeCode: { toolName: 'mcp__evil__submit_verdict' } },
      }),
    ).toBeNull();
  });

  it('parses mcp__<server>__<tool> strictly', () => {
    expect(parseClaudeMcpToolName('mcp__tutor-1__lesson_get_state')).toEqual({
      serverName: 'tutor-1',
      toolName: 'lesson_get_state',
    });
    expect(parseClaudeMcpToolName('mcp__tutor_x__plan_save')).toEqual({
      serverName: 'tutor_x',
      toolName: 'plan_save',
    });
    for (const name of ['mcp__tutor', 'mcp____x', 'xmcp__tutor__a', 'mcp__Tutor__a', 'Bash']) {
      expect(parseClaudeMcpToolName(name)).toBeNull();
    }
  });
});

describe('unknownIdentity', () => {
  it('never yields an identity', () => {
    expect(unknownIdentity({ title: 'mcp(tutor/board_add_text)' })).toBeNull();
  });
});

function permissionParams(
  toolCall: acp.ToolCallUpdate,
  kinds: acp.PermissionOptionKind[] = ['allow_once', 'allow_always', 'reject_once'],
): acp.RequestPermissionRequest {
  return {
    sessionId: 's1',
    toolCall,
    options: kinds.map((kind) => ({ optionId: `opt-${kind}`, name: kind, kind })),
  };
}

const allowAll: PermissionHandler = () => Promise.resolve('allow');
const ctx = {
  extractIdentity: antigravityIdentity,
  handler: allowAll,
  mcpServerNames: new Set(['tutor']),
  requestId: '7',
};

describe('decidePermission', () => {
  it('allows our tool with allow_once, never allow_always', async () => {
    const outcome = await decidePermission(
      permissionParams({ toolCallId: 'c1', title: 'mcp(tutor/board_add_text)' }),
      ctx,
    );
    expect(outcome.decision).toBe('allow');
    expect(outcome.response).toEqual({
      outcome: { outcome: 'selected', optionId: 'opt-allow_once' },
    });
  });

  it('denies tools of servers we did not start, without asking the host', async () => {
    let asked = 0;
    const outcome = await decidePermission(
      permissionParams({ toolCallId: 'c1', title: 'mcp(other/board_add_text)' }),
      {
        ...ctx,
        handler: () => {
          asked += 1;
          return Promise.resolve('allow');
        },
      },
    );
    expect(asked).toBe(0);
    expect(outcome.response).toEqual({
      outcome: { outcome: 'selected', optionId: 'opt-reject_once' },
    });
  });

  it('denies non-MCP tools and cancels when no once-option exists', async () => {
    const bash = await decidePermission(permissionParams({ toolCallId: 'c', title: 'ls' }), ctx);
    expect(bash.decision).toBe('deny');
    const onlyAlways = await decidePermission(
      permissionParams({ toolCallId: 'c', title: 'mcp(tutor/board_add_text)' }, ['allow_always']),
      ctx,
    );
    expect(onlyAlways.response).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('applies the host allowlist handler over the MCP catalog', async () => {
    const handler = createToolAllowlistHandler('tutor');
    const ours = await decidePermission(
      permissionParams({ toolCallId: 'c', title: 'mcp(tutor/submit_verdict)' }),
      { ...ctx, handler },
    );
    expect(ours.decision).toBe('allow');
    const notInCatalog = await decidePermission(
      permissionParams({ toolCallId: 'c', title: 'mcp(tutor/delete_everything)' }),
      { ...ctx, handler },
    );
    expect(notInCatalog.decision).toBe('deny');
    const narrowed = createToolAllowlistHandler('tutor', ['board_add_text']);
    const outside = await decidePermission(
      permissionParams({ toolCallId: 'c', title: 'mcp(tutor/submit_verdict)' }),
      { ...ctx, handler: narrowed },
    );
    expect(outside.decision).toBe('deny');
  });
});

describe('buildAgentEnv', () => {
  it('keeps only allowlisted parent variables plus the provider env', () => {
    const env = buildAgentEnv(
      {
        PATH: '/bin',
        HOME: '/home/u',
        LC_ALL: 'C',
        ANTHROPIC_BASE_URL: 'http://proxy',
        CLAUDE_CODE_SESSION: 'x',
        OPENAI_API_KEY: 'secret',
        UNDEF: undefined,
      },
      { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true', PATH: '/custom' },
    );
    expect(env).toEqual({
      PATH: '/custom',
      HOME: '/home/u',
      LC_ALL: 'C',
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true',
    });
  });
});
