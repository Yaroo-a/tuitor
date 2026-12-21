import { describe, expect, it } from 'vitest';
import { invalidToolInputs, validToolInputs, validToolOutputs } from './fixtures/mcp.js';
import * as publicContracts from './index.js';
import { mcpJsonSchemas } from './json-schema.js';
import {
  MAX_MATERIAL_CONTENT_CHARS,
  MCP_TOOL_NAMES,
  PngImage,
  SafeMaterialPath,
  isMcpToolName,
  mcpTools,
  parseToolInput,
  parseToolOutput,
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
