import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { mcpJsonSchemas } from '@tutor/contracts';

const FORBIDDEN_FIELDS = [
  'x',
  'y',
  'width',
  'height',
  'position',
  'left',
  'top',
  'right',
  'bottom',
];
const FORBIDDEN_PROP_RE = new RegExp(`^\\s*(?:${FORBIDDEN_FIELDS.join('|')})\\s*:`, 'gm');

const mcpPath = fileURLToPath(new URL('../../../contracts/src/mcp.ts', import.meta.url));
const boardPath = fileURLToPath(new URL('../../../contracts/src/board.ts', import.meta.url));

/** Extract `export const <Name> = ...;` declarations from a TypeScript source file. */
function extractExportedConsts(source: string): { name: string; body: string }[] {
  const results: { name: string; body: string }[] = [];
  const headerRe = /^export const (\w+)\s*=/gm;
  const starts: { name: string; index: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = headerRe.exec(source)) !== null) {
    starts.push({ name: match[1]!, index: match.index });
  }
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i]!;
    const end = i + 1 < starts.length ? starts[i + 1]!.index : source.length;
    results.push({ name: start.name, body: source.slice(start.index, end) });
  }
  return results;
}

/** Collect every property key path inside a JSON Schema object. */
function collectPropertyPaths(schema: unknown, prefix = ''): string[] {
  if (typeof schema !== 'object' || schema === null) return [];
  const node = schema as Record<string, unknown>;
  const paths: string[] = [];

  if (typeof node.properties === 'object' && node.properties !== null) {
    for (const [key, value] of Object.entries(node.properties as Record<string, unknown>)) {
      const fullPath = prefix ? `${prefix}.${key}` : key;
      paths.push(fullPath);
      paths.push(...collectPropertyPaths(value, fullPath));
    }
  }
  if (node.items !== undefined) {
    paths.push(...collectPropertyPaths(node.items, `${prefix}[]`));
  }
  for (const branch of ['anyOf', 'oneOf', 'allOf'] as const) {
    const arr: unknown = node[branch];
    if (Array.isArray(arr)) {
      for (const entry of arr as unknown[]) {
        paths.push(...collectPropertyPaths(entry, prefix));
      }
    }
  }
  return paths;
}

describe('no coordinates from the model (contract guard)', () => {
  it('mcp.ts input schemas declare no coordinate or geometry fields', () => {
    const source = readFileSync(mcpPath, 'utf8');
    const inputSchemas = extractExportedConsts(source).filter(
      (decl) => decl.name.endsWith('Input') || decl.name === 'PlanItemProposal',
    );
    expect(inputSchemas.length).toBeGreaterThan(0);

    for (const decl of inputSchemas) {
      const matches = decl.body.match(FORBIDDEN_PROP_RE) ?? [];
      expect(matches, `${decl.name} must not declare coordinate fields`).toEqual([]);
    }
  });

  it('board.ts primitives and BoardApi inputs declare no coordinate or geometry fields', () => {
    const source = readFileSync(boardPath, 'utf8');
    const matches = source.match(FORBIDDEN_PROP_RE) ?? [];
    expect(matches, 'board.ts must not declare coordinate fields').toEqual([]);
  });

  it('exported MCP JSON input schemas contain no geometry keys except verdict snapshot region', () => {
    const schemas = mcpJsonSchemas();
    // Decision 18: submit_verdict.comments[].region is a normalized [0..1] rectangle on the
    // answer-frame snapshot image, never used for board placement.
    const allowedPrefixes = ['comments[].region.'];

    for (const [toolName, tool] of Object.entries(schemas)) {
      const paths = collectPropertyPaths(tool.inputSchema);
      for (const path of paths) {
        const key = path.split('.').pop()?.replace(/\[\]$/, '') ?? '';
        if (!FORBIDDEN_FIELDS.includes(key)) continue;
        const isAllowedVerdictRegion =
          toolName === 'submit_verdict' &&
          allowedPrefixes.some((allowed) => path.startsWith(allowed));
        expect(
          isAllowedVerdictRegion,
          `${toolName} input schema leaks geometry key "${path}"`,
        ).toBe(true);
      }
    }
  });
});
