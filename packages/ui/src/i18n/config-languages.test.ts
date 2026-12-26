// What the interface follows is sent by main: the real store and the real handler of
// `config:update`, checked by the schema the preload uses. Loaded without types: `apps/desktop`
// is another TypeScript project.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseIpcResponse, type AppConfigPatch, type RedactedAppConfig } from '@tutor/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface Store {
  load(): unknown;
  onChange(listener: (event: { config: RedactedAppConfig }) => void): () => void;
}
const { ConfigStore } = await vi.importActual<{
  ConfigStore: new (path: string, options: { systemLocale: () => string }) => Store;
}>('../../../../apps/desktop/src/main/config-store');
const { createAppHandlers } = await vi.importActual<{
  createAppHandlers: (deps: { configStore: Store }) => {
    'config:update': (request: { patch: AppConfigPatch }) => unknown;
  };
}>('../../../../apps/desktop/src/main/handlers');

const directory = mkdtempSync(join(tmpdir(), 'tutor-ui-lang-'));
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe('languages from main', () => {
  it('the answer to `config:update` and the change event carry both', () => {
    const configStore = new ConfigStore(join(directory, 'config.json'), {
      systemLocale: () => 'uk-UA',
    });
    configStore.load();
    const events: RedactedAppConfig[] = [];
    configStore.onChange(({ config }) => events.push(config));
    const update = createAppHandlers({ configStore })['config:update'];

    const steps: [AppConfigPatch, RedactedAppConfig['effectiveLanguages']][] = [
      [{ theme: 'dark' }, { app: 'uk', tutor: 'uk' }],
      [{ appLanguage: 'en' }, { app: 'en', tutor: 'en' }],
      [{ tutorLanguage: 'uk' }, { app: 'en', tutor: 'uk' }],
      [{ appLanguage: null }, { app: 'uk', tutor: 'uk' }],
      [
        { appLanguage: 'en', tutorLanguage: null },
        { app: 'en', tutor: 'en' },
      ],
    ];
    for (const [patch, languages] of steps) {
      const answer = parseIpcResponse('config:update', update({ patch }));
      expect(answer.ok && answer.data.effectiveLanguages).toEqual(languages);
      expect(events.at(-1)?.effectiveLanguages).toEqual(languages);
    }
    expect(events).toHaveLength(steps.length);
  });
});
