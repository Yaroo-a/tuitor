// The only place that talks to Moodle. The token goes into POST bodies and nowhere else.
import { createHash, randomUUID } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MoodleError, throwIfAborted, type MoodleErrorCode } from './errors.js';
import { Failure, READ_FUNCTIONS, type ReadFunction, type Reply } from './functions.js';

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface MoodleLimits {
  /** One API reply, after decompression. */
  readonly maxResponseBytes: number;
  readonly maxFileBytes: number;
  /** Longest silence: until the reply starts, and between two pieces of it. */
  readonly idleTimeoutMs: number;
  readonly requestTimeoutMs: number;
  readonly downloadTimeoutMs: number;
  /** Extra attempts after the first one. */
  readonly retries: number;
  /** Before the first retry; three times longer before each next one. */
  readonly retryDelayMs: number;
  /**
   * A longer `Retry-After` is not waited for: the call fails, and so does every other call of this
   * client, without a request, until that time (at most an hour) has passed.
   */
  readonly maxRetryAfterMs: number;
  /** Between the end of one request and the start of the next. */
  readonly pauseMs: number;
}

export const DEFAULT_MOODLE_LIMITS: MoodleLimits = {
  maxResponseBytes: 20 * 1024 * 1024,
  maxFileBytes: 500 * 1024 * 1024,
  idleTimeoutMs: 30_000,
  requestTimeoutMs: 60_000,
  downloadTimeoutMs: 30 * 60_000,
  retries: 2,
  retryDelayMs: 1000,
  maxRetryAfterMs: 30_000,
  pauseMs: 200,
};

export interface DownloadedFile {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

const REST_PATH = 'webservice/rest/server.php';
const FILE_PATH = 'webservice/pluginfile.php';
const MAX_REDIRECTS = 3;
const MAX_FAILURE_BYTES = 64 * 1024;
/** A mistaken `Retry-After` of a year must not switch the client off for good. */
const MAX_CLOSED_MS = 60 * 60_000;
const TOKEN_RE = /^[A-Za-z0-9]{16,128}$/;
const RETRYABLE: ReadonlySet<MoodleErrorCode> = new Set([
  'offline',
  'timeout',
  'server_error',
  'rate_limited',
  'maintenance',
]);

const SERVER_CODES: Record<string, MoodleErrorCode> = {
  invalidtoken: 'invalid_token',
  enablewsdescription: 'services_disabled',
  servicenotavailable: 'services_disabled',
  sitemaintenance: 'maintenance',
  upgraderunning: 'maintenance',
  invalidrecord: 'not_found',
  invalidrecordunknown: 'not_found',
  filenotfound: 'not_found',
  accessexception: 'access_denied',
  errorcoursecontextnotvalid: 'access_denied',
  requireloginerror: 'access_denied',
  nopermissions: 'access_denied',
  usernotconfirmed: 'access_denied',
  passwordisexpired: 'access_denied',
  wsaccessuserdeleted: 'access_denied',
  wsaccessuserexpired: 'access_denied',
  wsaccessusernologin: 'access_denied',
  wsaccessusersuspended: 'access_denied',
  wsaccessuserunconfirmed: 'access_denied',
};

interface Exchange<T> {
  readonly url: URL;
  readonly fields: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly signal: AbortSignal | undefined;
  /** Where the token may go, checked for the first address and for every redirect. */
  readonly allows: (url: URL) => boolean;
  /** `touch` restarts the idle timer. */
  readonly read: (response: Response, touch: () => void) => Promise<T>;
}

function parseBaseUrl(raw: string): URL {
  const url = URL.parse(raw);
  if (
    url?.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new MoodleError('invalid_options');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function retryAfterMs(headers: Headers): number | undefined {
  const value = headers.get('retry-after')?.trim();
  if (!value) return undefined;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

async function* chunks(
  response: Response,
  maxBytes: number,
  touch: () => void,
): AsyncGenerator<Uint8Array> {
  if (Number(response.headers.get('content-length') ?? 0) > maxBytes) {
    await response.body?.cancel();
    throw new MoodleError('too_large');
  }
  if (!response.body) return;
  let size = 0;
  // Leaving the loop early (an error below or in the consumer) cancels the body.
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    touch();
    size += chunk.byteLength;
    if (size > maxBytes) throw new MoodleError('too_large');
    yield chunk;
  }
}

/** Runs a file system step; its error (which quotes the path) is replaced. */
async function onDisk<T>(step: Promise<T>): Promise<T> {
  try {
    return await step;
  } catch {
    throw new MoodleError('output_failed');
  }
}

export class MoodleTransport {
  // Private fields: not in `JSON.stringify`, `Object.keys`, spreads or `util.inspect`.
  readonly #token: string;
  readonly #base: URL;
  readonly #limits: MoodleLimits;
  readonly #fetch: FetchLike;
  #tail: Promise<unknown> = Promise.resolve();
  #lastFinished = -Infinity;
  #closedUntil = -Infinity;

  constructor(baseUrl: string, token: string, limits: MoodleLimits, fetchLike: FetchLike) {
    this.#base = parseBaseUrl(baseUrl);
    if (!TOKEN_RE.test(token)) throw new MoodleError('invalid_token');
    this.#token = token;
    this.#limits = limits;
    this.#fetch = fetchLike;
  }

  async call<F extends ReadFunction>(
    name: F,
    params: Readonly<Record<string, string>>,
    signal: AbortSignal | undefined,
  ): Promise<Reply<F>> {
    // Types do not exist at run time, so the list is checked here too.
    if (!Object.hasOwn(READ_FUNCTIONS, name)) throw new MoodleError('forbidden_function');
    const endpoint = new URL(REST_PATH, this.#base);
    const { maxResponseBytes, requestTimeoutMs } = this.#limits;
    const data = await this.#send({
      url: endpoint,
      // The fixed fields come last: `params` cannot replace the function or the token.
      fields: {
        ...params,
        moodlewsrestformat: 'json',
        wsfunction: name,
        wstoken: this.#token,
      },
      timeoutMs: requestTimeoutMs,
      signal,
      allows: (url) => url.origin === endpoint.origin && url.pathname === endpoint.pathname,
      read: async (response, touch) => {
        const parts: Uint8Array[] = [];
        for await (const chunk of chunks(response, maxResponseBytes, touch)) parts.push(chunk);
        // A server that echoes the token must not get it into our data.
        const body = Buffer.concat(parts).toString('utf8').replaceAll(this.#token, '***');
        const json = parseJson(body);
        const failure = this.#failure(json);
        if (failure) throw failure;
        if (response.status === 404 || (response.status === 403 && body.trim() === '')) {
          throw new MoodleError('services_disabled');
        }
        this.#checkStatus(response);
        return json;
      },
    });
    const reply = READ_FUNCTIONS[name].safeParse(data);
    // zod errors may quote the data, so they are not attached.
    if (!reply.success) throw new MoodleError('bad_response');
    return reply.data as Reply<F>;
  }

  /**
   * Streams a file into `directory` under `name`, replacing an old one only when the new one is
   * complete. `name` must already be a safe path segment.
   */
  async download(
    fileUrl: string,
    directory: string,
    name: string,
    options: { acceptHtml: boolean; signal: AbortSignal | undefined },
  ): Promise<DownloadedFile> {
    if (!isAbsolute(directory)) throw new MoodleError('invalid_options');
    const { signal, acceptHtml } = options;
    const { downloadTimeoutMs } = this.#limits;
    return this.#send({
      url: this.#fileUrl(fileUrl),
      fields: { token: this.#token },
      timeoutMs: downloadTimeoutMs,
      signal,
      allows: (url) => this.#isFileUrl(url),
      read: async (response, touch) => {
        const type = response.headers.get('content-type') ?? '';
        if (response.status !== 200 && /^application\/json\b/i.test(type)) {
          const failure = await this.#failureBody(response, touch);
          if (failure) throw failure;
        }
        this.#checkStatus(response);
        if (!acceptHtml && /^text\/html\b/i.test(type)) {
          // A sign-in or error page, not the file.
          throw new MoodleError('bad_response');
        }
        const mayBeFailure = /^application\/json\b/i.test(type);
        return this.#save(response, touch, join(directory, name), directory, mayBeFailure, signal);
      },
    });
  }

  async #save(
    response: Response,
    touch: () => void,
    path: string,
    directory: string,
    mayBeFailure: boolean,
    signal: AbortSignal | undefined,
  ): Promise<DownloadedFile> {
    const partial = join(directory, `.${randomUUID()}.part`);
    const hash = createHash('sha256');
    let size = 0;
    const handle = await onDisk(open(partial, 'wx'));
    try {
      try {
        for await (const chunk of chunks(response, this.#limits.maxFileBytes, touch)) {
          throwIfAborted(signal);
          await onDisk(handle.writeFile(chunk));
          hash.update(chunk);
          size += chunk.byteLength;
        }
        await onDisk(handle.sync());
      } finally {
        await onDisk(handle.close());
      }
      if (mayBeFailure && size <= MAX_FAILURE_BYTES) {
        // `pluginfile.php` reports errors as JSON with status 200.
        const failure = this.#failure(parseJson(await onDisk(readFile(partial, 'utf8'))));
        if (failure) throw failure;
      }
      throwIfAborted(signal);
      // The point of no return: from here on the file is there and the call succeeds.
      await onDisk(rename(partial, path));
      return { path, size, sha256: hash.digest('hex') };
    } catch (error) {
      await rm(partial, { force: true }).catch(() => {});
      throw error;
    }
  }

  /** The address to download from: `webservice/pluginfile.php` of this site, without a token. */
  #fileUrl(raw: string): URL {
    const url = URL.parse(raw);
    if (!url) throw new MoodleError('blocked_url');
    // `pluginfile.php` wants a browser session; its web service twin takes the same path.
    const plain = `${this.#base.pathname}pluginfile.php`;
    if (url.pathname === plain || url.pathname.startsWith(`${plain}/`)) {
      url.pathname = `${this.#base.pathname}${FILE_PATH}${url.pathname.slice(plain.length)}`;
    }
    url.searchParams.delete('token');
    url.hash = '';
    if (!this.#isFileUrl(url)) throw new MoodleError('blocked_url');
    return url;
  }

  #isFileUrl(url: URL): boolean {
    const script = `${this.#base.pathname}${FILE_PATH}`;
    return (
      url.origin === this.#base.origin &&
      url.username === '' &&
      url.password === '' &&
      (url.pathname === script || url.pathname.startsWith(`${script}/`))
    );
  }

  /** The error of a reply with an error status. An unreadable body leaves the status to speak. */
  async #failureBody(response: Response, touch: () => void): Promise<MoodleError | undefined> {
    // A server that asks to wait says so in the status and headers.
    if (response.status === 429 || response.status >= 500) return undefined;
    const parts: Uint8Array[] = [];
    try {
      for await (const chunk of chunks(response, MAX_FAILURE_BYTES, touch)) parts.push(chunk);
    } catch {
      return undefined;
    }
    return this.#failure(parseJson(Buffer.concat(parts).toString('utf8')));
  }

  #failure(json: unknown): MoodleError | undefined {
    const failure = Failure.safeParse(json);
    if (!failure.success) return undefined;
    const raw = failure.data.errorcode ?? '';
    const known = Object.hasOwn(SERVER_CODES, raw) ? SERVER_CODES[raw] : undefined;
    const printable = /^[a-z_]{1,64}$/i.test(raw) && !raw.includes(this.#token);
    return new MoodleError(known ?? 'rejected', { serverCode: printable ? raw : undefined });
  }

  #checkStatus({ status, headers }: Response): void {
    if (status === 200) return;
    const details = { retryAfterMs: retryAfterMs(headers) };
    if (status === 429) throw new MoodleError('rate_limited', details);
    if (status === 503) throw new MoodleError('maintenance', details);
    if (status >= 500) throw new MoodleError('server_error', details);
    if (status === 401 || status === 403) throw new MoodleError('access_denied');
    if (status === 404) throw new MoodleError('not_found');
    throw new MoodleError('rejected');
  }

  /** One request at a time, with pauses and a few retries. Everything sent here only reads. */
  #send<T>(exchange: Exchange<T>): Promise<T> {
    const { signal } = exchange;
    return new Promise<T>((resolve, reject) => {
      let started = false;
      // Waiting for its turn, a call is cancelled at once; later it stops and cleans up itself.
      const onAbort = (): void => {
        if (!started) reject(new MoodleError('cancelled'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const run = this.#tail.then(() => {
        throwIfAborted(signal);
        started = true;
        return this.#withRetries(exchange);
      });
      this.#tail = run.catch(() => {}).finally(() => signal?.removeEventListener('abort', onAbort));
      run.then(resolve, reject);
    });
  }

  async #withRetries<T>(exchange: Exchange<T>): Promise<T> {
    const { retries, retryDelayMs, maxRetryAfterMs, pauseMs } = this.#limits;
    const closedMs = this.#closedUntil - performance.now();
    if (closedMs > 0) throw new MoodleError('rate_limited', { retryAfterMs: closedMs });
    await this.#wait(this.#lastFinished + pauseMs - performance.now(), exchange.signal);
    for (let n = 0; ; n += 1) {
      try {
        return await this.#attempt(exchange);
      } catch (error) {
        if (!(error instanceof MoodleError) || !RETRYABLE.has(error.code)) throw error;
        const asked = error.retryAfterMs ?? 0;
        if (asked > 0) this.#closedUntil = performance.now() + Math.min(asked, MAX_CLOSED_MS);
        if (asked > maxRetryAfterMs || n >= retries) throw error;
        await this.#wait(Math.max(asked, retryDelayMs * 3 ** n), exchange.signal);
      } finally {
        this.#lastFinished = performance.now();
      }
    }
  }

  async #wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
    if (ms > 0) await delay(ms, undefined, signal ? { signal } : {}).catch(() => {});
    throwIfAborted(signal);
  }

  async #attempt<T>(exchange: Exchange<T>): Promise<T> {
    const { signal, allows } = exchange;
    throwIfAborted(signal);
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    let timedOut = false;
    const expire = (): void => {
      timedOut = true;
      stop();
    };
    const total = setTimeout(expire, exchange.timeoutMs);
    const idle = setTimeout(expire, this.#limits.idleTimeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      let { url } = exchange;
      for (let hop = 0; ; hop += 1) {
        const response = await this.#fetch(url.href, {
          method: 'POST',
          // By default `fetch` would send the body, with the token, wherever a 307 points.
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'user-agent': 'TutorAI/0.1',
          },
          body: new URLSearchParams(exchange.fields).toString(),
        });
        throwIfAborted(signal);
        idle.refresh();
        if (response.status < 300 || response.status >= 400) {
          return await exchange.read(response, () => idle.refresh());
        }
        await response.body?.cancel();
        const next = URL.parse(response.headers.get('location') ?? '', url.href);
        if (!next || hop >= MAX_REDIRECTS || !allows(next)) {
          throw new MoodleError('blocked_redirect');
        }
        url = next;
      }
    } catch (error) {
      if (signal?.aborted) throw new MoodleError('cancelled');
      if (timedOut) throw new MoodleError('timeout');
      if (error instanceof MoodleError) throw error;
      // Network errors carry the address and more in `cause`: replaced, not wrapped.
      throw new MoodleError('offline');
    } finally {
      clearTimeout(total);
      clearTimeout(idle);
      signal?.removeEventListener('abort', stop);
      // Whatever was not read is dropped, so the connection does not hang.
      stop();
    }
  }
}
