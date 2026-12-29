// A made-up Moodle on a local port. The client sees `https://moodle.example.test/learn`; the test
// `fetch` carries each request to the local server and records it as the server received it.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { MoodleClient } from './client.js';
import type { FetchLike, MoodleLimits } from './transport.js';

export const ORIGIN = 'https://moodle.example.test';
export const BASE = `${ORIGIN}/learn`;
export const TOKEN = '0123456789abcdef0123456789abcdef';
export const REST = '/learn/webservice/rest/server.php';
export const FILES = '/learn/webservice/pluginfile.php';

export interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingMessage['headers'];
  readonly body: URLSearchParams;
}

export type Handler = (request: Seen, response: ServerResponse, count: number) => void;

export const SITE = {
  sitename: 'Example &amp; Co',
  username: 'student',
  fullname: 'Test Student',
  userid: 42,
  release: '4.5 (Build: 20241007)',
  downloadfiles: 1,
  functions: [{ name: 'core_webservice_get_site_info', version: '2024100700' }],
};

export const failure = (errorcode: string): object => ({
  exception: 'moodle_exception',
  errorcode,
  message: `Server text with ${TOKEN}`,
});

export function json(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

export interface FakeMoodle {
  readonly seen: Seen[];
  /** Addresses the client asked for, before they were carried to the local server. */
  readonly urls: string[];
  readonly fetch: FetchLike;
  readonly client: (limits?: Partial<MoodleLimits>) => MoodleClient;
  readonly close: () => Promise<void>;
}

export async function fakeMoodle(handler: Handler): Promise<FakeMoodle> {
  const seen: Seen[] = [];
  const urls: string[] = [];
  const server = createServer((request, response) => {
    void text(request).then((body) => {
      const entry = {
        method: request.method ?? '',
        path: request.url ?? '',
        headers: request.headers,
        body: new URLSearchParams(body),
      };
      seen.push(entry);
      handler(entry, response, seen.length);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const carry: FetchLike = (address, init) => {
    urls.push(address);
    const { origin, pathname, search } = new URL(address);
    if (origin !== ORIGIN) throw new Error(`the client left the site: ${origin}`);
    return fetch(`${local}${pathname}${search}`, init);
  };
  return {
    seen,
    urls,
    fetch: carry,
    client: (limits = {}) =>
      new MoodleClient({
        baseUrl: BASE,
        token: TOKEN,
        limits: { pauseMs: 0, retryDelayMs: 1, ...limits },
        fetch: carry,
      }),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
