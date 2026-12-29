import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MoodleClient } from './client.js';
import { safeFileName } from './file-name.js';
import {
  BASE,
  failure,
  fakeMoodle,
  FILES,
  json,
  ORIGIN,
  TOKEN,
  type FakeMoodle,
  type Handler,
} from './test-server.js';

let moodle: FakeMoodle | undefined;
let dir: string;
const start = async (handler: Handler): Promise<FakeMoodle> => (moodle = await fakeMoodle(handler));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tutor-moodle-'));
});
afterEach(async () => {
  await moodle?.close();
  moodle = undefined;
  await rm(dir, { recursive: true, force: true });
});

const PDF = { name: 'a.pdf', size: null, mimeType: 'application/pdf' };
const at = (path: string, base = BASE) => ({ ...PDF, url: `${base}${path}` });
const FILE = at('/webservice/pluginfile.php/5/mod_resource/content/1/a.pdf');

describe('downloadFile', () => {
  it('streams the file with the token in the POST body and leaves no temporary file', async () => {
    const data = randomBytes(300_000);
    const { client, seen, urls } = await start((_, response) => response.end(data));
    const url = `${FILE.url}?forcedownload=1&token=${TOKEN}`;
    const result = await client().downloadFile({ ...FILE, url }, dir);
    expect(result).toEqual({
      path: join(dir, 'a.pdf'),
      size: data.length,
      sha256: createHash('sha256').update(data).digest('hex'),
    });
    expect((await readFile(result.path)).equals(data)).toBe(true);
    expect(await readdir(dir)).toEqual(['a.pdf']);
    expect(urls).toEqual([`${FILE.url}?forcedownload=1`]);
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.body.get('token')).toBe(TOKEN);
  });

  it('uses the web service twin of a plain pluginfile.php address', async () => {
    const { client, seen } = await start((_, response) => response.end('x'));
    await client().downloadFile(at('/pluginfile.php/5/a.pdf'), dir);
    expect(seen[0]!.path).toBe(`${FILES}/5/a.pdf`);
  });

  it.each([
    at('/webservice/pluginfile.php/5/a.pdf', 'https://evil.example.test/learn'),
    at('/webservice/pluginfile.php/5/a.pdf', 'http://moodle.example.test/learn'),
    at('/webservice/pluginfile.php/5/a.pdf', 'https://u:p@moodle.example.test/learn'),
    at('/webservice/pluginfile.php/5/a.pdf', ORIGIN),
    at('/webservice/pluginfile.php/../rest/server.php'),
    at('/webservice/pluginfile.phpx/5/a.pdf'),
    at('/login/index.php'),
    { ...PDF, url: 'file:///etc/hostname' },
    { ...PDF, url: '' },
  ])('refuses the address $url', async (file) => {
    const { client, seen } = await start((_, response) => response.end('x'));
    await expect(client().downloadFile(file, dir)).rejects.toMatchObject({ code: 'blocked_url' });
    expect(seen).toHaveLength(0);
  });

  it('does not follow a redirect to another host', async () => {
    const { client, urls } = await start((_, response) =>
      response.writeHead(307, { location: 'https://files.example.test/a.pdf' }).end(),
    );
    await expect(client().downloadFile(FILE, dir)).rejects.toMatchObject({
      code: 'blocked_redirect',
    });
    expect(urls).toHaveLength(1);
    expect(await readdir(dir)).toEqual([]);
  });

  it('follows a redirect to another file of the site', async () => {
    const { client } = await start((_, response, count) =>
      count === 1 ? response.writeHead(302, { location: 'b.pdf' }).end() : response.end('ok'),
    );
    expect(await client().downloadFile(FILE, dir)).toMatchObject({ size: 2 });
  });

  it.each(['../../evil.pdf', '/etc/evil.pdf', '..\\..\\evil.pdf', 'C:\\evil.pdf', '..', ''])(
    'keeps the name %j inside the folder',
    async (name) => {
      const { client } = await start((_, response) => response.end('x'));
      const { path } = await client().downloadFile({ ...FILE, name }, dir);
      expect(await readdir(dir)).toEqual([path.slice(dir.length + 1)]);
    },
  );

  it.each<[string, Handler]>([
    [
      'a broken connection',
      (_, response) => {
        response.writeHead(200, { 'content-length': '100' });
        response.write('half', () => response.destroy());
      },
    ],
    ['too much data', (_, response) => void response.end('x'.repeat(2000))],
    ['a dead token', (_, response) => json(response, { error: 'x', errorcode: 'invalidtoken' })],
    [
      'a web page',
      (_, response) => {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<html>');
      },
    ],
  ])('keeps the old file and cleans up after %s', async (_, handler) => {
    await writeFile(join(dir, 'a.pdf'), 'old');
    const { client } = await start(handler);
    await expect(client({ maxFileBytes: 1000 }).downloadFile(FILE, dir)).rejects.toThrow();
    expect(await readdir(dir)).toEqual(['a.pdf']);
    expect(await readFile(join(dir, 'a.pdf'), 'utf8')).toBe('old');
  });

  it('replaces the old file with a complete new one', async () => {
    await writeFile(join(dir, 'a.pdf'), 'old');
    const { client } = await start((_, response) => response.end('new'));
    await client().downloadFile(FILE, dir);
    expect(await readFile(join(dir, 'a.pdf'), 'utf8')).toBe('new');
  });

  it('starts over after a broken connection', async () => {
    const { client } = await start((_, response, count) => {
      if (count > 1) return void response.end('whole');
      response.writeHead(200, { 'content-length': '100' });
      response.write('half', () => response.destroy());
    });
    const { path } = await client().downloadFile(FILE, dir);
    expect(await readFile(path, 'utf8')).toBe('whole');
  });

  it('tells a dead token from a JSON file of the course', async () => {
    const { client } = await start((_, response, count) =>
      json(response, count === 1 ? { error: 'x', errorcode: 'invalidtoken' } : { error: 5 }),
    );
    const c = client();
    await expect(c.downloadFile(FILE, dir)).rejects.toMatchObject({ code: 'invalid_token' });
    expect(await c.downloadFile(FILE, dir)).toMatchObject({ size: 11 });
  });

  it('reads the error of a reply with an error status', async () => {
    const { client } = await start((_, response) =>
      json(response, { error: 'x', errorcode: 'invalidtoken' }, 403),
    );
    await expect(client().downloadFile(FILE, dir)).rejects.toMatchObject({ code: 'invalid_token' });
  });

  it('finds an expired token behind an access error', async () => {
    const { client } = await start((_, response, count) =>
      json(response, failure(count === 1 ? 'accessexception' : 'invalidtoken')),
    );
    await expect(client().downloadFile(FILE, dir)).rejects.toMatchObject({ code: 'invalid_token' });
  });

  it('reports a missing file and refuses a declared size over the limit', async () => {
    const { client, seen } = await start((_, response) => response.writeHead(404).end());
    const c = client({ maxFileBytes: 10 });
    await expect(c.downloadFile(FILE, dir)).rejects.toMatchObject({ code: 'not_found' });
    await expect(c.downloadFile({ ...FILE, size: 11 }, dir)).rejects.toMatchObject({
      code: 'too_large',
    });
    expect(seen).toHaveLength(1);
  });

  it('cancels in the middle of a file and writes nothing', async () => {
    const controller = new AbortController();
    const { client } = await start((_, response) => {
      response.write('x'.repeat(1000));
      setTimeout(() => controller.abort(), 30);
    });
    const download = client().downloadFile(FILE, dir, { signal: controller.signal });
    await expect(download).rejects.toMatchObject({ code: 'cancelled' });
    expect(await readdir(dir)).toEqual([]);
  });

  it('does not put a file in place when cancelled after the last byte', async () => {
    const controller = new AbortController();
    let sent = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(stream) {
          if (sent) {
            stream.close();
            controller.abort();
          } else {
            stream.enqueue(new Uint8Array(10));
            sent = true;
          }
        },
      },
      { highWaterMark: 0 },
    );
    const client = new MoodleClient({
      baseUrl: BASE,
      token: TOKEN,
      fetch: () => Promise.resolve(new Response(body)),
    });
    const download = client.downloadFile(FILE, dir, { signal: controller.signal });
    await expect(download).rejects.toMatchObject({ code: 'cancelled' });
    expect(await readdir(dir)).toEqual([]);
  });

  it('hides the path when the folder cannot be written, and does not retry', async () => {
    const { client, seen } = await start((_, response) => response.end('x'));
    const error: unknown = await client()
      .downloadFile(FILE, join(dir, 'missing'))
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'output_failed' });
    expect(String(error)).not.toContain(dir);
    expect(seen).toHaveLength(1);
    await expect(client().downloadFile(FILE, 'relative')).rejects.toMatchObject({
      code: 'invalid_options',
    });
  });
});

describe('safeFileName', () => {
  it.each([
    ['Лекція 1.pdf', 'Лекція 1.pdf'],
    ['a/b\\c:d?.pdf', 'a_b_c_d_.pdf'],
    ['..', '_'],
    ['.hidden', '_hidden'],
    ['name. . ', 'name'],
    ['CON.pdf', '_CON.pdf'],
    ['nul', '_nul'],
    ['CON .txt', '_CON .txt'],
    ['CONIN$', '_CONIN$'],
    ['conout$.log', '_conout$.log'],
    ['Console.pdf', 'Console.pdf'],
    ['invoice\u202efdp.exe', 'invoice_fdp.exe'],
    ['a\u0000b\ud800', 'a_b_'],
    ['   ', 'file'],
  ])('%j becomes %j', (raw, expected) => {
    expect(safeFileName(raw)).toBe(expected);
  });

  it('stays fast on a long run of spaces', () => {
    const began = performance.now();
    safeFileName(`a${' .'.repeat(200_000)}b`);
    expect(performance.now() - began).toBeLessThan(1000);
  });

  it('shortens a long name and keeps its extension', () => {
    const name = safeFileName(`${'ї'.repeat(500)}.pdf`);
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
    expect(name).toMatch(/^ї+\.pdf$/);
  });
});
