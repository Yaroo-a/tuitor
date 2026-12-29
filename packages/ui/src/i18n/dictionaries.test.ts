// Both languages say everything, and nothing is said outside the dictionaries.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { hardcodedCaptions } from './captions.test-support';
import { en } from './en';
import { uk } from './uk';

/** `chat.activity.board` → its text; a counted caption is asked for a number. */
function captions(node: object, prefix = ''): Map<string, string> {
  return new Map(
    Object.entries(node).flatMap(([key, value]: [string, unknown]) => {
      const path = prefix + key;
      if (typeof value === 'object' && value !== null) return [...captions(value, `${path}.`)];
      const text = typeof value === 'function' ? (value as (count: number) => unknown)(2) : value;
      return [[path, String(text)] as const];
    }),
  );
}

describe('dictionaries', () => {
  const [ukrainian, english] = [captions(uk), captions(en)];

  it('have the same keys', () => {
    expect([...english.keys()].sort()).toEqual([...ukrainian.keys()].sort());
  });

  it('have words in the right language under every key', () => {
    for (const [key, text] of ukrainian) expect(text, `uk ${key}`).toMatch(/\p{Script=Cyrillic}/u);
    for (const [key, text] of english) {
      expect(text, `en ${key}`).toMatch(/[A-Za-z]/);
      expect(text, `en ${key}`).not.toMatch(/\p{Script=Cyrillic}/u);
    }
  });
});

const ui = fileURLToPath(new URL('..', import.meta.url));
const renderer = fileURLToPath(
  new URL('../../../../apps/desktop/src/renderer/src', import.meta.url),
);
/** The dictionaries themselves, and lines the model reads (never the student). */
const EXEMPT = new Set(['i18n/uk.ts', 'i18n/en.ts', 'board-bridge/board-bridge.ts']);
/** Names of products and keys. */
const SAME = new Set([
  'Tutor AI',
  'Antigravity',
  'Claude Code',
  'Codex',
  'Moodle ·',
  // A language is always called by its own name.
  'Українська',
  'English',
  'Enter',
  '… (Enter)',
  'Ctrl',
  'Alt',
  'Shift',
  'Option',
  'Cmd',
  'Super',
]);

const sources = [ui, renderer].flatMap((root) =>
  readdirSync(root, { recursive: true, encoding: 'utf8' })
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => /\.tsx?$/.test(path) && !/\.test(-support)?\.tsx?$/.test(path))
    .filter((path) => root !== ui || !EXEMPT.has(path))
    .map((path) => join(root, path)),
);

describe('captions in the code', () => {
  it('there are none: every one comes from a dictionary', () => {
    expect(sources.length).toBeGreaterThan(30);
    const found = sources.flatMap((path) =>
      hardcodedCaptions(path, readFileSync(path, 'utf8'), SAME).map(
        (caption) => `${relative(ui, path)}:${caption}`,
      ),
    );
    expect(found).toEqual([]);
  });

  it.each([
    ['text', '<p>Continue</p>'],
    ['Ukrainian text', '<p>Я</p>'],
    ['text next to a value', '<p>{count} tasks</p>'],
    ['an expression', "<p>{busy ? 'Wait' : t.send}</p>"],
    ['a fallback', "<p>{name ?? 'tool'}</p>"],
    ['a template', '<p>{`Level ${level}`}</p>'],
    ['an attribute', '<button aria-label="Close" />'],
    ['a chosen attribute', "<a title={busy ? 'Wait' : undefined} />"],
    ['a prop of a component', '<Field label="Name" />'],
    ['props in an object', "const tabs = [{ id: 'a', label: 'Plan' }];"],
    ['a constant', "const NOTICE = 'Lesson stopped.';"],
    ['a sentence with an apostrophe', "const NOTICE = 'Couldn’t load the file.';"],
    ['a sentence after an abbreviation', "const NOTICE = 'AI tutor is offline';"],
    ['a choice outside JSX', "const label = busy ? t.queue : 'Send';"],
    ['a returned word', "onNotice(() => 'Stopped');"],
    ['an argument', "<p>{format('Retry')}</p>"],
    ['a name in an object', "const items = [{ name: 'Plan' }];"],
    ['the title of the window', "document.title = 'tutor';"],
    ['an attribute set by hand', "node.setAttribute('aria-label', 'close');"],
    ['a Ukrainian constant', "const NAMES = { a: 'готово' };"],
  ])('a caption in %s is found', (_, code) => {
    expect(hardcodedCaptions('a.tsx', code)).toHaveLength(1);
  });

  it('classes, keys, ids and diagnostics are not captions', () => {
    const code = `
      // Коментар українською
      const x = <p className="flex gap-pad" data-testid="chat-area" role="log">{t.chat.log} · {n}</p>;
      if (event.key === 'Enter') console.error('Config get failed', error);
      throw new Error('Handler is missing');
      switch (event.key) { case 'Escape': close(); }
      type Key = 'Enter' | 'Escape';
      const KEYS = { 'Enter': send };
    `;
    expect(hardcodedCaptions('a.tsx', code)).toEqual([]);
  });
});
