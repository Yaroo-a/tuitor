import { describe, expect, it } from 'vitest';
import {
  boardJsonSchemas,
  learningJsonSchemas,
  lessonJsonSchemas,
  mcpJsonSchemas,
} from './json-schema.js';
import { MCP_TOOL_NAMES } from './mcp.js';

describe('board JSON Schema', () => {
  const schemas = boardJsonSchemas();

  // The committed file is what MCP and other non-TS consumers read. If this fails after a
  // contract change, regenerate with `pnpm --filter @tutor/contracts gen:schemas` and commit.
  it('matches the committed schemas/board.schema.json', async () => {
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot(
      '../schemas/board.schema.json',
    );
  });

  it('every object schema is closed (no coordinates or extra keys can pass)', () => {
    const open: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${path}[${i}]`));
      if (!node || typeof node !== 'object') return;
      const obj = node as Record<string, unknown>;
      if (obj.type === 'object' && obj.additionalProperties !== false) open.push(path);
      for (const [k, v] of Object.entries(obj)) walk(v, `${path}.${k}`);
    };
    walk(schemas, '$');
    expect(open).toEqual([]);
  });

  it('describes the SPEC wire keys', () => {
    const text = JSON.stringify(schemas.BoardPrimitive);
    for (const key of [
      'frame',
      'text',
      'latex',
      'curve',
      'shift',
      'series',
      'country',
      'years',
      'slide',
      'page',
      'image',
      'license',
      'diagram',
      'src',
      'annotate',
      'kind',
      'answer',
      'check',
    ]) {
      expect(text).toContain(`"${key}"`);
    }
    expect(schemas.AnnotationPrimitive).toMatchObject({
      required: ['annotate', 'kind'],
      properties: { kind: { enum: ['arrow', 'highlight'] } },
    });
  });
});

function findOpenObjects(root: unknown): string[] {
  const open: string[] = [];
  const walk = (node: unknown, path: string): void => {
    if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${path}[${i}]`));
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    if (obj.type === 'object' && obj.additionalProperties !== false) open.push(path);
    for (const [k, v] of Object.entries(obj)) walk(v, `${path}.${k}`);
  };
  walk(root, '$');
  return open;
}

describe('mcp JSON Schema', () => {
  const schemas = mcpJsonSchemas();

  // If this fails after a contract change, regenerate with
  // `pnpm --filter @tutor/contracts gen:schemas` and commit.
  it('matches the committed schemas/mcp.schema.json', async () => {
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot(
      '../schemas/mcp.schema.json',
    );
  });

  it('every tool has a description and top-level type: "object" input and output schemas', () => {
    for (const name of MCP_TOOL_NAMES) {
      const entry = schemas[name];
      expect(entry.description.trim().length, `${name} description`).toBeGreaterThan(0);
      expect(entry.inputSchema.type, `${name}.inputSchema.type`).toBe('object');
      expect(entry.inputSchema.oneOf, `${name}.inputSchema.oneOf`).toBeUndefined();
      expect(entry.inputSchema.anyOf, `${name}.inputSchema.anyOf`).toBeUndefined();
      expect(entry.outputSchema.type, `${name}.outputSchema.type`).toBe('object');
      expect(entry.outputSchema.oneOf, `${name}.outputSchema.oneOf`).toBeUndefined();
      expect(entry.outputSchema.anyOf, `${name}.outputSchema.anyOf`).toBeUndefined();
    }
  });

  it('every object schema inside MCP tools is closed', () => {
    expect(findOpenObjects(schemas)).toEqual([]);
  });

  it('includes JSON Schemas for freehand verdict fields and review AnswerValue shapes', () => {
    const submitText = JSON.stringify(schemas.submit_verdict);
    expect(submitText).toContain('"status"');
    expect(submitText).toContain('"correct"');
    expect(submitText).toContain('"partial"');
    expect(submitText).toContain('"wrong"');
    expect(submitText).toContain('"summary"');
    expect(submitText).toContain('"comments"');
    expect(submitText).toContain('"region"');
    expect(submitText).not.toContain('"checkType"');
    expect(submitText).not.toContain('"nextHintAvailable"');
    expect(submitText).not.toContain('"answer"');

    const reviewText = JSON.stringify(schemas.review_items_save);
    expect(reviewText).toContain('"expectedAnswer"');
    expect(reviewText).toContain('"optionId"');
    expect(reviewText).toContain('"direction"');
    expect(reviewText).toContain('"number"');

    const slideImgOut = JSON.stringify(schemas.get_slide_image.outputSchema);
    expect(slideImgOut).toContain('"material"');
    expect(slideImgOut).toContain('"width"');
    expect(slideImgOut).toContain('"height"');
    expect(slideImgOut).not.toContain('"base64"');
  });
});

describe('lesson JSON Schema', () => {
  const schemas = lessonJsonSchemas();

  // If this fails after a contract change, regenerate with
  // `pnpm --filter @tutor/contracts gen:schemas` and commit.
  it('matches the committed schemas/lesson.schema.json', async () => {
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot(
      '../schemas/lesson.schema.json',
    );
  });

  it('every object schema inside lesson schemas is closed', () => {
    expect(findOpenObjects(schemas)).toEqual([]);
  });

  it('describes LessonTemplate, MicroTask, Verdict, and HintLevel', () => {
    expect(schemas.LessonTemplate.type).toBe('object');
    expect(schemas.HintLevel).toMatchObject({
      type: 'string',
      enum: ['none', 'hint', 'direction', 'solved_step'],
    });
    const microTaskText = JSON.stringify(schemas.MicroTask);
    for (const check of ['number', 'direction', 'choice', 'freehand']) {
      expect(microTaskText).toContain(`"${check}"`);
    }
    expect(JSON.stringify(schemas.Verdict)).toContain('"region"');
  });
});

describe('learning JSON Schema', () => {
  const schemas = learningJsonSchemas();

  // If this fails after a contract change, regenerate with
  // `pnpm --filter @tutor/contracts gen:schemas` and commit.
  it('matches the committed schemas/learning.schema.json', async () => {
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot(
      '../schemas/learning.schema.json',
    );
  });

  it('every object schema inside learning schemas is closed', () => {
    expect(findOpenObjects(schemas)).toEqual([]);
  });

  it('describes concepts.json, plan.json, and learning enums', () => {
    expect(schemas.ConceptsFile.type).toBe('object');
    expect(schemas.CoursePlanFile.type).toBe('object');
    expect(schemas.ConceptState).toMatchObject({
      type: 'string',
      enum: ['new', 'learning', 'mastered', 'fading'],
    });
    expect(schemas.Confidence).toMatchObject({
      type: 'string',
      enum: ['confident', 'unsure', 'guessing'],
    });
    expect(schemas.PlanItemStatus).toMatchObject({
      type: 'string',
      enum: ['pending', 'done', 'skipped'],
    });
    const planText = JSON.stringify(schemas.CoursePlanFile);
    expect(planText).toContain('"locked"');
    expect(planText).toContain('"deadlines"');
    expect(planText).toContain('"topics"');
    expect(planText).toContain('"lessons"');
  });
});
