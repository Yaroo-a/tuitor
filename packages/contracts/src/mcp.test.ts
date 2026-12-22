import { describe, expect, it } from 'vitest';
import * as contractFixtures from './fixtures/index.js';
import { invalidToolInputs, validToolInputs, validToolOutputs } from './fixtures/mcp.js';
import * as publicContracts from './index.js';
import { mcpJsonSchemas } from './json-schema.js';
import {
  MAX_MATERIAL_CONTENT_CHARS,
  MAX_MODEL_RELATIVE_TOLERANCE,
  MAX_MODEL_ZERO_TOLERANCE,
  MCP_TOOL_NAMES,
  PngImage,
  SafeMaterialPath,
  isMcpToolName,
  maxModelTolerance,
  mcpTools,
  parseToolInput,
  parseToolOutput,
  parseToolResultReport,
} from './mcp.js';
import { MAX_IMAGE_BASE64_CHARS } from './provider.js';

describe('MCP tool catalog', () => {
  it('contains all required tools from the contract', () => {
    const required = [
      'board_add_frame',
      'board_add_text',
      'board_add_curve',
      'board_add_series',
      'board_add_slide',
      'board_add_image',
      'board_add_diagram',
      'board_annotate',
      'board_add_answer_frame',
      'submit_verdict',
      'search_materials',
      'read_material',
      'get_slide_image',
      'lesson_get_state',
      'lesson_set_stage',
      'lesson_save_summary',
      'lesson_set_micro_task',
      'learner_get_state',
      'learner_record_misconception',
      'concepts_save',
      'plan_save',
      'review_items_save',
    ];
    for (const name of required) {
      expect(MCP_TOOL_NAMES).toContain(name);
      expect(isMcpToolName(name)).toBe(true);
    }
  });

  it('does not leak *Placeholder schemas from the public entrypoint', () => {
    const leaked = Object.keys(publicContracts).filter((key) => key.endsWith('Placeholder'));
    expect(leaked).toEqual([]);
  });

  for (const name of MCP_TOOL_NAMES) {
    it(`${name}: valid input and output pass parse helpers`, () => {
      const parsedIn = parseToolInput(name, validToolInputs[name]);
      expect(parsedIn.ok, parsedIn.ok ? '' : JSON.stringify(parsedIn.error)).toBe(true);

      const parsedOut = parseToolOutput(name, validToolOutputs[name]);
      expect(parsedOut.ok, parsedOut.ok ? '' : JSON.stringify(parsedOut.error)).toBe(true);

      expect(mcpTools[name].description.trim().length).toBeGreaterThan(0);
    });
  }

  for (const { tool, caseName, input } of invalidToolInputs) {
    it(`${tool}: ${caseName}`, () => {
      const res = parseToolInput(tool, input);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('invalid_input');
        expect(res.error.tool).toBe(tool);
        expect(res.error.issues.length).toBeGreaterThan(0);
      }
    });
  }

  it('SafeMaterialPath allows relative paths (including colon after slash) and blocks unsafe ones', () => {
    expect(SafeMaterialPath.safeParse('slides/lecture1.pdf').success).toBe(true);
    expect(SafeMaterialPath.safeParse('slides/part1:intro.pdf').success).toBe(true);
    expect(SafeMaterialPath.safeParse('slides/bad\0.pdf').success).toBe(false);
    expect(SafeMaterialPath.safeParse('file:///etc/passwd').success).toBe(false);
    expect(SafeMaterialPath.safeParse('file:lecture1.pdf').success).toBe(false);
    expect(SafeMaterialPath.safeParse('https://example.com/a.pdf').success).toBe(false);
    expect(SafeMaterialPath.safeParse('../escape.pdf').success).toBe(false);
  });

  it('enforces metadata-only get_slide_image output and size limits', () => {
    const withEmbeddedImage = parseToolOutput('get_slide_image', {
      material: 'slides/lecture1.pdf',
      page: 1,
      width: 1280,
      height: 720,
      mimeType: 'image/png',
      image: { mimeType: 'image/png', data: 'iVBORw0KGgo=' },
    });
    expect(withEmbeddedImage.ok).toBe(false);
    if (!withEmbeddedImage.ok) expect(withEmbeddedImage.error.code).toBe('invalid_output');

    const oversizedRead = parseToolOutput('read_material', {
      path: 'slides/lecture1.pdf',
      content: 'a'.repeat(MAX_MATERIAL_CONTENT_CHARS + 1),
      truncated: true,
    });
    expect(oversizedRead.ok).toBe(false);
    if (!oversizedRead.ok) expect(oversizedRead.error.code).toBe('invalid_output');

    const oversizedPng = PngImage.safeParse({
      mimeType: 'image/png',
      data: 'A'.repeat(MAX_IMAGE_BASE64_CHARS + 4),
    });
    expect(oversizedPng.success).toBe(false);
  });

  it('documents key semantic constraints in tool descriptions', () => {
    expect(mcpTools.submit_verdict.description).toContain('only for freehand answers');
    expect(mcpTools.submit_verdict.description).not.toContain('typically');
    expect(mcpTools.submit_verdict.description).toContain('never used to place board elements');
    expect(mcpTools.get_slide_image.description).toContain('ImageContent');
    expect(mcpTools.learner_record_misconception.description).toContain('confident but wrong');
    expect(mcpTools.board_add_diagram.description).toContain('whole block');
    expect(mcpTools.board_add_text.description).toContain('board_add_frame');
    expect(mcpTools.lesson_set_micro_task.description).toContain('board_add_answer_frame');
    expect(mcpTools.lesson_set_micro_task.description).toContain('Never write expectedAnswer');
    expect(mcpTools.lesson_set_micro_task.description).toContain('already has a submitted answer');
    expect(mcpTools.lesson_set_micro_task.description).toContain('25%');
    expect(mcpTools.lesson_set_micro_task.description).toContain('0.5');
    expect(mcpTools.review_items_save.description).toContain('25%');
    expect(mcpTools.review_items_save.description).toContain('0.5');
    expect(SafeMaterialPath.description).toContain('course directory');
    expect(SafeMaterialPath.description).toContain('slides/lecture5.pdf');
  });

  it('enforces model tolerance caps at exact boundaries, negative values, and zero', () => {
    expect(MAX_MODEL_RELATIVE_TOLERANCE).toBe(0.25);
    expect(MAX_MODEL_ZERO_TOLERANCE).toBe(0.5);
    expect(maxModelTolerance(100)).toBe(25);
    expect(maxModelTolerance(-40)).toBe(10);
    expect(maxModelTolerance(0)).toBe(0.5);
    expect(maxModelTolerance(-0)).toBe(0.5);

    const cases: Array<{ label: string; expected: number; tolerance: number; ok: boolean }> = [
      { label: 'positive exact boundary', expected: 100, tolerance: 25, ok: true },
      { label: 'positive above boundary', expected: 100, tolerance: 25.0001, ok: false },
      { label: 'decimal exact boundary', expected: 0.1, tolerance: 0.025, ok: true },
      { label: 'decimal above boundary', expected: 0.1, tolerance: 0.0250001, ok: false },
      { label: 'negative exact boundary', expected: -40, tolerance: 10, ok: true },
      { label: 'negative above boundary', expected: -40, tolerance: 10.0001, ok: false },
      { label: 'zero exact boundary', expected: 0, tolerance: 0.5, ok: true },
      { label: 'zero above boundary', expected: 0, tolerance: 0.500001, ok: false },
      { label: 'negative zero exact boundary', expected: -0, tolerance: 0.5, ok: true },
      { label: 'negative zero above boundary', expected: -0, tolerance: 0.500001, ok: false },
      { label: 'zero tolerance allowed', expected: 10, tolerance: 0, ok: true },
    ];

    for (const c of cases) {
      const microRes = parseToolInput('lesson_set_micro_task', {
        task: {
          id: 'task-tol-1',
          conceptId: 'concept-a',
          prompt: 'Compute X.',
          check: 'number',
          tolerance: c.tolerance,
          expectedAnswer: { check: 'number', value: c.expected },
        },
      });
      expect(microRes.ok, `lesson_set_micro_task ${c.label}`).toBe(c.ok);

      const reviewRes = parseToolInput('review_items_save', {
        courseId: 'course-1',
        items: [
          {
            id: 'rev-tol-1',
            conceptId: 'concept-a',
            format: 'quick_calc',
            check: 'number',
            prompt: 'Compute X.',
            estimatedSeconds: 30,
            tolerance: c.tolerance,
            expectedAnswer: { check: 'number', value: c.expected },
          },
        ],
      });
      expect(reviewRes.ok, `review_items_save ${c.label}`).toBe(c.ok);
    }
  });

  it('does not leak expected answers or derived bounds in validation errors', () => {
    const secretNumber = 73.1945;
    const secretTolerance = 41.7329;
    const secretQuarter = maxModelTolerance(secretNumber);
    const secretQuarterShort = secretQuarter.toFixed(3);
    const secretOptionId = 'secret-opt-7f3';
    const secretInvalidOptionId = 'secret-opt-7f3!';
    const secretDirection = 'down';
    const secretInvalidDirection = 'secret-dir-9x';
    const secretCheck = 'secret-check-8z';
    const secretHint1 = 'secret-hint-4k2';
    const secretHint2 = 'secret-hint-9m1';
    const secretRubric = 'secret-rubric-8q1';
    const expectedToleranceRule =
      'tolerance must be at most 25% of |expected|, or 0.5 when expected is 0';

    const defaultSecrets = [
      String(secretNumber),
      String(secretQuarter),
      secretQuarterShort,
      String(secretTolerance),
      secretOptionId,
      secretInvalidOptionId,
      secretInvalidDirection,
      secretCheck,
      secretHint1,
      secretHint2,
      secretRubric,
    ];

    function expectNoLeak(
      tool: 'lesson_set_micro_task' | 'review_items_save',
      caseName: string,
      input: unknown,
      extraSecrets: readonly string[] = [],
      expectedPath?: string,
      expectedMessage?: string,
    ): void {
      const res = parseToolInput(tool, input);
      expect(res.ok, `${tool} (${caseName}) should fail`).toBe(false);
      if (res.ok) return;
      expect(res.error.code).toBe('invalid_input');
      expect(res.error.issues.length).toBeGreaterThan(0);

      const serialized = JSON.stringify(res.error);
      for (const secret of [...defaultSecrets, ...extraSecrets]) {
        expect(serialized, `${tool} (${caseName}) leaked "${secret}"`).not.toContain(secret);
      }
      if (expectedPath !== undefined) {
        expect(
          res.error.issues.some((issue) => issue.path === expectedPath),
          `${tool} (${caseName}) missing issue path "${expectedPath}" in ${serialized}`,
        ).toBe(true);
      }
      if (expectedMessage !== undefined) {
        expect(
          res.error.issues.some((issue) => issue.message === expectedMessage),
          `${tool} (${caseName}) missing message "${expectedMessage}" in ${serialized}`,
        ).toBe(true);
      }
    }

    const baseTask = {
      id: 'task-leak-1',
      conceptId: 'concept-a',
      prompt: 'Solve it.',
    };
    const baseReview = {
      id: 'rev-leak-1',
      conceptId: 'concept-a',
      format: 'quick_calc',
      prompt: 'Solve it.',
      estimatedSeconds: 30,
    };

    const taskCases: Array<{
      label: string;
      task: unknown;
      extraSecrets?: readonly string[];
      path?: string;
      message?: string;
    }> = [
      {
        label: 'tolerance too large (non-zero)',
        task: {
          ...baseTask,
          check: 'number',
          tolerance: secretTolerance,
          expectedAnswer: { check: 'number', value: secretNumber },
        },
        path: 'task.tolerance',
        message: expectedToleranceRule,
      },
      {
        label: 'tolerance too large (zero)',
        task: {
          ...baseTask,
          check: 'number',
          tolerance: 1.7329,
          expectedAnswer: { check: 'number', value: 0 },
        },
        extraSecrets: ['1.7329', 'when expectedAnswer.value is 0'],
        path: 'task.tolerance',
        message: expectedToleranceRule,
      },
      {
        label: 'direction not in directions',
        task: {
          ...baseTask,
          check: 'direction',
          directions: ['left', 'right'],
          expectedAnswer: { check: 'direction', value: secretDirection },
        },
        extraSecrets: [secretDirection],
        path: 'task.expectedAnswer.value',
        message: 'expectedAnswer.value must be one of directions',
      },
      {
        label: 'direction invalid enum value',
        task: {
          ...baseTask,
          check: 'direction',
          directions: ['left', 'right'],
          expectedAnswer: { check: 'direction', value: secretInvalidDirection },
        },
        path: 'task.expectedAnswer.value',
      },
      {
        label: 'choice optionId not in options',
        task: {
          ...baseTask,
          check: 'choice',
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
          expectedAnswer: { check: 'choice', optionId: secretOptionId },
        },
        path: 'task.expectedAnswer.optionId',
        message: 'expectedAnswer.optionId must be one of options[].id',
      },
      {
        label: 'choice optionId invalid format',
        task: {
          ...baseTask,
          check: 'choice',
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
          expectedAnswer: { check: 'choice', optionId: secretInvalidOptionId },
        },
        path: 'task.expectedAnswer.optionId',
      },
      {
        label: 'check type mismatch (number vs direction)',
        task: {
          ...baseTask,
          check: 'number',
          expectedAnswer: { check: 'direction', value: secretDirection },
        },
        extraSecrets: [secretDirection],
        path: 'task.expectedAnswer.check',
      },
      {
        label: 'check type mismatch (choice vs number)',
        task: {
          ...baseTask,
          check: 'choice',
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
          expectedAnswer: { check: 'number', value: secretNumber },
        },
        path: 'task.expectedAnswer.check',
      },
      {
        label: 'invalid discriminator check',
        task: {
          ...baseTask,
          check: secretCheck,
          expectedAnswer: { check: secretCheck, value: secretNumber },
        },
        path: 'task.check',
      },
      {
        label: 'unknown key on freehand carrying expectedAnswer',
        task: {
          ...baseTask,
          check: 'freehand',
          rubric: secretRubric,
          expectedAnswer: { check: 'number', value: secretNumber },
        },
      },
      {
        label: 'unknown key inside expectedAnswer and on task',
        task: {
          ...baseTask,
          check: 'number',
          extraTaskField: secretOptionId,
          expectedAnswer: { check: 'number', value: secretNumber, extraAnswerField: secretHint1 },
        },
      },
      {
        label: 'wrong types on expectedAnswer and tolerance',
        task: {
          ...baseTask,
          check: 'number',
          tolerance: secretHint1,
          expectedAnswer: { check: 'number', value: secretOptionId },
        },
      },
      {
        label: 'wrong type on choice optionId',
        task: {
          ...baseTask,
          check: 'choice',
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
          expectedAnswer: { check: 'choice', optionId: secretNumber },
        },
      },
      {
        label: 'out-of-order hints with secret hint text',
        task: {
          ...baseTask,
          check: 'number',
          expectedAnswer: { check: 'number', value: secretNumber },
          hints: [
            { level: 'hint', text: secretHint1 },
            { level: 'hint', text: secretHint2 },
          ],
        },
        path: 'task.hints.1.level',
      },
      {
        label: 'oversized rubric with secret text',
        task: {
          ...baseTask,
          check: 'freehand',
          rubric: `${'r'.repeat(2000)}${secretRubric}`,
        },
        path: 'task.rubric',
      },
    ];

    for (const c of taskCases) {
      expectNoLeak(
        'lesson_set_micro_task',
        c.label,
        { task: c.task },
        c.extraSecrets,
        c.path,
        c.message,
      );
    }

    const reviewCases: Array<{
      label: string;
      item: unknown;
      extraSecrets?: readonly string[];
      path?: string;
      message?: string;
    }> = [
      {
        label: 'tolerance too large (non-zero)',
        item: {
          ...baseReview,
          check: 'number',
          tolerance: secretTolerance,
          expectedAnswer: { check: 'number', value: secretNumber },
        },
        path: 'items.0.tolerance',
        message: expectedToleranceRule,
      },
      {
        label: 'tolerance too large (zero)',
        item: {
          ...baseReview,
          check: 'number',
          tolerance: 1.7329,
          expectedAnswer: { check: 'number', value: 0 },
        },
        extraSecrets: ['1.7329', 'when expectedAnswer.value is 0'],
        path: 'items.0.tolerance',
        message: expectedToleranceRule,
      },
      {
        label: 'direction not in directions',
        item: {
          ...baseReview,
          format: 'predict',
          check: 'direction',
          directions: ['left', 'right'],
          expectedAnswer: { check: 'direction', value: secretDirection },
        },
        extraSecrets: [secretDirection],
        path: 'items.0.expectedAnswer.value',
        message: 'expectedAnswer.value must be one of directions',
      },
      {
        label: 'direction invalid enum value',
        item: {
          ...baseReview,
          format: 'predict',
          check: 'direction',
          directions: ['left', 'right'],
          expectedAnswer: { check: 'direction', value: secretInvalidDirection },
        },
        path: 'items.0.expectedAnswer.value',
      },
      {
        label: 'choice optionId not in options',
        item: {
          ...baseReview,
          format: 'find_error',
          check: 'choice',
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
          expectedAnswer: { check: 'choice', optionId: secretOptionId },
        },
        path: 'items.0.expectedAnswer.optionId',
        message: 'expectedAnswer.optionId must be one of options[].id',
      },
      {
        label: 'choice optionId invalid format',
        item: {
          ...baseReview,
          format: 'find_error',
          check: 'choice',
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
          expectedAnswer: { check: 'choice', optionId: secretInvalidOptionId },
        },
        path: 'items.0.expectedAnswer.optionId',
      },
      {
        label: 'check type mismatch (number vs direction)',
        item: {
          ...baseReview,
          check: 'number',
          expectedAnswer: { check: 'direction', value: secretDirection },
        },
        extraSecrets: [secretDirection],
        path: 'items.0.expectedAnswer.check',
      },
      {
        label: 'check type mismatch (choice vs number)',
        item: {
          ...baseReview,
          format: 'find_error',
          check: 'choice',
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
          expectedAnswer: { check: 'number', value: secretNumber },
        },
        path: 'items.0.expectedAnswer.check',
      },
      {
        label: 'invalid discriminator check',
        item: {
          ...baseReview,
          check: secretCheck,
          expectedAnswer: { check: secretCheck, value: secretNumber },
        },
        path: 'items.0.check',
      },
      {
        label: 'unknown key on freehand carrying expectedAnswer',
        item: {
          ...baseReview,
          format: 'draw_from_memory',
          check: 'freehand',
          expectedAnswer: { check: 'number', value: secretNumber },
        },
      },
      {
        label: 'unknown keys carrying hints and extra answer field',
        item: {
          ...baseReview,
          check: 'number',
          hints: [{ level: 'hint', text: secretHint1 }],
          expectedAnswer: { check: 'number', value: secretNumber, extraAnswerField: secretHint2 },
        },
      },
      {
        label: 'wrong types on expectedAnswer and tolerance',
        item: {
          ...baseReview,
          check: 'number',
          tolerance: secretHint1,
          expectedAnswer: { check: 'number', value: secretOptionId },
        },
      },
      {
        label: 'wrong type on choice optionId',
        item: {
          ...baseReview,
          format: 'find_error',
          check: 'choice',
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
          expectedAnswer: { check: 'choice', optionId: secretNumber },
        },
      },
    ];

    for (const c of reviewCases) {
      expectNoLeak(
        'review_items_save',
        c.label,
        { courseId: 'course-1', items: [c.item] },
        c.extraSecrets,
        c.path,
        c.message,
      );
    }
  });

  it('lesson_set_micro_task output returns only taskId and check', () => {
    expect(parseToolOutput('lesson_set_micro_task', { taskId: 'task-1', check: 'number' }).ok).toBe(
      true,
    );
    expect(
      parseToolOutput('lesson_set_micro_task', {
        taskId: 'task-1',
        check: 'number',
        expectedAnswer: { check: 'number', value: 42 },
      }).ok,
    ).toBe(false);
    expect(
      parseToolOutput('lesson_set_micro_task', {
        taskId: 'task-1',
        check: 'number',
        hints: [{ level: 'hint', text: 'secret' }],
      }).ok,
    ).toBe(false);
    expect(
      parseToolOutput('lesson_set_micro_task', {
        taskId: 'task-1',
        check: 'number',
        tolerance: 0.1,
      }).ok,
    ).toBe(false);
  });

  it('board tool outputs accept optional latex_invalid warning', () => {
    const withWarning = parseToolOutput('board_add_text', {
      id: 'text-1',
      warning: { code: 'latex_invalid', message: 'LaTeX failed; rendered as marked plain text.' },
    });
    expect(withWarning.ok).toBe(true);

    const badWarning = parseToolOutput('board_add_text', {
      id: 'text-1',
      warning: { code: 'not_a_code', message: 'oops' },
    });
    expect(badWarning.ok).toBe(false);
    if (!badWarning.ok) expect(badWarning.error.code).toBe('invalid_output');
  });

  it('parseToolResultReport validates envelopes, inputs, and outputs against the catalog', () => {
    const frameReport = parseToolResultReport({
      toolName: 'board_add_frame',
      input: validToolInputs.board_add_frame,
      output: validToolOutputs.board_add_frame,
    });
    expect(frameReport.ok).toBe(true);
    if (frameReport.ok && frameReport.data.toolName === 'board_add_frame') {
      expect(frameReport.data.output.id).toBe('frame-1');
    }

    const taskReport = parseToolResultReport({
      toolName: 'lesson_set_micro_task',
      input: validToolInputs.lesson_set_micro_task,
      output: validToolOutputs.lesson_set_micro_task,
    });
    expect(taskReport.ok).toBe(true);

    const badEnvelopes: unknown[] = [
      null,
      'report',
      [],
      { toolName: 'board_add_frame', input: validToolInputs.board_add_frame },
      {
        toolName: 'board_add_frame',
        input: validToolInputs.board_add_frame,
        output: validToolOutputs.board_add_frame,
        extra: true,
      },
    ];
    for (const env of badEnvelopes) {
      expect(parseToolResultReport(env).ok).toBe(false);
    }

    const unknownTool = parseToolResultReport({ toolName: 'toString', input: {}, output: {} });
    expect(unknownTool.ok).toBe(false);
    if (!unknownTool.ok) expect(unknownTool.error.code).toBe('unknown_tool');

    const badInput = parseToolResultReport({
      toolName: 'board_add_frame',
      input: { element: { frame: 'F', x: 1 } },
      output: { id: 'frame-1' },
    });
    expect(badInput.ok).toBe(false);
    if (!badInput.ok) expect(badInput.error.code).toBe('invalid_input');

    const badOutput = parseToolResultReport({
      toolName: 'lesson_set_micro_task',
      input: validToolInputs.lesson_set_micro_task,
      output: {
        taskId: 'task-num-1',
        check: 'number',
        expectedAnswer: { check: 'number', value: 25 },
      },
    });
    expect(badOutput.ok).toBe(false);
    if (!badOutput.ok) expect(badOutput.error.code).toBe('invalid_output');
  });

  it('exports fixtures from ./fixtures subpath and never from main entrypoint', () => {
    const expectedFixtureKeys = [
      'specExamples',
      'validPrimitives',
      'invalidPrimitives',
      'defaultLessonTemplate',
      'validMicroTasks',
      'sampleConceptsFile',
      'samplePlanFile',
      'validToolInputs',
      'validToolOutputs',
    ] as const;
    for (const key of expectedFixtureKeys) {
      expect(key in contractFixtures, `${key} should be exported from fixtures`).toBe(true);
      expect(key in publicContracts, `${key} must not be exported from main index`).toBe(false);
    }
  });

  it('parseToolInput rejects unknown tools and prototype keys', () => {
    for (const badName of ['does_not_exist', 'toString', 'constructor', '__proto__']) {
      expect(isMcpToolName(badName)).toBe(false);
      const res = parseToolInput(badName, {});
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('unknown_tool');
        expect(res.error.tool).toBe(badName);
      }
    }
  });

  it('parseToolOutput rejects invalid output and unknown tools', () => {
    const unknown = parseToolOutput('unknown_tool', {});
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('unknown_tool');

    const bad = parseToolOutput('board_add_frame', { elementId: 'wrong-key' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe('invalid_output');
  });

  it('JSON Schema wraps board unions in top-level type: "object"', () => {
    const schemas = mcpJsonSchemas();
    expect(schemas.board_add_diagram.inputSchema.type).toBe('object');
    expect(schemas.board_add_answer_frame.inputSchema.type).toBe('object');
    expect(schemas.board_annotate.inputSchema.type).toBe('object');
  });
});
