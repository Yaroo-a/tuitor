// Ids of a running lesson session, shared by `lesson:start` and `lesson:resume`.
import { z } from 'zod';
import { LessonId, LessonMode, LessonTemplateId, StageId } from './lesson.js';
import { CourseId } from './mcp.js';

/** Opaque correlation id for IPC requests and ACP sessions. */
export const IpcCorrelationId = z
  .string()
  .min(1)
  .max(128)
  .describe('Opaque correlation id (session id or board command request id).');

export const LessonStartResponse = z.strictObject({
  lessonId: LessonId,
  sessionId: IpcCorrelationId,
  courseId: CourseId,
  templateId: LessonTemplateId,
  mode: LessonMode,
  stageId: StageId,
  stageIndex: z.int().min(0),
  stageCount: z.int().min(1),
});
export type LessonStartResponse = z.infer<typeof LessonStartResponse>;
