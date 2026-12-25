import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, stat, writeFile } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DocumentError, throwIfAborted } from './errors.js';
import type { Command } from './types.js';

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** The configured LibreOffice, or the one in `PATH`; `undefined` when there is none. */
export async function findLibreOffice(
  configured: string | Command | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Command | undefined> {
  if (configured === null) return undefined;
  if (typeof configured === 'object') return configured;
  if (configured !== undefined && configured !== '') {
    return (await isExecutable(configured)) ? { command: configured } : undefined;
  }
  const names =
    process.platform === 'win32' ? ['soffice.com', 'soffice.exe'] : ['soffice', 'libreoffice'];
  for (const dir of (env['PATH'] ?? '').split(delimiter)) {
    // Relative entries would let the current directory decide what runs.
    if (!isAbsolute(dir)) continue;
    for (const name of names) {
      const path = join(dir, name);
      if (await isExecutable(path)) return { command: path };
    }
  }
  return undefined;
}

/** A fresh profile: no macros, no linked content, and a dead proxy for anything remote. */
function profileSettings(): string {
  const item = (path: string, name: string, value: string | number | boolean) =>
    `<item oor:path="${path}"><prop oor:name="${name}" oor:op="fuse"><value>${value}</value></prop></item>`;
  const security = '/org.openoffice.Office.Common/Security/Scripting';
  const inet = '/org.openoffice.Inet/Settings';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    item(security, 'DisableMacrosExecution', true),
    item(security, 'MacroSecurityLevel', 3),
    item(security, 'BlockUntrustedRefererLinks', true),
    item(inet, 'ooInetProxyType', 2),
    ...['HTTP', 'HTTPS', 'FTP'].flatMap((scheme) => [
      item(inet, `ooInet${scheme}ProxyName`, '127.0.0.1'),
      item(inet, `ooInet${scheme}ProxyPort`, 9),
    ]),
    '</oor:items>',
  ].join('\n');
}

// LibreOffice does not need the rest of our environment (which may hold API keys).
const ENV_KEYS = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'SystemRoot',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
];

export type ConversionResult = { pdf: string } | { failure: 'failed' | 'timeout' };

function killTree(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
        .on('error', () => resolve())
        .on('close', () => resolve());
    });
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // The group is already gone.
  }
  return Promise.resolve();
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Convert `input` to PDF inside `workDir`. Conversions run one at a time. Once `signal` aborts the
 * call always fails with `cancelled`: at once if it is still waiting for its turn, otherwise after
 * the process and its children have been killed.
 */
export function convertToPdf(
  office: Command,
  input: string,
  workDir: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ConversionResult> {
  return new Promise((resolve, reject) => {
    let started = false;
    const onAbort = () => {
      if (!started) reject(new DocumentError('cancelled', 'processing was cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const run = queue.then(() => {
      throwIfAborted(signal);
      started = true;
      return convert(office, input, workDir, timeoutMs, signal);
    });
    queue = run.catch(() => {});
    void run.finally(() => signal?.removeEventListener('abort', onAbort)).then(resolve, reject);
  });
}

async function convert(
  office: Command,
  input: string,
  workDir: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<ConversionResult> {
  const profile = join(workDir, 'profile');
  const outDir = join(workDir, 'out');
  await mkdir(join(profile, 'user'), { recursive: true });
  await mkdir(outDir, { recursive: true });
  await writeFile(join(profile, 'user', 'registrymodifications.xcu'), profileSettings());

  const args = [
    ...(office.args ?? []),
    `-env:UserInstallation=${pathToFileURL(profile).href}`,
    '--headless',
    '--invisible',
    '--nologo',
    '--nodefault',
    '--norestore',
    '--nolockcheck',
    '--infilter=Impress MS PowerPoint 2007 XML',
    '--convert-to',
    'pdf:impress_pdf_Export',
    '--outdir',
    outDir,
    input,
  ];
  const env = Object.fromEntries(
    ENV_KEYS.flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]]])),
  );

  // Nothing is awaited between this check and the abort listener below, so no abort can be lost.
  throwIfAborted(signal);
  const outcome = await new Promise<'exit' | 'failed' | 'timeout' | 'cancelled'>((resolve) => {
    const child = spawn(office.command, args, {
      cwd: workDir,
      env,
      stdio: 'ignore',
      shell: false,
      detached: process.platform !== 'win32', // own process group: `soffice` forks
      windowsHide: true,
    });
    let reason: 'timeout' | 'cancelled' | undefined;
    let killed = Promise.resolve();
    const stop = (why: 'timeout' | 'cancelled') => {
      reason = why;
      if (child.pid !== undefined) killed = killTree(child.pid);
    };
    const onAbort = () => stop('cancelled');
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    const done = (result: 'exit' | 'failed') => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      void killed.then(() => resolve(reason ?? result));
    };
    child.on('error', () => done('failed'));
    child.on('close', (code) => done(code === 0 ? 'exit' : 'failed'));
  });

  if (outcome === 'cancelled') {
    throw new DocumentError('cancelled', 'processing was cancelled');
  }
  throwIfAborted(signal);
  if (outcome !== 'exit') return { failure: outcome };
  // `soffice` exits with 0 even when it could not convert, so look for the result.
  const pdf = join(outDir, 'input.pdf');
  const size = await stat(pdf).then(
    (info) => info.size,
    () => 0,
  );
  throwIfAborted(signal);
  return size > 0 ? { pdf } : { failure: 'failed' };
}
