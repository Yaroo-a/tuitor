// Offline HTTP for tests: recorded responses only.
import { readFileSync } from 'node:fs';
import type { HttpDeps } from './http.js';

export const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

export const json = (
  body: string | object,
  status = 200,
  headers: Record<string, string> = {},
): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

export function fakeHttp(
  handler: (url: URL, init: RequestInit) => Response | Promise<Response>,
): HttpDeps & { calls: URL[]; inits: RequestInit[]; waits: number[] } {
  const calls: URL[] = [];
  const inits: RequestInit[] = [];
  const waits: number[] = [];
  return {
    calls,
    inits,
    waits,
    fetch: async (address, init) => {
      const url = new URL(address);
      calls.push(url);
      inits.push(init);
      return handler(url, init);
    },
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  };
}
