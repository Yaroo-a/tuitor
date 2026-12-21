// Recognising "subscription / rate limit exhausted" in a failed `session/prompt`.
//
// The real ACP error for an exhausted limit has not been observed yet (ADR 0002, «Usage і
// ліміти»). Until it is, only explicit shapes count; anything else stays a generic `error`
// (the lesson is saved either way):
// - structured: JSON-RPC `data` carrying the gRPC/Google status `RESOURCE_EXHAUSTED`
//   (`data.status`, `data.error.status`) or HTTP status 429 as a number (`data.httpStatus`,
//   `data.statusCode`, `data.error.code`);
// - text: one of the exact phrases below, as whole words. No bare "quota", "429" or
//   "rate limit".
import type { rpcErrorInfo } from './errors.js';

type RpcErrorInfo = NonNullable<ReturnType<typeof rpcErrorInfo>>;

const LIMIT_PHRASES_RE =
  /\b(?:quota (?:exceeded|exhausted)|rate limit (?:exceeded|reached)|usage limit (?:exceeded|reached)|RESOURCE_EXHAUSTED)\b/i;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function structuredLimit(data: unknown): boolean {
  const d = record(data);
  if (!d) return false;
  const error = record(d.error);
  if (d.status === 'RESOURCE_EXHAUSTED' || error?.status === 'RESOURCE_EXHAUSTED') return true;
  return d.httpStatus === 429 || d.statusCode === 429 || error?.code === 429;
}

/** True only for explicit limit-exhaustion shapes (see the module comment). */
export function isLimitError(info: RpcErrorInfo): boolean {
  return structuredLimit(info.data) || LIMIT_PHRASES_RE.test(info.message);
}
