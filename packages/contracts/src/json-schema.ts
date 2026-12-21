// JSON Schema export of the contracts, for MCP tool definitions and non-TS consumers.
// JSON Schema only *describes* the input to the model: refinements (year order, unique ids,
// relative paths) are not representable, so every boundary still parses with the zod schema.
import { z } from 'zod';
import {
  AddElementInput,
  AnnotationPrimitive,
  AnswerFramePrimitive,
  BoardElement,
  BoardElementId,
  BoardPrimitive,
  CurvePrimitive,
  DiagramPrimitive,
  FramePrimitive,
  FrameSnapshot,
  ImagePrimitive,
  SeriesPrimitive,
  SlidePrimitive,
  SnapshotFrameInput,
  TextPrimitive,
  UpdateElementInput,
} from './board.js';

export type JsonSchema = Record<string, unknown>;

/** Converts a contract schema to JSON Schema (draft 2020-12) describing what a caller may send. */
export function toJsonSchema(schema: z.ZodType): JsonSchema {
  return z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input', unrepresentable: 'throw' });
}

/** Board schemas exported as JSON Schema; committed as `schemas/board.schema.json`. */
export const boardSchemas = {
  BoardElementId,
  FramePrimitive,
  TextPrimitive,
  CurvePrimitive,
  SeriesPrimitive,
  SlidePrimitive,
  ImagePrimitive,
  DiagramPrimitive,
  AnnotationPrimitive,
  AnswerFramePrimitive,
  BoardPrimitive,
  BoardElement,
  AddElementInput,
  UpdateElementInput,
  SnapshotFrameInput,
  FrameSnapshot,
} satisfies Record<string, z.ZodType>;

export function boardJsonSchemas(): Record<keyof typeof boardSchemas, JsonSchema> {
  const out = {} as Record<keyof typeof boardSchemas, JsonSchema>;
  for (const name of Object.keys(boardSchemas) as (keyof typeof boardSchemas)[]) {
    out[name] = toJsonSchema(boardSchemas[name]);
  }
  return out;
}
