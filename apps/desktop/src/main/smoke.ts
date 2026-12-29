// Start-up smoke test of the shell (SHELL-01), run by `scripts/desktop-smoke.mjs`.
//
// Active only when `TUTOR_SMOKE=1` and the app is not packaged. The window stays hidden
// (`show: false`, never shown): nothing appears on the desktop. One run, no retries:
// prints one `TUTOR_SMOKE_RESULT <json>` line and exits 0 (all checks pass) or 1.
import { readFileSync } from 'node:fs';
import { BrowserWindow, Menu, app, type WebContents } from 'electron';
import { RedactedAppConfig } from '@tutor/contracts';
import type { ServiceHostStatus } from './service-host.js';

export const SMOKE_RESULT_PREFIX = 'TUTOR_SMOKE_RESULT ';

/** Reserved TLD: never resolves, so even a leak past every guard could not reach a server. */
const PROBE_HOST = 'example.invalid';

export function isSmokeMode(): boolean {
  return process.env['TUTOR_SMOKE'] === '1' && !app.isPackaged;
}

type Check = { name: string; ok: boolean; detail?: string };

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Collects console errors and crashes of a web contents from the moment it is created. */
export function watchContents(contents: WebContents): { errors: string[] } {
  const errors: string[] = [];
  contents.on('console-message', (event) => {
    if (event.level === 'error') errors.push(`console: ${event.message}`);
  });
  contents.on('preload-error', (_e, path, error) =>
    errors.push(`preload ${path}: ${error.message}`),
  );
  contents.on('render-process-gone', (_e, details) =>
    errors.push(`renderer gone: ${details.reason}`),
  );
  contents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (isMainFrame) errors.push(`load failed ${code} ${description}: ${url}`);
  });
  return { errors };
}

async function check(name: string, fn: () => Promise<string | true>): Promise<Check> {
  try {
    const result = await fn();
    return result === true ? { name, ok: true } : { name, ok: false, detail: result };
  } catch (error) {
    return { name, ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Loads a remote URL in a throwaway hidden window: `webRequest` must cancel it. */
function remoteLoadIsBlocked(): Promise<string | true> {
  const probe = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  return new Promise<string | true>((resolve) => {
    probe.webContents.once('did-fail-load', (_e, code) => {
      // -20 ERR_BLOCKED_BY_CLIENT: cancelled by our webRequest handler.
      resolve(code === -20 ? true : `failed with ${code}, expected -20 (ERR_BLOCKED_BY_CLIENT)`);
    });
    probe.webContents.once('did-finish-load', () => resolve('remote page loaded'));
    probe.loadURL('https://example.invalid/').catch(() => undefined);
  }).finally(() => probe.destroy());
}

export type SmokeBoard = {
  readonly logFile: string;
  /** Replaces the scale of the hidden window, which has none of its own. */
  readonly setTextScale: (scale: number) => void;
};

/** The app starts on the home screen; the board takes keys and the pointer only when it is open. */
async function openBoard(wc: WebContents): Promise<void> {
  const js = <T>(code: string) => wc.executeJavaScript(code, true) as Promise<T>;
  for (let tries = 0; tries < 30; tries++) {
    if (
      await js<boolean>(`document.querySelector('[data-testid="board-area"]')?.inert === false`)
    ) {
      return;
    }
    await js(`document.querySelector('[data-testid="open-board"]')?.click(); true`);
    await wait(100);
  }
  throw new Error('the board did not open');
}

/** SHELL-22, in the real page: the text scale reaches the ink and tool changes reach the log. */
async function boardChecks(wc: WebContents, board: SmokeBoard): Promise<Check[]> {
  const js = <T>(code: string) => wc.executeJavaScript(code, true) as Promise<T>;
  // The width the board gives the middle one of its three buttons, once the page has the scale.
  const widthAt = async (scale: number): Promise<number> => {
    board.setTextScale(scale);
    const loaded = new Promise<void>((resolve) => wc.once('did-finish-load', () => resolve()));
    wc.reload();
    await loaded;
    let last = NaN;
    for (let same = 0, tries = 0; same < 5 && tries < 100; tries++) {
      await wait(100);
      const width = await js<number>(`globalThis.__tutorStrokeWidths?.('bold') ?? NaN`);
      same = width === last ? same + 1 : 0;
      last = width;
    }
    return last;
  };
  const logged = (): string[] =>
    readFileSync(board.logFile, 'utf8')
      .split('\n')
      .filter((line) => line.includes('[board]'));

  return [
    await check('ink looks the same at text scale 1 and 1.36', async () => {
      const enlarged = await widthAt(1.36);
      const normal = await widthAt(1);
      return (
        (normal > enlarged && Math.abs(enlarged * 1.36 - normal) < 0.002) ||
        `width ${normal} at 1, ${enlarged} at 1.36`
      );
    }),
    await check('tool changes not from the toolbar are in main.log, nothing else is', async () => {
      await openBoard(wc);
      const before = logged().length;
      for (const key of ['5', '7']) {
        await js(`document.body.dispatchEvent(new KeyboardEvent('keydown',
          { key: '${key}', code: 'Digit${key}', bubbles: true, cancelable: true })); true`);
        await wait(200);
      }
      await js(`console.warn('[board] smoke noise'); console.warn('smoke noise');
        console.warn('[board] tool arrow -> freedraw (unknown)\\nsmoke noise'); true`);
      await wait(200);
      const lines = logged().slice(before);
      const text = readFileSync(board.logFile, 'utf8');
      return (
        (lines.some((line) => line.endsWith('tool arrow -> freedraw (key "7")')) &&
          !text.includes('smoke noise')) ||
        `lines: ${lines.join(' | ') || 'none'}`
      );
    }),
    await check('a held key is in main.log once, but not while typing on the board', async () => {
      const hold = (key: string) =>
        js(`for (const repeat of [false, true, true, true]) {
          (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown',
            { key: '${key}', code: 'Digit${key}', repeat, bubbles: true, cancelable: true }));
        }
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent('keyup', { key: '${key}', bubbles: true })); true`);
      const heldLines = () => logged().filter((line) => line.includes('is held down')).length;

      await js(`document.activeElement?.blur(); true`);
      const before = heldLines();
      await hold('7');
      await wait(200);
      const onBoard = heldLines() - before;

      // The text tool and a click on the board open the editor of a caption.
      await js(`document.body.dispatchEvent(new KeyboardEvent('keydown',
        { key: '8', code: 'Digit8', bubbles: true, cancelable: true })); true`);
      await wait(200);
      const [x = 0, y = 0] = await js<number[]>(`(() => {
        const r = document.querySelector('.excalidraw canvas.interactive').getBoundingClientRect();
        return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
      })()`);
      const click = { x, y, button: 'left', clickCount: 1 } as const;
      wc.sendInputEvent({ type: 'mouseMove', x, y });
      wc.sendInputEvent({ type: 'mouseDown', ...click });
      wc.sendInputEvent({ type: 'mouseUp', ...click });
      let editing = false;
      for (let tries = 0; !editing && tries < 30; tries++) {
        await wait(100);
        editing = await js<boolean>(
          `document.activeElement?.matches('.excalidraw textarea') ?? false`,
        );
      }
      if (!editing) return 'the caption editor did not open';
      await hold('5');
      await wait(200);
      const typing = heldLines() - before - onBoard;
      return (
        (onBoard === 1 && typing === 0) || `lines: ${onBoard} on the board, ${typing} while typing`
      );
    }),
  ];
}

/** SHELL-25: nothing but the page handles these keys once the menu is gone. */
async function menuChecks(wc: WebContents): Promise<Check[]> {
  if (process.platform === 'darwin') {
    return [
      await check('the system menu stays', () =>
        Promise.resolve(Menu.getApplicationMenu() !== null || 'no menu'),
      ),
    ];
  }
  const checks = [
    await check('no menu bar', () =>
      Promise.resolve(Menu.getApplicationMenu() === null || 'there is an application menu'),
    ),
  ];
  // The other platforms of a test run share the clipboard with the person at the computer.
  if (app.commandLine.getSwitchValue('ozone-platform') !== 'headless') return checks;

  const js = <T>(code: string) => wc.executeJavaScript(code, true) as Promise<T>;
  const press = async (keyCode: string, ...modifiers: 'control'[]): Promise<void> => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await wait(150);
  };
  checks.push(
    await check('Ctrl+A, C, V, X, Z work in a text field without a menu', async () => {
      await js(`(() => {
        const field = document.createElement('textarea');
        field.id = 'smoke-field';
        field.value = 'ab';
        document.body.append(field);
        field.focus();
      })(); true`);
      const seen: string[] = [];
      const step = async (key: string, ...modifiers: 'control'[]) => {
        await press(key, ...modifiers);
        seen.push(await js<string>(`document.getElementById('smoke-field').value`));
      };
      await step('A', 'control');
      await step('C', 'control');
      await step('End');
      await step('V', 'control');
      await step('A', 'control');
      await step('X', 'control');
      await step('Z', 'control');
      await js(`document.getElementById('smoke-field').remove(); true`);
      return seen.join(',') === 'ab,ab,ab,abab,abab,,abab' || `values: ${seen.join(',')}`;
    }),
    await check('Ctrl+Z takes back a stroke on the board without a menu', async () => {
      await openBoard(wc);
      const can = (name: 'undo' | 'redo') =>
        js<boolean>(
          `document.querySelector('.excalidraw [data-testid="button-${name}"]')?.disabled === false`,
        );
      await js(`document.activeElement?.blur(); true`);
      await press('7');
      const [x = 0, y = 0] = await js<number[]>(`(() => {
        const r = document.querySelector('.excalidraw canvas.interactive').getBoundingClientRect();
        return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
      })()`);
      const mouse = (type: 'mouseDown' | 'mouseUp' | 'mouseMove', dx: number) =>
        wc.sendInputEvent({ type, x: x + dx, y: y + dx, button: 'left', clickCount: 1 });
      mouse('mouseMove', 0);
      mouse('mouseDown', 0);
      for (let dx = 10; dx <= 60; dx += 10) {
        mouse('mouseMove', dx);
        await wait(20);
      }
      mouse('mouseUp', 60);
      await wait(300);
      const drawn = (await can('undo')) && !(await can('redo'));
      await press('Z', 'control');
      const undone = await can('redo');
      return (drawn && undone) || `stroke ${drawn ? 'drawn' : 'missing'}, undone: ${undone}`;
    }),
  );
  return checks;
}

/**
 * SHELL-18: closing and quitting through the real window and app. The page says that its board is
 * not saved, so both have to ask it and stay; a reload between them starts a new page. The last
 * quit is let through, and its order is read from the log.
 */
async function quitChecks(win: BrowserWindow, logFile: string): Promise<Check[]> {
  const wc = win.webContents;
  const js = <T>(code: string) => wc.executeJavaScript(code, true) as Promise<T>;
  const answerFlush = (unsaved: boolean) =>
    js(`(async () => {
      globalThis.__smokeFlushes = 0;
      globalThis.__smokeUnsubscribe?.();
      globalThis.__smokeUnsubscribe = window.tutor.on('lesson:board-flush', ({ requestId }) => {
        globalThis.__smokeFlushes += 1;
        void window.tutor.invoke('lesson:board-flushed', { requestId, unsaved: ${unsaved} });
      });
      await window.tutor.invoke('lesson:board-load', { lessonId: 'lesson-1' });
      return true;
    })()`);
  const stays = async (leave: () => void): Promise<string | true> => {
    await answerFlush(true);
    leave();
    await wait(500);
    if (win.isDestroyed()) return 'the window is gone';
    const flushes = await js<number>('globalThis.__smokeFlushes');
    return flushes === 1 || `asked ${flushes} times`;
  };

  const checks = [
    await check('closing the window asks for the board and waits', () => stays(() => win.close())),
  ];
  const loaded = new Promise<void>((resolve) => wc.once('did-finish-load', () => resolve()));
  wc.reload();
  await loaded;
  checks.push(
    await check('quitting asks a reloaded page again and waits', () => stays(() => app.quit())),
    await check('quitting closes the database, then exits', async () => {
      await answerFlush(false);
      const from = readFileSync(logFile, 'utf8').length;
      await new Promise<void>((resolve) => {
        app.once('will-quit', (event) => {
          event.preventDefault();
          resolve();
        });
        app.quit();
      });
      const lines = readFileSync(logFile, 'utf8').slice(from).split('\n');
      const at = (end: string) => lines.findIndex((line) => line.endsWith(end));
      const order = [at('database closed'), at('exit')];
      return (order[0]! >= 0 && order[0]! < order[1]!) || `lines ${order.join(', ')}`;
    }),
  );
  return checks;
}

export async function runSmoke(
  win: BrowserWindow,
  watched: { errors: string[] },
  readyToShowMs: number,
  startedAt: number,
  serviceStatus: () => ServiceHostStatus,
  board: SmokeBoard,
): Promise<never> {
  const wc = win.webContents;
  const js = <T>(code: string) => wc.executeJavaScript(code, true) as Promise<T>;
  const holdMs = Number(process.env['TUTOR_SMOKE_HOLD_MS'] ?? 3000);
  const pageUrl = wc.getURL();

  const checks: Check[] = [];
  checks.push({ name: 'ready-to-show', ok: true, detail: `${readyToShowMs - startedAt} ms` });
  checks.push({ name: 'window hidden', ok: !win.isVisible() });
  const [width = 0, height = 0] = win.getSize();
  checks.push({
    name: 'window has a real size',
    ok: width >= 320 && height >= 240,
    detail: `${width}x${height}`,
  });

  checks.push(
    await check('renderer has no Node', async () => {
      // In dev, Vite's `define` shim may create a plain `globalThis.process = { env }`;
      // that is not Node, so `process.versions.node` is what is checked.
      const kinds = await js<string[]>(
        `[typeof require, typeof module, typeof Buffer, typeof global, typeof globalThis.process?.versions?.node]`,
      );
      return kinds.every((k) => k === 'undefined') || `typeof: ${kinds.join(', ')}`;
    }),
  );
  checks.push(
    await check('preload bridge exposed', async () => {
      const keys = await js<string[]>(`Object.keys(window.tutor ?? {}).sort()`);
      return (
        keys.join(',') === 'grantDroppedFiles,invoke,on,platform' ||
        `window.tutor keys: ${keys.join(',')}`
      );
    }),
  );
  checks.push(
    await check('config:get returns redacted config', async () => {
      const raw = await js<unknown>(`window.tutor.invoke('config:get', {})`);
      const parsed = RedactedAppConfig.safeParse(raw);
      return parsed.success || 'response does not match RedactedAppConfig';
    }),
  );
  checks.push(
    await check('invalid request rejected', async () => {
      const msg = await js<string>(
        `window.tutor.invoke('config:get', { extra: 1 }).then(() => 'resolved', (e) => String(e.message))`,
      );
      return msg.includes('invalid_request') || msg;
    }),
  );
  checks.push(
    await check('unknown channel rejected', async () => {
      const msg = await js<string>(
        `window.tutor.invoke('fs:read', {}).then(() => 'resolved', (e) => String(e.message))`,
      );
      return msg.includes('unknown_channel') || msg;
    }),
  );
  checks.push(
    await check('config:update applies empty patch', async () => {
      const raw = await js<unknown>(`window.tutor.invoke('config:update', { patch: {} })`);
      const parsed = RedactedAppConfig.safeParse(raw);
      return parsed.success || 'response does not match RedactedAppConfig';
    }),
  );
  checks.push(
    await check('lesson:check without a lesson is refused', async () => {
      const msg = await js<string>(
        `window.tutor.invoke('lesson:check', { lessonId: 'lesson-1', taskId: 't1', frameId: 'f1', confidence: 'unsure', answer: null }).then(() => 'resolved', (e) => String(e.message))`,
      );
      return msg.includes('[no_lesson]') || msg;
    }),
  );
  checks.push(
    await check('lesson:stop without a lesson is refused', async () => {
      const msg = await js<string>(
        `window.tutor.invoke('lesson:stop', { lessonId: 'lesson-1' }).then(() => 'resolved', (e) => String(e.message))`,
      );
      return msg.includes('[no_lesson]') || msg;
    }),
  );
  checks.push(
    await check('an unknown lesson has no board and no place in the list', async () => {
      const answers = await js<unknown>(
        `Promise.all([
          window.tutor.invoke('lesson:board-load', { lessonId: 'lesson-1' }),
          window.tutor.invoke('lesson:board-save', { lessonId: 'lesson-1', json: '{}', skippedCount: 0 }),
          window.tutor.invoke('lesson:list', { courseId: 'course-1' }),
        ]).then(JSON.stringify)`,
      );
      return (
        answers ===
          '[{"state":"unknown_lesson"},{"saved":false,"reason":"unknown_lesson"},{"lessons":[]}]' ||
        String(answers)
      );
    }),
    await check('window.open denied', async () => {
      const opened = await js<boolean>(`window.open('https://example.invalid/') !== null`);
      return !opened || 'window.open returned a window';
    }),
  );
  checks.push(
    await check('fetch over https blocked', async () => {
      const result = await js<string>(
        `fetch('https://example.invalid/').then(() => 'fetched', () => 'blocked')`,
      );
      return result === 'blocked' || 'fetch succeeded';
    }),
  );
  checks.push(
    await check('navigation away blocked', async () => {
      await js(`location.href = 'https://example.invalid/'; true`);
      await wait(500);
      return wc.getURL() === pageUrl || `navigated to ${wc.getURL()}`;
    }),
  );
  checks.push(
    await check('CSP blocks http(s)', async () => {
      // Violation event = blocked by CSP itself, before webRequest sees the request.
      const blocked = await js<string>(
        `new Promise((r) => {
          document.addEventListener('securitypolicyviolation', (e) => r(e.effectiveDirective + ' ' + e.blockedURI), { once: true });
          const i = new Image(); i.onload = () => r('loaded'); i.src = 'https://example.invalid/x.png';
          setTimeout(() => r('no violation'), 2000);
        })`,
      );
      return blocked.startsWith('img-src https://example.invalid') || blocked;
    }),
  );
  checks.push(await check('remote load cancelled by webRequest', remoteLoadIsBlocked));
  // SHELL-03: SQLite (Node-API addon) loads under Electron and migrates in userData; the board
  // channel for the MCP process listens; no agent session was started on its own.
  const status = serviceStatus();
  checks.push({ name: 'storage open in userData', ok: status.storage === 'open' });
  checks.push({ name: 'board channel listening', ok: status.boardChannel });
  checks.push({ name: 'no agent session at start', ok: status.sessionId === null });

  // The board checks reload the page and leave a caption open, so they come last.
  checks.push(...(await menuChecks(wc)));
  checks.push(...(await boardChecks(wc, board)));

  await wait(holdMs);
  checks.push({
    name: `alive after ${holdMs} ms`,
    ok: !wc.isDestroyed() && !wc.isCrashed() && !win.isDestroyed(),
  });
  // The probes above provoke CSP / blocked-request errors for example.invalid; anything else
  // (load failures, preload errors, crashes, app console errors) fails the smoke test.
  const unexpected = watched.errors.filter((e) => !e.includes(PROBE_HOST));
  checks.push({
    name: 'no console errors / crashes',
    ok: unexpected.length === 0,
    ...(unexpected.length ? { detail: unexpected.join(' | ') } : {}),
  });

  // Nothing runs after these: the app has stopped.
  checks.push(...(await quitChecks(win, board.logFile)));

  const ok = checks.every((c) => c.ok);
  const result = {
    ok,
    platform: process.platform,
    ozonePlatform: app.commandLine.getSwitchValue('ozone-platform') || 'auto',
    sessionType: process.env['XDG_SESSION_TYPE'] ?? null,
    electron: process.versions.electron,
    checks,
  };
  process.stdout.write(`${SMOKE_RESULT_PREFIX}${JSON.stringify(result)}\n`);
  app.exit(ok ? 0 : 1);
  // app.exit does not return in practice; keep the type honest.
  return new Promise<never>(() => undefined);
}
