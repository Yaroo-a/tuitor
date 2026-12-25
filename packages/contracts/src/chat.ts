// Course chat outside a lesson (CONTRACT-12, ADR 0018; QUESTIONS п.27).
//
// Rules enforced here:
// - There is no "start" message: a conversation and its model session exist only after the
//   student's `chat:send`. Nothing here lets the app call the model on its own.
// - Text only in both directions. No board, verdict, lesson or mastery field exists, and the
//   session gets only `COURSE_CHAT_TOOL_NAMES`.
// - References name library files by their course-relative path, never by an absolute one.
import { z } from 'zod';
import { EntityId } from './ids.js';
import { CourseId, SafeMaterialPath, type McpToolName } from './mcp.js';
import { StopReason } from './provider.js';

/** The only MCP tools a course chat session may have: reading and searching materials. */
export const COURSE_CHAT_TOOL_NAMES = [
  'search_materials',
  'read_material',
] as const satisfies readonly McpToolName[];

export const MAX_CHAT_TEXT_CHARS = 32_000;

export const ChatConversationId = EntityId.describe('Id of a course chat conversation.');
export type ChatConversationId = z.infer<typeof ChatConversationId>;

/** Refusals of `chat:*`; the IPC error message starts with `[code]`. */
export const CHAT_ERROR_CODES = [
  'lesson_active',
  'unknown_course',
  'conversation_closed',
  'course_mismatch',
  'turn_in_progress',
  'session_failed',
] as const;
export const ChatErrorCode = z.enum(CHAT_ERROR_CODES);
export type ChatErrorCode = z.infer<typeof ChatErrorCode>;

/** Without `conversationId` this message opens a new conversation about the course. */
export const ChatSendRequest = z.strictObject({
  courseId: CourseId,
  conversationId: ChatConversationId.optional(),
  text: z.string().trim().min(1).max(MAX_CHAT_TEXT_CHARS),
});
export type ChatSendRequest = z.infer<typeof ChatSendRequest>;

/** The message is queued; the answer comes on `chat:event`. */
export const ChatSendResponse = z.strictObject({ conversationId: ChatConversationId });
export type ChatSendResponse = z.infer<typeof ChatSendResponse>;

export const ChatConversationRequest = z.strictObject({ conversationId: ChatConversationId });
export type ChatConversationRequest = z.infer<typeof ChatConversationRequest>;

/** `closed: false` when there was no such open conversation. */
export const ChatResetResponse = z.strictObject({ closed: z.boolean() });
export const ChatCancelResponse = z.strictObject({ cancelled: z.boolean() });

/** A file, and a page of it, that an answer is based on. Built by main from tool results. */
export const ChatReference = z.strictObject({
  path: SafeMaterialPath,
  page: z.int().min(1).optional(),
});
export type ChatReference = z.infer<typeof ChatReference>;

export const CHAT_CLOSE_REASONS = ['new_conversation', 'lesson_started', 'session_ended'] as const;
export const ChatCloseReason = z.enum(CHAT_CLOSE_REASONS);
export type ChatCloseReason = z.infer<typeof ChatCloseReason>;

const base = { conversationId: ChatConversationId, courseId: CourseId };

/** Payload of the `chat:event` push channel. */
export const ChatEventPayload = z.discriminatedUnion('type', [
  z.strictObject({ ...base, type: z.literal('text_delta'), text: z.string() }),
  z.strictObject({
    ...base,
    type: z.literal('finished'),
    stopReason: StopReason,
    references: z.array(ChatReference).max(20),
  }),
  z.strictObject({ ...base, type: z.literal('closed'), reason: ChatCloseReason }),
]);
export type ChatEventPayload = z.infer<typeof ChatEventPayload>;

/**
 * Lesson topic for "Open on the board": the student's question as one line, cut to the length of
 * `lesson:start.title`. No model call; the renderer passes it as `title`.
 */
export function chatLessonTopic(question: string): string {
  return question.replace(/\s+/g, ' ').trim().slice(0, 300).trim();
}
