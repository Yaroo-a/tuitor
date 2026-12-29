#!/usr/bin/env node
// Looks for captions that are cut in either language at the smallest supported window, 1100×700.
// Plain headless Chromium over the built renderer with a fake `window.tutor`: no Electron, no
// agent, no model. Also changes the language during a running lesson: the answer of main to the
// language request is held back until then.
//   pnpm --filter @tutor/desktop build
//   TUTOR_CHROMIUM=<path to chrome-headless-shell> node packages/ui/scripts/check-languages.mjs [dir for PNGs]
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const { chromium } = createRequire(join(root, 'packages/testkit/package.json'))('playwright-core');
const site = join(root, 'apps/desktop/out/renderer');
const out = process.argv[2];
const NAMES = { uk: 'Українська', en: 'English' };
const SIZE = { width: 1100, height: 700 };

/** Captions the run itself needs to find controls. */
const WORDS = {
  uk: {
    start: 'Почати урок',
    stop: 'Стоп',
    home: 'Головна',
    openBoard: 'Відкрити дошку',
    archive: 'Архів',
    me: 'Я',
    theme: 'Тема',
    settings: 'Налаштування',
    input: 'Повідомлення',
    hideChat: 'Сховати чат',
    showChat: 'Показати чат',
    board: 'Прямокутник',
  },
  en: {
    start: 'Start lesson',
    stop: 'Stop',
    home: 'Home',
    openBoard: 'Open the board',
    archive: 'Archive',
    me: 'Me',
    theme: 'Theme',
    settings: 'Settings',
    input: 'Message',
    hideChat: 'Hide chat',
    showChat: 'Show chat',
    board: 'Rectangle',
  },
};

/** Runs in the page before the app: main with two courses and a lesson. */
function fakeMain({ language, courses, hold }) {
  const listeners = {};
  const state = { language, refuse: null };
  const config = () => ({
    theme: 'light',
    provider: 'claude-code',
    effectiveLanguages: { app: state.language, tutor: state.language },
    hotkeys: { check: 'CommandOrControl+Enter' },
    courses,
  });
  const replies = [];
  let configRequests = 0;
  window.fake = {
    state,
    push: (channel, payload) => (listeners[channel] ?? []).forEach((l) => l(payload)),
    replies,
    release: () => undefined,
  };
  window.tutor = {
    platform: 'linux',
    on: (channel, listener) => {
      (listeners[channel] ??= []).push(listener);
      return () => {
        listeners[channel] = listeners[channel].filter((l) => l !== listener);
      };
    },
    invoke: (channel, request) => {
      if (request?.patch?.appLanguage) state.language = request.patch.appLanguage;
      if (channel === 'board:command-result') {
        replies.push(request);
        return Promise.resolve({ accepted: true });
      }
      if (channel === 'course:list') {
        const day = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
        const deadline = { id: 'd', title: 'ZZ exam', kind: 'midterm', source: 'manual' };
        const source = { id: 's', kind: 'moodle', label: '1', autosync: true };
        const views = courses.map(({ id, title, archived = false }, index) => ({
          ...{ id, title, archived },
          deadlines: index === 0 ? [{ ...deadline, dueDate: day(9).slice(0, 10) }] : [],
          sources: [
            index === 0
              ? { ...source, status: 'ok', lastSyncedAt: day(-1) }
              : { ...source, status: 'error', errorCode: 'needs_login' },
          ],
        }));
        return Promise.resolve({ courses: views });
      }
      if (channel === 'lesson:start') {
        return Promise.resolve({ lessonId: 'lesson', sessionId: 'session' });
      }
      if (channel === 'lesson:check') {
        if (state.refuse) return Promise.reject(new Error(`[${state.refuse}] x`));
        const comments = ['a', 'b', 'c', 'd', 'e', 'f'].map((text) => ({ text }));
        const verdict = {
          taskId: request.taskId,
          status: 'partial',
          summary: 'S',
          checkedBy: 'code',
        };
        return Promise.resolve({ verdict: { ...verdict, comments } });
      }
      if (channel === 'agent:prompt') return new Promise(() => {});
      // The stores of the lesson and of the connections ask first, then the language.
      if (channel === 'config:get' && ++configRequests === 3 && hold) {
        return new Promise((resolve) => {
          window.fake.release = (next) => {
            state.language = next;
            resolve(config());
          };
        });
      }
      return Promise.resolve(config());
    },
  };
}

/**
 * Runs in the page: captions that do not fit. A caption is cut when a letter of it lies outside a
 * box that hides what does not fit, outside its own button, or outside the window. Boxes that
 * scroll are followed only sideways. Titles of courses and messages are the student's own words.
 */
function findCut(own) {
  const cut = new Set();
  const seen = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.trim();
    const parent = node.parentElement;
    if (!/\p{L}/u.test(text) || own.some((word) => text.includes(word))) continue;
    if (
      parent.closest('style, script, [inert], .sr-only, .tutor-verdict-sr-only, .visually-hidden')
    ) {
      continue;
    }
    if (!parent.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    if (box.width === 0) continue;
    seen.push(text);
    const report = (why) => cut.add(`«${text}»: ${why}`);
    if (box.right > innerWidth + 1 || box.left < -1) report('outside the window');
    const button = parent.closest('button, label, summary');
    if (button) {
      const b = button.getBoundingClientRect();
      if (box.left < b.left - 1 || box.right > b.right + 1) report('wider than its button');
      if (box.top < b.top - 2 || box.bottom > b.bottom + 2) report('higher than its button');
    }
    for (let el = parent; el && el !== document.body; el = el.parentElement) {
      // What stands on the canvas is moved with it: the canvas is no box for a caption.
      if (el.matches('.tutor-answer-overlay, .tutor-verdict-overlay')) break;
      const style = getComputedStyle(el);
      const b = el.getBoundingClientRect();
      const hides = (value) => value === 'hidden' || value === 'clip';
      if (style.overflowX !== 'visible' && (box.left < b.left - 1 || box.right > b.right + 1)) {
        report(`cut sideways by ${el.className || el.tagName}`);
      }
      if (hides(style.overflowY) && (box.top < b.top - 2 || box.bottom > b.bottom + 2)) {
        report(`cut from above or below by ${el.className || el.tagName}`);
      }
      if (style.position === 'fixed') break;
    }
  }
  // A placeholder has no box of its own: it is measured with the font of its field.
  const canvas = document.createElement('canvas').getContext('2d');
  for (const field of document.querySelectorAll('[placeholder]')) {
    if (field.closest('[inert]') || !field.checkVisibility()) continue;
    const style = getComputedStyle(field);
    canvas.font = style.font;
    const room = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    seen.push(field.placeholder);
    const width = canvas.measureText(field.placeholder).width;
    if (field.tagName === 'INPUT' && width > room + 1) {
      cut.add(`«${field.placeholder}»: placeholder of ${Math.ceil(width)}px in ${room}px`);
    }
  }
  return { cut: [...cut], seen };
}

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
};
if (!existsSync(join(site, 'index.html'))) throw new Error('build the renderer first');
if (out) mkdirSync(out, { recursive: true });
const server = createServer((request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname));
  const file = join(site, path === '/' ? 'index.html' : path);
  if (!file.startsWith(site) || !existsSync(file)) return response.writeHead(404).end();
  response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.TUTOR_CHROMIUM || undefined,
});
const problems = [];
let checked = 0;
const COURSES = [
  { id: 'c1', title: 'ZZ Course one', manualDeadlines: [] },
  { id: 'c2', title: 'ZZ Course two', manualDeadlines: [] },
  { id: 'c3', title: 'ZZ Course three', manualDeadlines: [], archived: true },
];

async function open(language, courses, hold = false) {
  const page = await browser.newPage({ viewport: SIZE, locale: language });
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  await page.addInitScript(fakeMain, { language, courses, hold });
  await page.goto(url);
  await page.getByRole('button', { name: WORDS[language].openBoard, exact: true }).waitFor();
  await page.locator('.excalidraw canvas').first().waitFor({ state: 'attached' });
  await page.waitForTimeout(800);
  return page;
}

/** Looks at what is on the screen; `foreign` finds words left in the other language. */
async function look(page, language, name) {
  await page.waitForTimeout(250);
  const { cut, seen } = await page.evaluate(findCut, ['ZZ']);
  problems.push(...cut.map((line) => `[${language} ${name}] ${line}`));
  const foreign = language === 'en' ? /\p{Script=Cyrillic}/u : /^[A-Z][a-z]+ [a-z]/;
  for (const text of seen.filter((t) => foreign.test(t) && !Object.values(NAMES).includes(t))) {
    problems.push(`[${language} ${name}] «${text}» is in the other language`);
  }
  checked += seen.length;
  if (out) await page.screenshot({ path: join(out, `${language}-${name}.png`) });
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const add = (page, input) =>
  page.evaluate(async (input) => {
    const requestId = `r${window.fake.replies.length + 1}`;
    const command = { method: 'add', input };
    window.fake.push('board:command', { requestId, command });
    for (;;) {
      const reply = window.fake.replies.find((r) => r.requestId === requestId);
      if (reply?.result.ok) return reply.result.data.output.id;
      if (reply) throw new Error(JSON.stringify(reply.result));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }, input);

const TASKS = [
  ['number', { check: 'number', unit: 'ZZ' }],
  ['direction', { check: 'direction', directions: ['left', 'right', 'up', 'down', 'none'] }],
  [
    'choice',
    {
      check: 'choice',
      options: [
        { id: 'a', label: 'ZZ a' },
        { id: 'b', label: 'ZZ b' },
      ],
    },
  ],
  ['freehand', { check: 'freehand' }],
];

/** From the lesson: by way of its course when there is one. */
async function goHome(page) {
  const home = page.locator('[data-testid=home-screen]');
  for (let step = 0; step < 2 && (await home.count()) === 0; step++) {
    await page.locator('nav button').first().click();
  }
  await home.waitFor();
}

/** Everything outside a lesson. */
async function screens(page, language) {
  const w = WORDS[language];
  await look(page, language, 'home');
  await button(page, w.archive).click();
  await look(page, language, 'archive');
  await page.locator('nav button').first().click();
  await button(page, w.openBoard).click();
  await look(page, language, 'lesson-idle');
  await button(page, w.theme).click();
  await look(page, language, 'theme-menu');
  await page.keyboard.press('Escape');
  await goHome(page);
  await page.locator('[data-testid=home-screen] li button').first().click();
  await look(page, language, 'course');
  for (const [agent, event] of [
    ['login', { type: 'auth_required' }],
    ['limit', null],
  ]) {
    await page.evaluate(
      ([event]) => {
        if (event) window.fake.push('agent:event', { sessionId: 'x', event });
        else window.fake.push('app:event', { type: 'limit_reached' });
        window.fake.push('app:event', { type: 'moodle_relogin_required' });
      },
      [event],
    );
    await button(page, w.me).click();
    await look(page, language, `me-menu-${agent}`);
    await page.keyboard.press('Escape');
  }
  await button(page, w.me).click();
  await page.getByRole('menuitem', { name: w.settings }).click();
  await look(page, language, 'settings');
  await button(page, w.home).click();
  await button(page, w.openBoard).click();
}

/** The editor of the board has its own dictionaries. */
async function boardSpeaks(page, language) {
  const title = await page
    .locator('.excalidraw label:has([data-testid=toolbar-rectangle])')
    .getAttribute('title');
  if (!title?.startsWith(WORDS[language].board)) {
    problems.push(`[${language}] the rectangle tool of the board is called «${title}»`);
  }
}

/** The board and the chat of a running lesson. */
async function lesson(page, language) {
  await look(page, language, 'lesson');
  await page
    .locator('.excalidraw .main-menu-trigger, .excalidraw .dropdown-menu-button')
    .first()
    .click();
  await look(page, language, 'board-menu');
  await page.keyboard.press('Escape');
  await page.locator('.excalidraw [data-testid=toolbar-rectangle]').click({ force: true });
  await look(page, language, 'board-tool');
  await boardSpeaks(page, language);
  await page.locator('.excalidraw [data-testid=toolbar-selection]').click({ force: true });
}

async function answers(page, language) {
  for (const [index, [name, task]] of TASKS.entries()) {
    const id = `${language}-${name}`;
    const frameId = await add(page, { element: { frame: `ZZ ${index}` } });
    const answerId = await add(page, { frameId, element: { answer: id, ...task } });
    await page.waitForTimeout(900);
    const frame = page.locator(`[data-answer-frame-id="${answerId}"]`);
    if (name === 'number') {
      await frame.locator('.tutor-answer-input').fill('1,000');
      await look(page, language, 'answer-number-ambiguous');
      await frame.locator('.tutor-answer-input').fill('abc');
      await look(page, language, 'answer-number-invalid');
      await frame.locator('.tutor-answer-input').fill('');
      // The board does not scroll while a field is being filled in.
      await frame.locator('.tutor-answer-input').blur();
    }
    await look(page, language, `answer-${name}`);
    if (name !== 'direction') continue;
    await frame.locator('.tutor-answer-direction-btn').first().click();
    await frame.locator('.tutor-answer-confidence-option').nth(1).click();
    await frame.locator('.tutor-answer-submit').click();
    await page.locator(`[data-verdict-frame-id="${answerId}"]`).waitFor();
    await look(page, language, 'verdict');
    await frame.locator('.tutor-answer-direction-btn').nth(1).click();
    await look(page, language, 'verdict-stale');
    await page.evaluate(() => (window.fake.state.refuse = 'no_verdict'));
    await frame.locator('.tutor-answer-submit').click();
    await look(page, language, 'refusal');
    await page.evaluate(() => (window.fake.state.refuse = null));
  }
}

async function chat(page, language) {
  const w = WORDS[language];
  const input = page.getByRole('textbox', { name: w.input, exact: true });
  for (const text of ['ZZ one', 'ZZ two']) {
    await input.fill(text);
    await input.press('Enter');
  }
  await page.evaluate(() => {
    const push = (event) => window.fake.push('agent:event', { sessionId: 'session', event });
    push({ type: 'tool_call', callId: 'a', identity: null });
    push({ type: 'auth_required' });
    push({ type: 'process_exit' });
  });
  await page.locator('details').last().click();
  await look(page, language, 'chat-queue-and-error');
  await button(page, w.hideChat).click();
  await look(page, language, 'chat-folded');
  await button(page, w.showChat).click();
}

for (const [language, other] of [
  ['uk', 'en'],
  ['en', 'uk'],
]) {
  const page = await open(language, COURSES);
  await screens(page, language);
  await button(page, WORDS[language].start).click();
  await lesson(page, language);
  await answers(page, language);
  await chat(page, language);
  await page.close();

  // The other language arrives in the middle of a lesson with a drawing and a draft.
  const running = await open(language, COURSES, true);
  await button(running, WORDS[language].start).click();
  const frameId = await add(running, { element: { frame: 'ZZ' } });
  const answerId = await add(running, { frameId, element: { answer: 'task', ...TASKS[1][1] } });
  await running.getByRole('textbox', { name: WORDS[language].input }).fill('ZZ draft');
  await boardSpeaks(running, language);
  await running.evaluate((next) => {
    window.fake.canvas = document.querySelector('.excalidraw canvas');
    window.fake.release(next);
  }, other);
  await button(running, WORDS[other].stop).waitFor();
  await running.waitForTimeout(800);
  await boardSpeaks(running, other);
  await look(running, other, `changed-from-${language}`);
  const isKept = () =>
    running.evaluate(
      (id) =>
        document.querySelector('.excalidraw canvas') === window.fake.canvas &&
        document.querySelector(`[data-answer-frame-id="${id}"]`) !== null &&
        document.querySelector('textarea[maxlength]').value === 'ZZ draft',
      answerId,
    );
  if (!(await isKept())) problems.push(`[${language} → ${other}] the board or the draft was lost`);
  // And back again, by the student's own choice in the menu.
  await button(running, WORDS[other].me).click();
  await look(running, other, 'me-menu-lesson');
  await running.getByRole('menuitemradio', { name: NAMES[language], exact: true }).click();
  await button(running, WORDS[language].stop).waitFor();
  await running.waitForTimeout(800);
  await boardSpeaks(running, language);
  if (!(await isKept())) problems.push(`[${other} → ${language}] the board or the draft was lost`);
  await running.close();

  const empty = await open(language, []);
  await look(empty, language, 'no-courses');
  await empty.close();
}

await browser.close();
server.close();
console.log(`[languages] ${checked} captions looked at`);
for (const problem of new Set(problems)) console.log(`  ${problem}`);
if (problems.length > 0) process.exit(1);
