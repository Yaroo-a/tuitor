// Base e2e: the app starts headless with the fake agent configured as provider, the sandboxed
// renderer has no Node, and the preload bridge answers typed IPC. Full lesson flow — QA-02.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RedactedAppConfig } from '@tutor/contracts';
import { launchTutorApp, type TutorApp } from '@tutor/testkit/electron';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('app start', () => {
  let tutor: TutorApp;

  beforeAll(async () => {
    tutor = await launchTutorApp({
      scenario: { turns: [{ steps: [{ do: 'say', text: 'Привіт' }] }] },
    });
  });

  afterAll(async () => {
    await tutor?.close();
  });

  it('opens a window with the renderer loaded', async () => {
    expect(tutor.app.windows()).toHaveLength(1);
    expect(tutor.page.url()).toMatch(/^file:|^app:/);
    expect(await tutor.page.title()).not.toBe('');
  });

  it('exposes only the typed preload bridge, with no Node in the renderer', async () => {
    const keys = await tutor.page.evaluate(() =>
      Object.keys((window as unknown as { tutor?: object }).tutor ?? {}).sort(),
    );
    expect(keys).toEqual(['grantDroppedFiles', 'invoke', 'on', 'platform']);
    const kinds = await tutor.page.evaluate(() => [
      typeof (globalThis as { require?: unknown }).require,
      typeof (globalThis as { process?: unknown }).process,
    ]);
    expect(kinds).toEqual(['undefined', 'undefined']);
  });

  it('grants nothing for what is not a dropped or picked File', async () => {
    // A real file: a leak of the path through any of these would give a grant.
    const path = fileURLToPath(import.meta.url);
    const results = await tutor.page.evaluate(async (path) => {
      const bridge = (window as unknown as { tutor: { grantDroppedFiles(f: unknown): unknown } })
        .tutor;
      const forged = [path, [path], { path }, [{ path, name: 'a.pdf' }], [new File(['x'], path)]];
      return Promise.all(forged.map((value) => bridge.grantDroppedFiles(value)));
    }, path);
    expect(results).toEqual([[], [], [], [], []]);
  });

  it('answers config:get with a redacted config that points at the fake agent', async () => {
    const raw: unknown = await tutor.page.evaluate(() =>
      (
        window as unknown as { tutor: { invoke(c: string, p: object): Promise<unknown> } }
      ).tutor.invoke('config:get', {}),
    );
    const config = RedactedAppConfig.parse(raw);
    expect(config.provider).toBe('antigravity');
    expect(JSON.stringify(raw)).not.toContain('fake-agent');
  });

  it('runs off-screen: the window is never shown on the desktop', async () => {
    if (process.platform === 'linux' && process.env['TUTOR_E2E_OZONE'] === undefined) {
      const ozone = await tutor.app.evaluate(({ app }) =>
        app.commandLine.getSwitchValue('ozone-platform'),
      );
      expect(ozone).toBe('headless');
    }
    const userData = await tutor.app.evaluate(({ app }) => app.getPath('userData'));
    // Real paths: on macOS the temp dir is behind the `/var` -> `/private/var` link.
    expect(realpathSync(userData)).toBe(realpathSync(tutor.userData));
  });

  it('has not started the agent or sent a prompt on its own (no background model calls)', () => {
    expect(tutor.agent?.log().filter((e) => e.event === 'prompt')).toEqual([]);
  });
});
