// The only place that touches the network. URLs are built by the adapters from catalogue data;
// model input only ever ends up inside query parameters.
import { DataSourceError } from './errors.js';

export const USER_AGENT = 'TutorAI/0.1';

export const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'api.worldbank.org',
  'api.stlouisfed.org',
  'bank.gov.ua',
  'commons.wikimedia.org',
  'upload.wikimedia.org',
  'thumb.wikimedia.org',
]);

const MAX_REDIRECTS = 3;
const MAX_RETRY_AFTER_MS = 10_000;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface HttpDeps {
  fetch: FetchLike;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface HttpRequest {
  url: URL;
  maxBytes: number;
  timeoutMs?: number;
  signal?: AbortSignal | undefined;
  /** Extra attempts after the first one. */
  retries?: number;
  /** Lets an adapter reject a 200 response that is really "try again later". */
  isBusy?: (body: Uint8Array) => boolean;
}

export interface HttpResponse {
  status: number;
  contentType: string;
  body: Uint8Array;
}

export const defaultDeps: HttpDeps = {
  fetch: (url, init) => fetch(url, init),
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(aborted());
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(aborted());
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
};

function aborted(): DataSourceError {
  return new DataSourceError('aborted', 'The request was cancelled.');
}

export function assertAllowedUrl(url: URL): void {
  const ok =
    url.protocol === 'https:' &&
    ALLOWED_HOSTS.has(url.hostname) &&
    url.port === '' &&
    url.username === '' &&
    url.password === '';
  if (!ok) throw new DataSourceError('blocked_url', 'The address is not on the allowed list.');
}

async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  const tooLarge = (): DataSourceError =>
    new DataSourceError('too_large', 'The response is larger than allowed.');
  if (Number(response.headers.get('content-length') ?? 0) > maxBytes) {
    await response.body?.cancel();
    throw tooLarge();
  }
  if (!response.body) return new Uint8Array();
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

interface Attempt {
  response?: HttpResponse;
  error?: DataSourceError;
  retryAfterMs?: number;
}

function retryAfter(headers: Headers): number | undefined {
  const seconds = Number(headers.get('retry-after') ?? NaN);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

async function attempt(request: HttpRequest, deps: HttpDeps): Promise<Attempt> {
  const timeout = AbortSignal.timeout(request.timeoutMs ?? 20_000);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  try {
    let url = request.url;
    for (let hop = 0; ; hop += 1) {
      assertAllowedUrl(url);
      const response = await deps.fetch(url.href, {
        redirect: 'manual',
        signal,
        headers: { 'user-agent': USER_AGENT },
      });
      const { status, headers } = response;
      if (status >= 300 && status < 400) {
        await response.body?.cancel();
        const location = headers.get('location');
        if (!location || hop >= MAX_REDIRECTS) {
          return { error: new DataSourceError('upstream_error', 'Bad redirect from the server.') };
        }
        const next = new URL(location, url);
        assertAllowedUrl(next);
        if (next.hostname !== request.url.hostname) {
          throw new DataSourceError('upstream_error', 'Unexpected cross-host redirect.');
        }
        url = next;
        continue;
      }
      if (status === 429) {
        await response.body?.cancel();
        const retryAfterMs = retryAfter(headers);
        return {
          error: new DataSourceError('rate_limited', 'The server asks to slow down.'),
          ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        };
      }
      if (status >= 500) {
        await response.body?.cancel();
        return { error: new DataSourceError('upstream_error', `The server failed (${status}).`) };
      }
      const body = await readLimited(response, request.maxBytes);
      if (request.isBusy?.(body)) {
        return { error: new DataSourceError('rate_limited', 'The server is too busy.') };
      }
      return {
        response: { status, contentType: headers.get('content-type') ?? '', body },
      };
    }
  } catch (error) {
    if (request.signal?.aborted) throw aborted();
    if (error instanceof DataSourceError) throw error;
    if (timeout.aborted) {
      return { error: new DataSourceError('timeout', 'The server did not answer in time.') };
    }
    return { error: new DataSourceError('offline', 'The server cannot be reached.') };
  }
}

export async function httpGet(request: HttpRequest, deps: HttpDeps): Promise<HttpResponse> {
  const retries = request.retries ?? 2;
  for (let n = 0; ; n += 1) {
    if (request.signal?.aborted) throw aborted();
    const { response, error, retryAfterMs } = await attempt(request, deps);
    if (response) return response;
    const wait = retryAfterMs ?? 500 * 3 ** n;
    if (n >= retries || wait > MAX_RETRY_AFTER_MS) throw error!;
    await deps.sleep(wait, request.signal);
  }
}

export function parseJson(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(body)) as unknown;
  } catch {
    throw new DataSourceError('bad_response', 'The server did not return valid JSON.');
  }
}

/** GET + 2xx check + JSON. */
export async function getJson(request: HttpRequest, deps: HttpDeps): Promise<unknown> {
  const response = await httpGet(request, deps);
  if (response.status === 404)
    throw new DataSourceError('not_found', 'No such data on the server.');
  if (response.status < 200 || response.status >= 300) {
    throw new DataSourceError(
      'upstream_error',
      `The server rejected the request (${response.status}).`,
    );
  }
  return parseJson(response.body);
}
