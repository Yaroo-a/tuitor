// Unit tests for the contract-driven MCP tool dispatcher and `createMcpServer`.
// Note: `@modelcontextprotocol/server` v2 does not ship an in-memory client/server transport
// (and `@modelcontextprotocol/client` is not in the workspace), so we exercise the dispatcher
// handlers directly and verify real `McpServer.registerTool` calls via Vitest spy.
import { McpServer } from '@modelcontextprotocol/server';
import {
  MCP_TOOL_NAMES,
  mcpTools,
  type BoardCommand,
  type BoardCommandResult,
  type McpToolName,
} from '@tutor/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BoardBridgeError,
  createMcpServer,
  createPendingBoardBridge,
  createToolDispatcher,
  type BoardBridge,
  type ToolCallResult,
} from '../src/index.js';

function firstText(result: ToolCallResult): string {
  const block = result.content[0];
  if (!block || block.type !== 'text') {
    throw new Error('expected first content block to be text');
  }
  return block.text;
}

function mockBridge(impl?: (command: BoardCommand) => Promise<BoardCommandResult>): {
  bridge: BoardBridge;
  request: ReturnType<typeof vi.fn<BoardBridge['request']>>;
} {
  const request = vi.fn<BoardBridge['request']>(
    impl ??
      ((command): Promise<BoardCommandResult> => {
        if (command.method === 'annotate') {
          return Promise.resolve({
            ok: true,
            data: { method: 'annotate', output: { id: 'ann-1' } },
          });
        }
        if (command.method === 'add') {
          return Promise.resolve({
            ok: true,
            data: { method: 'add', output: { id: 'frame-1' } },
          });
        }
        return Promise.resolve({
          ok: false,
          error: { code: 'invalid_input', message: `Unexpected method "${command.method}"` },
        });
      }),
  );
  return { bridge: { request }, request };
}

const VALID_NON_BOARD_INPUTS = {
  submit_verdict: {
    taskId: 'task-1',
    frameId: 'answer-1',
    status: 'partial',
    summary: 'Direction is right; explain why.',
  },
  search_materials: { query: 'equilibrium shift' },
  read_material: { path: 'slides/lecture1.pdf' },
  get_slide_image: { slide: 'slides/lecture1.pdf', page: 2 },
  lesson_get_state: { lessonId: 'lesson-1' },
  lesson_set_stage: { lessonId: 'lesson-1', stageId: 'case' },
  lesson_set_micro_task: {
    task: {
      id: 'task-1',
      conceptId: 'concept-a',
      prompt: 'Compute equilibrium price.',
      check: 'number',
      expectedAnswer: { check: 'number', value: 42 },
    },
  },
  lesson_save_summary: {
    lessonId: 'lesson-1',
    summary: 'Covered shifts vs movement along a curve.',
    keyTakeaways: ['Price moves along the curve'],
  },
  learner_get_state: { courseId: 'course-1' },
  learner_record_misconception: {
    courseId: 'course-1',
    conceptId: 'concept-a',
    description: 'Confused shift with movement.',
  },
  concepts_save: {
    courseId: 'course-1',
    version: 1,
    concepts: [{ id: 'concept-a', title: 'Concept A' }],
    edges: [],
  },
  plan_save: {
    courseId: 'course-1',
    version: 1,
    items: [{ id: 'item-1', topic: 'Topic 1', conceptIds: ['concept-a'], order: 0 }],
  },
  review_items_save: {
    courseId: 'course-1',
    items: [
      {
        id: 'rev-1',
        conceptId: 'concept-a',
        format: 'quick_calc',
        check: 'number',
        prompt: 'Compute equilibrium price.',
        estimatedSeconds: 60,
        expectedAnswer: { check: 'number', value: 42 },
      },
    ],
  },
} satisfies Record<Exclude<McpToolName, `board_${string}`>, Record<string, unknown>>;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('createMcpServer', () => {
  it('registers every tool from the contract catalog with its exact schemas and description', () => {
    const spy = vi.spyOn(McpServer.prototype, 'registerTool');
    const { bridge } = mockBridge();

    const server = createMcpServer({ bridge });
    expect(server).toBeInstanceOf(McpServer);

    const calls = spy.mock.calls as unknown as [
      string,
      { description?: string; inputSchema?: unknown; outputSchema?: unknown },
    ][];
    expect(calls.map(([name]) => name)).toEqual(MCP_TOOL_NAMES);

    for (const [name, config] of calls) {
      const def = mcpTools[name as McpToolName];
      expect(config.description).toBe(def.description);
      expect(config.inputSchema).toBe(def.inputSchema);
      expect(config.outputSchema).toBe(def.outputSchema);
    }
  });

  it('registers only the requested subset of tools and rejects unknown tool names', () => {
    const spy = vi.spyOn(McpServer.prototype, 'registerTool');
    const { bridge } = mockBridge();

    createMcpServer({ bridge, tools: ['board_add_frame', 'board_add_frame', 'board_annotate'] });
    const calls = spy.mock.calls as unknown as [string][];
    expect(calls.map(([name]) => name)).toEqual(['board_add_frame', 'board_annotate']);

    expect(() => createMcpServer({ bridge, tools: ['does_not_exist' as McpToolName] })).toThrow(
      TypeError,
    );
  });
});

describe('createToolDispatcher: validation and board proxying', () => {
  it('forwards valid board_add_frame to the bridge once and returns the element id', async () => {
    const { bridge, request } = mockBridge();
    const dispatcher = createToolDispatcher({ bridge });

    const result = await dispatcher.call('board_add_frame', {
      element: { frame: 'Step 1: overview' },
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      method: 'add',
      input: { element: { frame: 'Step 1: overview' } },
    });
    expect(result.isError).not.toBe(true);
    expect(result).toEqual({
      content: [{ type: 'text', text: JSON.stringify({ id: 'frame-1' }) }],
      structuredContent: { id: 'frame-1' },
    });
  });

  it('forwards valid board_annotate as method "annotate"', async () => {
    const { bridge, request } = mockBridge();
    const dispatcher = createToolDispatcher({ bridge });

    const result = await dispatcher.call('board_annotate', {
      annotate: 'el-1',
      kind: 'highlight',
      label: 'Key term',
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      method: 'annotate',
      input: { annotate: 'el-1', kind: 'highlight', label: 'Key term' },
    });
    expect(result).toEqual({
      content: [{ type: 'text', text: JSON.stringify({ id: 'ann-1' }) }],
      structuredContent: { id: 'ann-1' },
    });
  });

  it('rejects wrong types, smuggled coordinates, and refinement violations without calling bridge', async () => {
    const { bridge, request } = mockBridge();
    const dispatcher = createToolDispatcher({ bridge });

    const cases: { tool: string; args: unknown; expectedText: string }[] = [
      {
        tool: 'board_add_frame',
        args: { element: { frame: 123 } },
        expectedText: 'element.frame',
      },
      {
        tool: 'board_add_frame',
        args: { element: { frame: 'Step 1', x: 10, y: 20 } },
        expectedText: 'invalid_input',
      },
      {
        tool: 'board_add_text',
        args: { frameId: 'frame-1', element: { text: 'Y = C + I', x: 40 } },
        expectedText: 'element',
      },
      {
        tool: 'board_add_series',
        args: {
          frameId: 'frame-1',
          element: { series: 'inflation', country: 'UA', years: [2025, 2015] },
        },
        expectedText: 'from <= to',
      },
      {
        tool: 'board_annotate',
        args: { annotate: 'el-1', kind: 'arrow', y: 5 },
        expectedText: 'invalid_input',
      },
    ];

    for (const c of cases) {
      const result = await dispatcher.call(c.tool, c.args);
      expect(result.isError, `${c.tool}: expected error`).toBe(true);
      expect(firstText(result)).toContain(c.expectedText);
    }

    expect(request).not.toHaveBeenCalled();
  });

  it('rejects unknown, prototype-key, and disabled tools without calling bridge', async () => {
    const { bridge, request } = mockBridge();
    const dispatcher = createToolDispatcher({ bridge, tools: ['board_add_frame'] });

    for (const name of ['unknown_tool', 'toString', '__proto__', 'board_annotate']) {
      const result = await dispatcher.call(name, {});
      expect(result.isError, name).toBe(true);
      expect(firstText(result)).toContain('[unknown_tool]');
    }

    expect(request).not.toHaveBeenCalled();
  });

  it('returns an error when the bridge times out', async () => {
    vi.useFakeTimers();
    const bridge = createPendingBoardBridge({
      transport: { send() {} },
      timeoutMs: 100,
    });
    const dispatcher = createToolDispatcher({ bridge });

    const callPromise = dispatcher.call('board_add_frame', {
      element: { frame: 'Step 1' },
    });
    await vi.advanceTimersByTimeAsync(100);
    const result = await callPromise;

    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain('[bridge_timeout]');
  });

  it('returns an error when the bridge rejects with a BoardBridgeError or renderer error', async () => {
    const throwing = mockBridge(() =>
      Promise.reject(new BoardBridgeError('bridge_error', 'IPC channel closed')),
    );
    const log: string[] = [];
    const logError = (line: string): void => void log.push(line);
    const errRes = await createToolDispatcher({ bridge: throwing.bridge, logError }).call(
      'board_add_frame',
      { element: { frame: 'Step 1' } },
    );
    expect(errRes.isError).toBe(true);
    expect(firstText(errRes)).toContain('[bridge_error]');
    expect(firstText(errRes)).toContain('The board is not available.');
    expect(firstText(errRes)).not.toContain('IPC channel closed');
    expect(log).toEqual(['board_add_frame: bridge_error (request n/a)']);

    const rendererErr = mockBridge(() =>
      Promise.resolve({
        ok: false,
        error: { code: 'not_found', message: 'Parent frame does not exist' },
      }),
    );
    const nfRes = await createToolDispatcher({ bridge: rendererErr.bridge }).call(
      'board_add_text',
      { frameId: 'missing-1', element: { text: 'Hello' } },
    );
    expect(nfRes.isError).toBe(true);
    expect(firstText(nfRes)).toContain('[not_found]');
    expect(firstText(nfRes)).toContain('Parent frame does not exist');
  });

  it('returns invalid_output error when renderer output violates outputSchema or method', async () => {
    const badId = mockBridge(() =>
      Promise.resolve({
        ok: true,
        data: { method: 'add', output: { id: 'bad id with spaces!' } },
      }),
    );
    const badIdRes = await createToolDispatcher({ bridge: badId.bridge }).call('board_add_frame', {
      element: { frame: 'Step 1' },
    });
    expect(badIdRes.isError).toBe(true);
    expect(firstText(badIdRes)).toContain('[invalid_output]');
    expect(firstText(badIdRes)).toContain('unexpected result');
    expect(firstText(badIdRes)).not.toContain('bad id');

    const wrongMethod = mockBridge(() =>
      Promise.resolve({
        ok: true,
        data: { method: 'annotate', output: { id: 'ann-1' } },
      }),
    );
    const wrongMethodRes = await createToolDispatcher({ bridge: wrongMethod.bridge }).call(
      'board_add_frame',
      { element: { frame: 'Step 1' } },
    );
    expect(wrongMethodRes.isError).toBe(true);
    expect(firstText(wrongMethodRes)).toContain('[invalid_output]');
    expect(firstText(wrongMethodRes)).toContain('unexpected result');
    expect(firstText(wrongMethodRes)).not.toContain('method');
  });
});

describe('createToolDispatcher: errors never carry internals', () => {
  const SECRET = 'SECRET-task-content-9137';
  const cases: [string, () => Promise<BoardCommandResult>][] = [
    ['thrown Error', () => Promise.reject(new Error(SECRET))],
    [
      'BoardCommandError-like rejection',
      () => Promise.reject(Object.assign(new Error(SECRET), { name: 'BoardCommandError' })),
    ],
    [
      'send failure',
      () => Promise.reject(new BoardBridgeError('bridge_error', `send failed: ${SECRET}`)),
    ],
    [
      'renderer internal error',
      () => Promise.resolve({ ok: false, error: { code: 'internal', message: SECRET } }),
    ],
    ['not a result at all', () => Promise.resolve(undefined as unknown as BoardCommandResult)],
  ];

  it.each(cases)('%s -> generic tool error, nothing secret on stderr', async (_label, impl) => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const { bridge } = mockBridge(impl);

    const result = await createToolDispatcher({ bridge }).call('board_add_frame', {
      element: { frame: 'Step 1' },
    });

    expect(result.isError).toBe(true);
    expect(firstText(result)).not.toContain(SECRET);
    expect(stderr).toHaveBeenCalled();
    expect(JSON.stringify(stderr.mock.calls)).not.toContain(SECRET);
  });
});

describe('createToolDispatcher: non-board stubs', () => {
  it('validates input first and returns not_implemented for valid non-board tools', async () => {
    const { bridge, request } = mockBridge();
    const dispatcher = createToolDispatcher({ bridge });

    const invalid = await dispatcher.call('lesson_set_stage', { lessonId: 42 });
    expect(invalid.isError).toBe(true);
    expect(firstText(invalid)).toContain('[invalid_input]');

    for (const [name, args] of Object.entries(VALID_NON_BOARD_INPUTS)) {
      const result = await dispatcher.call(name, args);
      expect(result.isError, name).toBe(true);
      expect(firstText(result), name).toContain('[not_implemented]');
    }

    const withoutExample = MCP_TOOL_NAMES.filter(
      (name) => !name.startsWith('board_') && !Object.hasOwn(VALID_NON_BOARD_INPUTS, name),
    );
    expect(withoutExample).toEqual([]);

    const slideImage = await dispatcher.call(
      'get_slide_image',
      VALID_NON_BOARD_INPUTS.get_slide_image,
    );
    expect(firstText(slideImage)).toContain('ImageContent');
    expect(firstText(slideImage)).toContain('ADR 0006');

    expect(request).not.toHaveBeenCalled();
  });
});
