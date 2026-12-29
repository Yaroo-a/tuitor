import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MoodleClient } from './client.js';
import { MoodleError } from './errors.js';
import { READ_FUNCTIONS, type ReadFunction } from './functions.js';
import {
  BASE,
  failure,
  fakeMoodle,
  json,
  ORIGIN,
  REST,
  SITE,
  TOKEN,
  type FakeMoodle,
  type Handler,
} from './test-server.js';
import { DEFAULT_MOODLE_LIMITS, MoodleTransport } from './transport.js';

let moodle: FakeMoodle | undefined;
const start = async (handler: Handler): Promise<FakeMoodle> => (moodle = await fakeMoodle(handler));

afterEach(async () => {
  await moodle?.close();
  moodle = undefined;
});

async function failureOf(promise: Promise<unknown>): Promise<MoodleError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(MoodleError);
  return error as MoodleError;
}

const CONTENTS = [
  {
    id: 1,
    name: 'Week 1 &amp; 2',
    summary: '<p>Intro</p>',
    summaryformat: 1,
    aFieldFromTheFuture: { nested: true },
    modules: [
      {
        id: 11,
        name: 'Slides',
        modname: 'folder',
        uservisible: true,
        contents: [
          {
            type: 'file',
            filename: 'Лекція 1.pdf',
            filepath: '/unit/../part: a/',
            filesize: 2048,
            fileurl: `${BASE}/webservice/pluginfile.php/5/mod_folder/content/1/a.pdf?forcedownload=1&token=${TOKEN}`,
            timecreated: null,
            timemodified: 1790000000,
            mimetype: 'application/pdf',
            author: null,
          },
          { type: 'content', filename: 'structure', content: '[]', filesize: 0 },
        ],
      },
      {
        id: 12,
        name: 'Video',
        modname: 'url',
        uservisible: false,
        contents: [
          { type: 'url', filename: 'Video', fileurl: 'https://video.example.test/w?v=1' },
          { type: 'url', filename: 'Bad', fileurl: 'javascript:alert(1)' },
          { type: 'url', filename: 'Login', fileurl: 'https://a:b@video.example.test/' },
        ],
      },
      { id: 13, name: 'Forum', modname: 'forum' },
    ],
  },
];

describe('reading', () => {
  it('checks the token and lists the courses of its owner', async () => {
    const { client, seen } = await start((request, response) => {
      if (request.body.get('wsfunction') === 'core_webservice_get_site_info') {
        return json(response, SITE);
      }
      json(response, [
        {
          id: 7,
          shortname: 'X1',
          fullname: 'Trade &amp; growth',
          startdate: 1790000000,
          enddate: 0,
        },
      ]);
    });
    const c = client();
    expect(await c.getSite()).toEqual({
      name: 'Example & Co',
      release: '4.5 (Build: 20241007)',
      userId: 42,
      canDownloadFiles: true,
    });
    expect(await c.listCourses()).toEqual([
      { id: '7', shortName: 'X1', fullName: 'Trade & growth', startsAt: 1790000000, endsAt: null },
    ]);
    expect(seen).toHaveLength(2);
    expect(seen[1]!.body.get('userid')).toBe('42');
  });

  it('reads sections, modules, files and links, and ignores unknown fields', async () => {
    const { client, seen } = await start((_, response) => json(response, CONTENTS));
    const [section] = await client().getCourseContents('7');
    expect(seen[0]!.body.get('courseid')).toBe('7');
    expect(section).toMatchObject({ id: 1, name: 'Week 1 & 2', summaryHtml: '<p>Intro</p>' });
    const [folder, link, forum] = section!.modules;
    expect(folder!.files).toEqual([
      {
        key: '/unit/../part: a/Лекція 1.pdf',
        url: `${BASE}/webservice/pluginfile.php/5/mod_folder/content/1/a.pdf?forcedownload=1`,
        name: 'Лекція 1.pdf',
        folders: ['unit', '_', 'part_ a'],
        size: 2048,
        timeModified: 1790000000,
        mimeType: 'application/pdf',
      },
    ]);
    expect(link).toMatchObject({
      available: false,
      files: [],
      links: [{ url: 'https://video.example.test/w?v=1', name: 'Video', timeModified: null }],
    });
    expect(forum).toMatchObject({ type: 'forum', available: true, files: [], links: [] });
  });

  it('refuses a course id that is not a number before any request', async () => {
    const { client, seen } = await start((_, response) => json(response, []));
    const error = await failureOf(client().getCourseContents('7&wsfunction=x'));
    expect(error.code).toBe('invalid_options');
    expect(seen).toHaveLength(0);
  });

  it('runs requests one at a time with a pause', async () => {
    let active = 0;
    let most = 0;
    const times: number[] = [];
    const { client } = await start((_, response) => {
      times.push(performance.now());
      most = Math.max(most, ++active);
      setTimeout(() => {
        active -= 1;
        json(response, []);
      }, 20);
    });
    const c = client({ pauseMs: 40 });
    await Promise.all(['1', '2', '3'].map((id) => c.getCourseContents(id)));
    expect(most).toBe(1);
    // 20 ms of work and 40 ms of pause, less timer rounding.
    expect(times[1]! - times[0]!).toBeGreaterThan(50);
  });
});

describe('read-only', () => {
  it('has a closed list of functions, all of them getters', () => {
    expect(Object.keys(READ_FUNCTIONS)).toEqual([
      'core_webservice_get_site_info',
      'core_enrol_get_users_courses',
      'core_course_get_contents',
      'mod_assign_get_assignments',
      'mod_quiz_get_quizzes_by_courses',
    ]);
  });

  it.each(['mod_assign_save_submission', 'core_message_send_instant_messages', 'constructor'])(
    'never sends %s',
    async (name) => {
      const send = vi.fn(() => Promise.resolve(new Response('null')));
      const transport = new MoodleTransport(BASE, TOKEN, DEFAULT_MOODLE_LIMITS, send);
      const error = await failureOf(transport.call(name as ReadFunction, {}, undefined));
      expect(error.code).toBe('forbidden_function');
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('does not let parameters replace the function or the token', async () => {
    const send = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(Response.json(SITE)));
    const transport = new MoodleTransport(BASE, TOKEN, DEFAULT_MOODLE_LIMITS, send);
    const params = { wsfunction: 'mod_assign_save_submission', wstoken: 'x' };
    await transport.call('core_webservice_get_site_info', params, undefined);
    const body = new URLSearchParams(send.mock.calls[0]![1].body as string);
    expect(body.getAll('wsfunction')).toEqual(['core_webservice_get_site_info']);
    expect(body.getAll('wstoken')).toEqual([TOKEN]);
  });
});

describe('token', () => {
  it('travels only in the POST body', async () => {
    const { client, seen, urls } = await start((_, response) => json(response, SITE));
    await client().getSite();
    expect(urls).toEqual([`${ORIGIN}${REST}`]);
    expect(seen[0]).toMatchObject({ method: 'POST', path: REST });
    expect(JSON.stringify(seen[0]!.headers)).not.toContain(TOKEN);
    expect(seen[0]!.body.get('wstoken')).toBe(TOKEN);
  });

  it('is not visible in the client, in errors or in echoed data', async () => {
    const { client } = await start((_, response, count) =>
      count === 1
        ? json(response, { ...SITE, sitename: `x ${TOKEN}` })
        : json(response, failure(TOKEN)),
    );
    const c = client();
    const site = await c.getSite();
    const error = await failureOf(c.getSite());
    for (const value of [c, site, error]) {
      const shown = `${inspect(value, { depth: 9, showHidden: true })} ${JSON.stringify(value)}`;
      expect(shown).not.toContain(TOKEN);
    }
    expect(error.stack).not.toContain(TOKEN);
    expect(error.cause).toBeUndefined();
  });

  it('does not leak through a network error', async () => {
    const c = new MoodleClient({
      baseUrl: BASE,
      token: TOKEN,
      limits: { retries: 0 },
      fetch: (url, init) => Promise.reject(new Error(`${url} ${init.body as string}`)),
    });
    const error = await failureOf(c.getSite());
    expect(error.code).toBe('offline');
    expect(inspect(error, { depth: 9, showHidden: true })).not.toContain(TOKEN);
  });

  it.each([
    ['another host', `https://evil.example.test${REST}`],
    ['another port', `https://moodle.example.test:8443${REST}`],
    ['plain http', `http://moodle.example.test${REST}`],
    ['a protocol-relative host', `//evil.example.test${REST}`],
    ['another page of the site', '/learn/login/index.php'],
  ])('is not sent after a redirect to %s', async (_, location) => {
    const { client, seen, urls } = await start((_request, response) => {
      response.writeHead(307, { location }).end();
    });
    expect((await failureOf(client().getSite())).code).toBe('blocked_redirect');
    expect(seen).toHaveLength(1);
    expect(urls).toHaveLength(1);
  });

  it('gives up on a redirect loop', async () => {
    const { client, seen } = await start((_, response) => {
      response.writeHead(302, { location: REST }).end();
    });
    expect((await failureOf(client().getSite())).code).toBe('blocked_redirect');
    expect(seen).toHaveLength(4);
  });

  it.each([
    'http://moodle.example.test',
    'https://user:pass@moodle.example.test',
    'https:///user:pass@moodle.example.test',
    'https://moodle.example.test/?a=1',
    'moodle.example.test',
  ])('is not accepted together with the address %s', (baseUrl) => {
    expect(() => new MoodleClient({ baseUrl, token: TOKEN })).toThrow(
      new MoodleError('invalid_options'),
    );
  });

  it('of a wrong shape counts as a dead one', () => {
    expect(() => new MoodleClient({ baseUrl: BASE, token: 'a b' })).toThrow(
      new MoodleError('invalid_token'),
    );
  });
});

describe('failures', () => {
  it('reports a dead token on its own, without retries, and stays usable', async () => {
    const { client, seen } = await start((_, response, count) =>
      json(response, count === 1 ? failure('invalidtoken') : []),
    );
    const c = client();
    expect((await failureOf(c.getCourseContents('7'))).code).toBe('invalid_token');
    expect(seen).toHaveLength(1);
    expect(await c.getCourseContents('7')).toEqual([]);
  });

  it('tells an expired token from missing rights', async () => {
    const expired = await start((_, response, count) =>
      json(response, failure(count === 1 ? 'accessexception' : 'invalidtoken')),
    );
    expect((await failureOf(expired.client().getCourseContents('7'))).code).toBe('invalid_token');
    await expired.close();

    const denied = await start((request, response) =>
      json(
        response,
        request.body.get('wsfunction') === 'core_webservice_get_site_info'
          ? SITE
          : failure('accessexception'),
      ),
    );
    expect((await failureOf(denied.client().getCourseContents('7'))).code).toBe('access_denied');
    expect(denied.seen).toHaveLength(2);
    await denied.close();

    const off = await start((_, response) => json(response, failure('accessexception')));
    expect((await failureOf(off.client().getCourseContents('7'))).code).toBe('services_disabled');
  });

  it.each([
    ['services_disabled', 403, ''],
    ['services_disabled', 404, '<html>Not found</html>'],
    ['access_denied', 403, '<html>Firewall</html>'],
    ['bad_response', 200, '<html>Just a site</html>'],
    ['bad_response', 200, '{"sitename":'],
    ['bad_response', 200, 'null'],
    ['bad_response', 200, '{"userid":"42"}'],
    ['maintenance', 503, '<html>Upgrade</html>'],
    ['server_error', 500, ''],
    ['rejected', 400, ''],
    ['maintenance', 200, JSON.stringify(failure('sitemaintenance'))],
    ['not_found', 200, JSON.stringify(failure('invalidrecord'))],
    ['access_denied', 200, JSON.stringify(failure('requireloginerror'))],
    ['rejected', 200, JSON.stringify(failure('somethingnew'))],
  ])('gives %s for status %i and body %j', async (code, status, body) => {
    const { client } = await start((_, response) => response.writeHead(status).end(body));
    expect((await failureOf(client().getSite())).code).toBe(code);
  });

  it('has a different message for every kind of failure', () => {
    const codes = ['services_disabled', 'maintenance', 'offline', 'rate_limited', 'invalid_token'];
    const messages = codes.map((code) => new MoodleError(code as MoodleError['code']).message);
    expect(new Set(messages).size).toBe(codes.length);
    expect(messages[0]).toContain('no Moodle mobile web services');
  });

  it('retries a failing server a limited number of times', async () => {
    const { client, seen } = await start((_, response, count) =>
      count < 3 ? response.writeHead(502).end() : json(response, SITE),
    );
    await client().getSite();
    expect(seen).toHaveLength(3);
    await moodle!.close();

    const dead = await start((_, response) => response.writeHead(502).end());
    expect((await failureOf(dead.client().getSite())).code).toBe('server_error');
    expect(dead.seen).toHaveLength(3);
  });

  it('waits as long as the server asks, but not longer than allowed', async () => {
    const { client, seen } = await start((_, response, count) =>
      count === 1 ? response.writeHead(429, { 'retry-after': '1' }).end() : json(response, SITE),
    );
    const began = performance.now();
    await client().getSite();
    expect(performance.now() - began).toBeGreaterThan(950);
    expect(seen).toHaveLength(2);
    await moodle!.close();

    const busy = await start((_, response) =>
      response.writeHead(429, { 'retry-after': '3600' }).end(),
    );
    const c = busy.client();
    const error = await failureOf(c.getSite());
    expect(error).toMatchObject({ code: 'rate_limited', retryAfterMs: 3_600_000 });
    expect(busy.seen).toHaveLength(1);
    // The next call does not knock on the closed door either.
    expect((await failureOf(c.getCourseContents('7'))).code).toBe('rate_limited');
    expect(busy.seen).toHaveLength(1);
  });

  it('believes a Retry-After for an hour at most', async () => {
    const { client, seen } = await start((_, response, count) =>
      count === 1
        ? response.writeHead(429, { 'retry-after': '31536000' }).end()
        : json(response, SITE),
    );
    const c = client();
    await failureOf(c.getSite());
    const now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now + 59 * 60_000);
    expect((await failureOf(c.getSite())).code).toBe('rate_limited');
    clock.mockReturnValue(now + 61 * 60_000);
    expect((await c.getSite()).userId).toBe(42);
    clock.mockRestore();
    expect(seen).toHaveLength(2);
  });

  it('limits the reply size, announced or not', async () => {
    const { client } = await start((_, response, count) => {
      if (count === 1) response.writeHead(200, { 'content-length': '5000' });
      else response.writeHead(200);
      response.write('x'.repeat(2500));
      response.end('x'.repeat(2500));
    });
    const c = client({ maxResponseBytes: 3000 });
    expect((await failureOf(c.getSite())).code).toBe('too_large');
    expect((await failureOf(c.getSite())).code).toBe('too_large');
  });

  it('times out on silence and on a reply that never ends', async () => {
    const silent = await start(() => {});
    const quick = { retries: 0, idleTimeoutMs: 50 };
    expect((await failureOf(silent.client(quick).getSite())).code).toBe('timeout');
    await silent.close();

    const endless = await start((_, response) => {
      const drip = setInterval(() => response.write(' '), 10);
      response.on('close', () => clearInterval(drip));
    });
    const limits = { retries: 0, idleTimeoutMs: 5000, requestTimeoutMs: 100 };
    expect((await failureOf(endless.client(limits).getSite())).code).toBe('timeout');
  });
});

describe('cancelling', () => {
  it('sends nothing when the signal is already aborted', async () => {
    const { client, seen } = await start((_, response) => json(response, SITE));
    const signal = AbortSignal.abort(new Error(TOKEN));
    expect((await failureOf(client().getSite({ signal }))).code).toBe('cancelled');
    expect(seen).toHaveLength(0);
  });

  it('stops a running request and frees the queue; a waiting one is dropped at once', async () => {
    const running = new AbortController();
    const waiting = new AbortController();
    const { client, seen } = await start((_, response, count) => {
      if (count > 1) json(response, SITE);
      else waiting.abort();
    });
    const c = client();
    const first = failureOf(c.getSite({ signal: running.signal }));
    const second = failureOf(c.getSite({ signal: waiting.signal }));
    const third = c.getSite();
    expect((await second).code).toBe('cancelled');
    running.abort();
    expect((await first).code).toBe('cancelled');
    expect((await third).userId).toBe(42);
    expect(seen).toHaveLength(2);
  });

  it('stops while waiting for a retry', async () => {
    const controller = new AbortController();
    const { client, seen } = await start((_, response) => {
      response.writeHead(500).end();
      setTimeout(() => controller.abort(), 30);
    });
    const began = performance.now();
    const error = await failureOf(
      client({ retryDelayMs: 20_000 }).getSite({ signal: controller.signal }),
    );
    expect(error.code).toBe('cancelled');
    expect(performance.now() - began).toBeLessThan(5000);
    expect(seen).toHaveLength(1);
  });

  it('does not go on to the courses when cancelled after the site info', async () => {
    const controller = new AbortController();
    const { client, seen } = await start((_, response) => {
      json(response, SITE);
      controller.abort();
    });
    const error = await failureOf(client().listCourses({ signal: controller.signal }));
    expect(error.code).toBe('cancelled');
    expect(seen).toHaveLength(1);
  });
});
