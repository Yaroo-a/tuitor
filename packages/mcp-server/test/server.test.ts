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
  HostToolBridgeError,
  LEARNING_TOOL_NAMES,
  type LearningToolName,
  type LearningTools,
  isLearningToolName,
  M1_TOOL_NAMES,
  MAX_HOST_TOOL_ERROR_MESSAGE_CHARS,
  createMcpServer,
  createPendingBoardBridge,
  createPendingHostToolBridge,
  createToolDispatcher,
  isHostToolName,
  type BoardBridge,
  type HostToolBridge,
  type HostToolRequest,
  type HostToolResult,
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

function mockHostBridge(impl?: (req: HostToolRequest) => Promise<HostToolResult>): {
  hostToolBridge: HostToolBridge;
  request: ReturnType<typeof vi.fn<HostToolBridge['request']>>;
} {
  const request = vi.fn<HostToolBridge['request']>(
    impl ??
      ((req): Promise<HostToolResult> => {
        if (req.toolName === 'lesson_set_micro_task') {
          return Promise.resolve({
            ok: true,
            output: { taskId: req.input.task.id, check: req.input.task.check },
          });
        }
        return Promise.resolve({
          ok: true,
          output: {
            accepted: true,
            taskId: req.input.taskId,
            status: req.input.status,
            recordedEvidence: true,
          },
        });
      }),
  );
  return { hostToolBridge: { request }, request };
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
  it('registers only the M1 working tools by default with exact schemas and descriptions', () => {
    const spy = vi.spyOn(McpServer.prototype, 'registerTool');
    const { bridge } = mockBridge();

    const server = createMcpServer({ bridge });
    expect(server).toBeInstanceOf(McpServer);

    const calls = spy.mock.calls as unknown as [
      string,
      { description?: string; inputSchema?: unknown; outputSchema?: unknown },
    ][];
    expect(calls.map(([name]) => name)).toEqual(M1_TOOL_NAMES);
    expect(M1_TOOL_NAMES).toEqual([
      'board_add_frame',
      'board_add_text',
      'board_add_curve',
      'board_add_answer_frame',
      'lesson_set_micro_task',
      'submit_verdict',
    ]);

    for (const [name, config] of calls) {
      const def = mcpTools[name as McpToolName];
      expect(config.description).toBe(def.description);
      expect(config.inputSchema).toBe(def.inputSchema);
      expect(config.outputSchema).toBe(def.outputSchema);
    }
  });

  it('registers a custom subset or extended list of tools and rejects unknown tool names', () => {
    const spy = vi.spyOn(McpServer.prototype, 'registerTool');
    const { bridge } = mockBridge();

    createMcpServer({
      bridge,
      tools: ['board_add_frame', 'board_add_frame', 'board_annotate', 'search_materials'],
    });
    const calls = spy.mock.calls as unknown as [string][];
    expect(calls.map(([name]) => name)).toEqual([
      'board_add_frame',
      'board_annotate',
      'search_materials',
    ]);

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
    const m1Dispatcher = createToolDispatcher({ bridge, tools: M1_TOOL_NAMES });

    for (const name of ['board_annotate', 'search_materials', 'board_add_slide']) {
      const result = await m1Dispatcher.call(name, {});
      expect(result.isError, name).toBe(true);
      expect(firstText(result)).toContain('[unknown_tool]');
    }

    const customDispatcher = createToolDispatcher({ bridge, tools: ['board_add_frame'] });

    for (const name of ['unknown_tool', 'toString', '__proto__', 'board_annotate']) {
      const result = await customDispatcher.call(name, {});
      expect(result.isError, name).toBe(true);
      expect(firstText(result)).toContain('[unknown_tool]');
    }

    expect(request).not.toHaveBeenCalled();
  });

  it('distinguishes board bridge_timeout and main timeout with unknown-state guidance', async () => {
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
    const bridgeRes = await callPromise;
    const bridgeText = firstText(bridgeRes);

    expect(bridgeRes.isError).toBe(true);
    expect(bridgeText).toContain('[bridge_timeout]');
    expect(bridgeText).toContain('state is unknown');
    expect(bridgeText).toContain('already be on the board');
    expect(bridgeText).toContain('Do not blindly repeat');

    const SECRET = 'SECRET-board-timeout-5521';
    const mainTimeout = mockBridge(() =>
      Promise.resolve({ ok: false, error: { code: 'timeout', message: SECRET } }),
    );
    const mainRes = await createToolDispatcher({ bridge: mainTimeout.bridge }).call(
      'board_add_frame',
      { element: { frame: 'Step 1' } },
    );
    const mainText = firstText(mainRes);

    expect(mainRes.isError).toBe(true);
    expect(mainText).toContain('[timeout]');
    expect(mainText).not.toContain('[bridge_timeout]');
    expect(mainText).toContain('state is unknown');
    expect(mainText).toContain('already be on the board');
    expect(mainText).toContain('Do not blindly repeat');
    expect(mainText).not.toContain(SECRET);
    expect(mainText).not.toBe(bridgeText);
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

describe('createToolDispatcher: host tools', () => {
  const SECRET_NUMBER = '918273.6451';
  const SECRET_OPTION = 'opt-zq7-secret-choice';
  const SECRET_HINT = 'HINT-kx93-shift-demand';
  const SECRET_RUBRIC = 'RUBRIC-vx42-must-label-axes';
  const SECRET_EXC = 'EXC-mp81-internal-stack';
  const ALL_SECRETS = [SECRET_NUMBER, SECRET_OPTION, SECRET_HINT, SECRET_RUBRIC, SECRET_EXC];

  const VALID_SET_TASK = {
    task: {
      id: 'task-num-1',
      conceptId: 'concept-a',
      prompt: 'Compute equilibrium price.',
      check: 'number',
      tolerance: 0.5,
      expectedAnswer: { check: 'number', value: Number(SECRET_NUMBER) },
      hints: [{ level: 'hint', text: SECRET_HINT }],
    },
  };

  const VALID_FREEHAND_TASK = {
    task: {
      id: 'task-free-1',
      conceptId: 'concept-a',
      prompt: 'Sketch the shift.',
      check: 'freehand',
      rubric: SECRET_RUBRIC,
      hints: [{ level: 'hint', text: SECRET_HINT }],
    },
  };

  const VALID_VERDICT = {
    taskId: 'task-free-1',
    frameId: 'answer-1',
    status: 'partial',
    summary: 'Direction is right; explain why.',
  };

  function expectNoSecrets(value: unknown): void {
    const text = JSON.stringify(value);
    for (const secret of ALL_SECRETS) {
      expect(text).not.toContain(secret);
    }
  }

  it('forwards valid lesson_set_micro_task and submit_verdict to hostToolBridge', async () => {
    const { bridge, request: boardRequest } = mockBridge();
    const { hostToolBridge, request: hostRequest } = mockHostBridge();
    const dispatcher = createToolDispatcher({ bridge, hostToolBridge });

    const taskRes = await dispatcher.call('lesson_set_micro_task', VALID_SET_TASK);
    expect(taskRes).toEqual({
      content: [{ type: 'text', text: JSON.stringify({ taskId: 'task-num-1', check: 'number' }) }],
      structuredContent: { taskId: 'task-num-1', check: 'number' },
    });

    const verdictRes = await dispatcher.call('submit_verdict', VALID_VERDICT);
    expect(verdictRes).toEqual({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            accepted: true,
            taskId: 'task-free-1',
            status: 'partial',
            recordedEvidence: true,
          }),
        },
      ],
      structuredContent: {
        accepted: true,
        taskId: 'task-free-1',
        status: 'partial',
        recordedEvidence: true,
      },
    });

    expect(hostRequest).toHaveBeenCalledTimes(2);
    expect(hostRequest).toHaveBeenNthCalledWith(1, {
      toolName: 'lesson_set_micro_task',
      input: VALID_SET_TASK,
    });
    expect(hostRequest).toHaveBeenNthCalledWith(2, {
      toolName: 'submit_verdict',
      input: VALID_VERDICT,
    });
    expect(boardRequest).not.toHaveBeenCalled();
  });

  it('returns not_available for both host tools when hostToolBridge is omitted', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const { bridge } = mockBridge();
    const dispatcher = createToolDispatcher({ bridge });

    const taskRes = await dispatcher.call('lesson_set_micro_task', VALID_SET_TASK);
    expect(taskRes.isError).toBe(true);
    expect(firstText(taskRes)).toContain('[not_available]');
    expect(firstText(taskRes).toLowerCase()).toContain('not available');

    const verdictRes = await dispatcher.call('submit_verdict', VALID_VERDICT);
    expect(verdictRes.isError).toBe(true);
    expect(firstText(verdictRes)).toContain('[not_available]');
    expect(firstText(verdictRes).toLowerCase()).toContain('not available');

    expectNoSecrets(taskRes);
    expectNoSecrets(stderr.mock.calls);
  });

  it('validates input with zod before calling hostToolBridge (including via execute)', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const { bridge } = mockBridge();
    const { hostToolBridge, request } = mockHostBridge();
    const dispatcher = createToolDispatcher({ bridge, hostToolBridge });

    const badTolerance = await dispatcher.call('lesson_set_micro_task', {
      task: {
        id: 'task-bad-tol',
        conceptId: 'concept-a',
        prompt: 'Compute equilibrium price.',
        check: 'number',
        tolerance: 500_000,
        expectedAnswer: { check: 'number', value: Number(SECRET_NUMBER) },
        hints: [{ level: 'hint', text: SECRET_HINT }],
      },
    });
    expect(badTolerance.isError).toBe(true);
    expect(firstText(badTolerance)).toContain('[invalid_input]');
    expectNoSecrets(badTolerance);

    const badChoice = await dispatcher.execute('lesson_set_micro_task', {
      task: {
        id: 'task-bad-choice',
        conceptId: 'concept-a',
        prompt: 'Choose one.',
        check: 'choice',
        options: [
          { id: 'opt-a', label: 'A' },
          { id: 'opt-b', label: 'B' },
        ],
        expectedAnswer: { check: 'choice', optionId: SECRET_OPTION },
      },
    });
    expect(badChoice.isError).toBe(true);
    expect(firstText(badChoice)).toContain('[invalid_input]');
    expectNoSecrets(badChoice);

    const badVerdict = await dispatcher.call('submit_verdict', {
      ...VALID_VERDICT,
      status: 'maybe',
    });
    expect(badVerdict.isError).toBe(true);
    expect(firstText(badVerdict)).toContain('[invalid_input]');

    expect(request).not.toHaveBeenCalled();
    expectNoSecrets(stderr.mock.calls);
  });

  it('passes valid open host refusal codes and safe text to the model', async () => {
    const refusalCases: [string, Record<string, unknown>, string, string][] = [
      [
        'lesson_set_micro_task',
        VALID_SET_TASK,
        'no_active_turn',
        'No active lesson turn accepts this task.',
      ],
      [
        'lesson_set_micro_task',
        VALID_FREEHAND_TASK,
        'task_frame_mismatch',
        'Task id conflicts with an active frame.',
      ],
      [
        'submit_verdict',
        VALID_VERDICT,
        'no_active_check',
        'There is no active freehand check waiting for a verdict.',
      ],
      ['submit_verdict', VALID_VERDICT, 'verdict_mismatch', 'Task or frame does not match check.'],
      [
        'submit_verdict',
        VALID_VERDICT,
        'verdict_already_submitted',
        'A verdict has already been submitted for this check.',
      ],
    ];

    for (const [tool, input, code, message] of refusalCases) {
      const { bridge } = mockBridge();
      const { hostToolBridge } = mockHostBridge(() =>
        Promise.resolve({ ok: false, error: { code, message } }),
      );
      const res = await createToolDispatcher({ bridge, hostToolBridge }).call(tool, input);
      expect(res.isError, `${tool}:${code}`).toBe(true);
      expect(firstText(res)).toContain(`[${code}]`);
      expect(firstText(res)).toContain(message);
    }
  });

  it('turns invalid host output and invalid refusal shapes into safe errors', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const { bridge } = mockBridge();

    const leakyOutput = mockHostBridge(() =>
      Promise.resolve({
        ok: true,
        output: {
          taskId: 'task-num-1',
          check: 'number',
          expectedAnswer: SECRET_NUMBER,
          rubric: SECRET_RUBRIC,
        } as unknown as { taskId: string; check: 'number' },
      }),
    );
    const badTaskOut = await createToolDispatcher({
      bridge,
      hostToolBridge: leakyOutput.hostToolBridge,
    }).call('lesson_set_micro_task', VALID_SET_TASK);
    expect(badTaskOut.isError).toBe(true);
    expect(firstText(badTaskOut)).toContain('[invalid_output]');
    expectNoSecrets(badTaskOut);

    const badVerdictOut = mockHostBridge(() =>
      Promise.resolve({
        ok: true,
        output: { accepted: 'yes' } as unknown as {
          accepted: boolean;
          taskId: string;
          status: 'partial';
          recordedEvidence: boolean;
        },
      }),
    );
    const verdictOutRes = await createToolDispatcher({
      bridge,
      hostToolBridge: badVerdictOut.hostToolBridge,
    }).call('submit_verdict', VALID_VERDICT);
    expect(verdictOutRes.isError).toBe(true);
    expect(firstText(verdictOutRes)).toContain('[invalid_output]');

    const badRefusalCode = mockHostBridge(() =>
      Promise.resolve({
        ok: false,
        error: { code: 'BAD CODE', message: SECRET_EXC },
      }),
    );
    const badCodeRes = await createToolDispatcher({
      bridge,
      hostToolBridge: badRefusalCode.hostToolBridge,
    }).call('submit_verdict', VALID_VERDICT);
    expect(badCodeRes.isError).toBe(true);
    expect(firstText(badCodeRes)).toContain('[invalid_output]');
    expectNoSecrets(badCodeRes);

    const tooLongRefusal = mockHostBridge(() =>
      Promise.resolve({
        ok: false,
        error: {
          code: 'no_active_check',
          message: SECRET_EXC.repeat(Math.ceil((MAX_HOST_TOOL_ERROR_MESSAGE_CHARS + 10) / 10)),
        },
      }),
    );
    const tooLongRes = await createToolDispatcher({
      bridge,
      hostToolBridge: tooLongRefusal.hostToolBridge,
    }).call('submit_verdict', VALID_VERDICT);
    expect(tooLongRes.isError).toBe(true);
    expect(firstText(tooLongRes)).toContain('[invalid_output]');
    expectNoSecrets(tooLongRes);

    expectNoSecrets(stderr.mock.calls);
  });

  it('masks internal refusals, exceptions, and malformed host results without leaking secrets', async () => {
    const cases: [string, () => Promise<HostToolResult>][] = [
      ['thrown Error', () => Promise.reject(new Error(`${SECRET_EXC} ${SECRET_NUMBER}`))],
      [
        'HostToolBridgeError bridge_error',
        () => Promise.reject(new HostToolBridgeError('bridge_error', SECRET_EXC)),
      ],
      [
        'host internal error',
        () => Promise.resolve({ ok: false, error: { code: 'internal', message: SECRET_EXC } }),
      ],
      ['not a result at all', () => Promise.resolve(undefined as unknown as HostToolResult)],
    ];

    for (const [tool, input] of [
      ['lesson_set_micro_task', VALID_SET_TASK],
      ['submit_verdict', VALID_VERDICT],
    ] as const) {
      for (const [label, impl] of cases) {
        const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
        const { bridge } = mockBridge();
        const { hostToolBridge } = mockHostBridge(impl);
        const res = await createToolDispatcher({ bridge, hostToolBridge }).call(tool, input);

        expect(res.isError, `${tool}: ${label}`).toBe(true);
        expectNoSecrets(res);
        expect(stderr).toHaveBeenCalled();
        expectNoSecrets(stderr.mock.calls);
        stderr.mockRestore();
      }
    }
  });

  it('distinguishes host bridge_timeout and timeout with non-drawing unknown-state guidance', async () => {
    vi.useFakeTimers();
    const { bridge } = mockBridge();

    for (const [tool, input] of [
      ['lesson_set_micro_task', VALID_SET_TASK],
      ['submit_verdict', VALID_VERDICT],
    ] as const) {
      const pendingHost = createPendingHostToolBridge({
        transport: { send() {} },
        timeoutMs: 100,
      });
      const dispatcher = createToolDispatcher({ bridge, hostToolBridge: pendingHost });
      const callPromise = dispatcher.call(tool, input);
      await vi.advanceTimersByTimeAsync(100);
      const bridgeRes = await callPromise;
      const bridgeText = firstText(bridgeRes);

      expect(bridgeRes.isError, tool).toBe(true);
      expect(bridgeText).toContain('[bridge_timeout]');
      expect(bridgeText).toContain('state is unknown');
      expect(bridgeText).toContain('already have been applied');
      expect(bridgeText).toContain('Do not blindly repeat');
      expect(bridgeText).not.toContain('on the board');
      expectNoSecrets(bridgeRes);

      const { hostToolBridge: timeoutHost } = mockHostBridge(() =>
        Promise.resolve({ ok: false, error: { code: 'timeout', message: SECRET_EXC } }),
      );
      const hostRes = await createToolDispatcher({ bridge, hostToolBridge: timeoutHost }).call(
        tool,
        input,
      );
      const hostText = firstText(hostRes);

      expect(hostRes.isError, tool).toBe(true);
      expect(hostText).toContain('[timeout]');
      expect(hostText).not.toContain('[bridge_timeout]');
      expect(hostText).toContain('state is unknown');
      expect(hostText).toContain('already have been applied');
      expect(hostText).toContain('Do not blindly repeat');
      expect(hostText).not.toContain('on the board');
      expectNoSecrets(hostRes);
      expect(hostText).not.toBe(bridgeText);
    }
  });
});

describe('learning MCP tools', () => {
  const outputs = {
    concepts_save: { saved: true, courseId: 'course-1', conceptCount: 1, edgeCount: 0 },
    plan_save: { saved: true, courseId: 'course-1', itemCount: 1, lockedCount: 0 },
    learner_get_state: {
      courseId: 'course-1',
      concepts: [],
      weakConceptIds: ['concept-a'],
      fadingConceptIds: ['concept-b'],
      misconceptions: [],
    },
    learner_record_misconception: { id: 'm-1', conceptId: 'concept-a', recorded: true },
    review_items_save: { saved: true, courseId: 'course-1', savedCount: 1, codeCheckedCount: 1 },
  } satisfies Record<LearningToolName, unknown>;

  it('advertises only configured operations and honors explicit restrictions', () => {
    const spy = vi.spyOn(McpServer.prototype, 'registerTool');
    const { bridge } = mockBridge();
    const learningTools = { plan_save: () => Promise.resolve(outputs.plan_save) };
    createMcpServer({ bridge, learningTools });
    expect(spy.mock.calls.map(([name]) => name)).toEqual([...M1_TOOL_NAMES, 'plan_save']);
    spy.mockClear();
    createMcpServer({ bridge, learningTools, tools: ['board_add_frame'] });
    expect(spy.mock.calls.map(([name]) => name)).toEqual(['board_add_frame']);
  });

  it.each(LEARNING_TOOL_NAMES)('routes %s only to its session handler', async (name) => {
    const { bridge, request } = mockBridge();
    const { hostToolBridge, request: hostRequest } = mockHostBridge();
    const handler = vi.fn(() => Promise.resolve(outputs[name]));
    const learningTools: LearningTools = { [name]: handler };
    const dispatcher = createToolDispatcher({ bridge, hostToolBridge, learningTools });
    const input = VALID_NON_BOARD_INPUTS[name];
    const result = await dispatcher.call(name, input);
    expect(result).toMatchObject({ structuredContent: outputs[name] });
    expect(handler).toHaveBeenCalledExactlyOnceWith(input);
    expect(hostRequest).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    const unavailable = await createToolDispatcher({ bridge }).call(name, input);
    expect(firstText(unavailable)).toContain('[not_available]');
  });

  it('rejects invalid graphs, plans, confidence and review items before any write', async () => {
    const { bridge } = mockBridge();
    const save = vi.fn<() => Promise<never>>();
    const dispatcher = createToolDispatcher({
      bridge,
      learningTools: {
        concepts_save: save,
        plan_save: save,
        learner_record_misconception: save,
        review_items_save: save,
      },
    });
    const {
      concepts_save: graph,
      plan_save: plan,
      review_items_save: review,
    } = VALID_NON_BOARD_INPUTS;
    const cases = [
      [
        'concepts_save',
        { ...graph, concepts: [...graph.concepts, ...graph.concepts] },
        'duplicate concept id',
      ],
      [
        'plan_save',
        { ...plan, items: [...plan.items, ...plan.items] },
        'duplicate plan item order',
      ],
      [
        'learner_record_misconception',
        { ...VALID_NON_BOARD_INPUTS.learner_record_misconception, confidence: 'confident' },
        'confidence',
      ],
      [
        'review_items_save',
        { ...review, items: [...review.items, ...review.items] },
        'duplicate review item id',
      ],
    ] as const;
    for (const [name, input, issue] of cases) {
      const result = await dispatcher.call(name, input);
      expect(result.isError).toBe(true);
      expect(firstText(result)).toContain('[invalid_input]');
      expect(firstText(result)).toContain(issue);
    }
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps unexpected output and exception details out of diagnostics and model replies', async () => {
    const { bridge } = mockBridge();
    const logError = vi.fn();
    const dispatcher = createToolDispatcher({
      bridge,
      logError,
      learningTools: {
        plan_save: () => Promise.resolve({ ...outputs.plan_save, privateText: 'SECRET' }),
        concepts_save: () => Promise.reject(new Error('SECRET')),
      },
    });
    const bad = await dispatcher.call('plan_save', VALID_NON_BOARD_INPUTS.plan_save);
    const failed = await dispatcher.call('concepts_save', VALID_NON_BOARD_INPUTS.concepts_save);
    expect(firstText(bad)).toContain('[invalid_output]');
    expect(firstText(failed)).toContain('[internal]');
    expect(JSON.stringify([bad, failed, logError.mock.calls])).not.toContain('SECRET');
  });
});

describe('createToolDispatcher: non-board stubs', () => {
  it('validates input first and returns not_implemented for remaining catalog stubs', async () => {
    const { bridge, request } = mockBridge();
    const dispatcher = createToolDispatcher({ bridge, tools: MCP_TOOL_NAMES });

    const invalid = await dispatcher.call('lesson_set_stage', { lessonId: 42 });
    expect(invalid.isError).toBe(true);
    expect(firstText(invalid)).toContain('[invalid_input]');

    for (const [name, args] of Object.entries(VALID_NON_BOARD_INPUTS)) {
      if (isHostToolName(name) || isLearningToolName(name)) continue;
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
