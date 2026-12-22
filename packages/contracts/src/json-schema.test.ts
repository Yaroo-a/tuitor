import { describe, expect, it } from 'vitest';
import { IPC_CHANNEL_NAMES } from './ipc.js';
import {
  boardJsonSchemas,
  configJsonSchemas,
  eventsJsonSchemas,
  ipcJsonSchemas,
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
    expect(schemas.BoardWarningCode).toMatchObject({
      type: 'string',
      enum: ['latex_invalid'],
    });
    expect(schemas.AddElementResult.type).toBe('object');
    expect(schemas.UpdateElementResult.type).toBe('object');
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

    const microTaskOut = JSON.stringify(schemas.lesson_set_micro_task.outputSchema);
    expect(microTaskOut).toContain('"taskId"');
    expect(microTaskOut).toContain('"check"');
    expect(microTaskOut).not.toContain('"expectedAnswer"');
    expect(microTaskOut).not.toContain('"hints"');
    expect(microTaskOut).not.toContain('"tolerance"');
    expect(microTaskOut).not.toContain('"rubric"');

    expect(JSON.stringify(schemas.board_add_text.outputSchema)).toContain('"warning"');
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

    const publicText = JSON.stringify(schemas.PublicMicroTask);
    expect(publicText).not.toContain('"expectedAnswer"');
    expect(publicText).not.toContain('"tolerance"');
    expect(publicText).not.toContain('"hints"');
    expect(publicText).not.toContain('"rubric"');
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

function findOpenObjectsAllowingStringMaps(root: unknown): string[] {
  const open: string[] = [];
  const walk = (node: unknown, path: string): void => {
    if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${path}[${i}]`));
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const isConstrainedStringMap =
      obj.propertyNames !== undefined &&
      typeof obj.additionalProperties === 'object' &&
      obj.additionalProperties !== null &&
      (obj.additionalProperties as Record<string, unknown>).type === 'string';
    if (obj.type === 'object' && obj.additionalProperties !== false && !isConstrainedStringMap) {
      open.push(path);
    }
    for (const [k, v] of Object.entries(obj)) walk(v, `${path}.${k}`);
  };
  walk(root, '$');
  return open;
}

describe('events JSON Schema', () => {
  const schemas = eventsJsonSchemas();

  // If this fails after a contract change, regenerate with
  // `pnpm --filter @tutor/contracts gen:schemas` and commit.
  it('matches the committed schemas/events.schema.json', async () => {
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot(
      '../schemas/events.schema.json',
    );
  });

  it('every object schema inside events is closed', () => {
    expect(findOpenObjects(schemas)).toEqual([]);
  });

  it('describes all 7 pet events and service events', () => {
    const petText = JSON.stringify(schemas.PetEvent);
    for (const type of [
      'task_correct',
      'task_wrong',
      'stuck',
      'hint_used',
      'concept_mastered',
      'concept_fading',
      'lesson_done',
    ]) {
      expect(petText).toContain(`"${type}"`);
    }
    const serviceText = JSON.stringify(schemas.ServiceEvent);
    for (const type of [
      'sync_done',
      'limit_reached',
      'lesson_stage_changed',
      'plan_updated',
      'moodle_relogin_required',
      'config_load_failed',
    ]) {
      expect(serviceText).toContain(`"${type}"`);
    }
    const cfgFailProps = (schemas.ConfigLoadFailedEvent.properties ?? {}) as Record<
      string,
      unknown
    >;
    expect(Object.keys(cfgFailProps).sort()).toEqual([
      'backupWritten',
      'reason',
      'timestamp',
      'type',
    ]);
  });
});

describe('ipc JSON Schema', () => {
  const schemas = ipcJsonSchemas();

  // If this fails after a contract change, regenerate with
  // `pnpm --filter @tutor/contracts gen:schemas` and commit.
  it('matches the committed schemas/ipc.schema.json', async () => {
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot(
      '../schemas/ipc.schema.json',
    );
  });

  it('every channel has description and valid invoke/push schema shapes', () => {
    for (const name of IPC_CHANNEL_NAMES) {
      const entry = schemas[name];
      expect(entry.description.trim().length, `${name} description`).toBeGreaterThan(0);
      expect(entry.request, `${name}.request`).toBeTruthy();
      if (entry.kind === 'invoke') {
        expect(entry.response, `${name}.response`).toBeTruthy();
      } else {
        expect(entry.response, `${name}.response`).toBeNull();
      }
    }
  });

  it('every object schema inside IPC is closed (except constrained env string maps)', () => {
    expect(findOpenObjectsAllowingStringMaps(schemas)).toEqual([]);
  });

  it('restricts renderer agent:prompt blocks to text only (no image mimeType)', () => {
    const promptText = JSON.stringify(schemas['agent:prompt'].request);
    expect(promptText).toContain('"text"');
    expect(promptText).not.toContain('"image/png"');
    expect(promptText).not.toContain('"mimeType"');
  });

  it('includes agent:turn push schema, board:command expiresAt, and timeout error code', () => {
    expect(schemas['agent:turn'].kind).toBe('push');
    expect(schemas['agent:turn'].response).toBeNull();
    const turnText = JSON.stringify(schemas['agent:turn'].request);
    for (const token of [
      'started',
      'finished',
      'stage',
      'chat',
      'check',
      'stopReason',
      'taskReady',
      'turnId',
    ]) {
      expect(turnText).toContain(`"${token}"`);
    }
    expect(JSON.stringify(schemas['board:command'].request)).toContain('"expiresAt"');
    expect(JSON.stringify(schemas['board:command-result'].request)).toContain('"timeout"');
  });
});

describe('config JSON Schema', () => {
  const schemas = configJsonSchemas();

  // If this fails after a contract change, regenerate with
  // `pnpm --filter @tutor/contracts gen:schemas` and commit.
  it('matches the committed schemas/config.schema.json', async () => {
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot(
      '../schemas/config.schema.json',
    );
  });

  it('every object schema inside config is closed (except constrained env string maps)', () => {
    expect(findOpenObjectsAllowingStringMaps(schemas)).toEqual([]);
  });

  it('marks secret fields and exposes redacted config without raw fredApiKey or provider commands', () => {
    const dataSourcesText = JSON.stringify(schemas.DataSourcesConfig);
    expect(dataSourcesText).toContain('"fredApiKey"');
    expect(dataSourcesText).toContain('SECRET');

    const redactedText = JSON.stringify(schemas.RedactedAppConfig);
    expect(redactedText).toContain('"hasFredApiKey"');
    expect(redactedText).toContain('"loadError"');
    expect(redactedText).not.toContain('"fredApiKey"');
    expect(redactedText).not.toContain('"command"');
    expect(redactedText).not.toContain('"args"');
    expect(redactedText).not.toContain('"env"');

    const loadErrorProps = (schemas.ConfigLoadErrorState.properties ?? {}) as Record<
      string,
      unknown
    >;
    expect(Object.keys(loadErrorProps).sort()).toEqual(['backupWritten', 'reason']);

    const patchText = JSON.stringify(schemas.AppConfigPatch);
    expect(patchText).not.toContain('"command"');
    expect(patchText).not.toContain('"args"');
    expect(patchText).not.toContain('"env"');
  });
});
