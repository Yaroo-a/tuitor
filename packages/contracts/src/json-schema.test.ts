import { describe, expect, it } from 'vitest';
import { boardJsonSchemas } from './json-schema.js';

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
