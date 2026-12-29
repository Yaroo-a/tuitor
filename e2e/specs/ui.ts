// What a student does in the window (clicks, keys, pointer) and what a test may read from it.
import type { TutorApp } from '@tutor/testkit/electron';

const DEFAULT_SIZE = { width: 1280, height: 800 };

/**
 * The app's own default window size. Headless Ozone has an 800x600 screen and clamps the window
 * to it, below the smallest size the app is designed for (QUESTIONS п.33). macOS limits a window
 * to the screen (the CI runner: 1024x677), so there the window is as large as it gets; checks
 * that hold only at the default size are skipped on macOS by their own tests.
 */
export async function useDefaultWindowSize(t: TutorApp): Promise<void> {
  const size = await t.app.evaluate(({ BrowserWindow }, { width, height }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    window.setContentSize(width, height);
    const [actualWidth, actualHeight] = window.getContentSize();
    return process.platform === 'darwin'
      ? { width: actualWidth!, height: actualHeight! }
      : { width, height };
  }, DEFAULT_SIZE);
  await t.page.waitForFunction(
    ({ width, height }) => innerWidth === width && innerHeight === height,
    size,
  );
}

export const startButton = (t: TutorApp) => t.page.getByRole('button', { name: 'Почати урок' });
export const nextButton = (t: TutorApp) =>
  t.page.getByRole('button', { name: 'Далі', exact: true });
export const stopButton = (t: TutorApp) =>
  t.page.getByRole('button', { name: 'Стоп', exact: true });
export const answerFrames = (t: TutorApp) => t.page.locator('[data-answer-frame-id]');
export const answerFrame = (t: TutorApp, id: string) =>
  t.page.locator(`[data-answer-frame-id="${id}"]`);
export const verdict = (t: TutorApp, frameId: string) =>
  t.page.locator(`[data-verdict-frame-id="${frameId}"]`);
export const chatLog = (t: TutorApp) => t.page.getByRole('log');

export async function ask(t: TutorApp, question: string): Promise<void> {
  const input = t.page.getByRole('textbox', { name: 'Повідомлення' });
  await input.fill(question);
  await input.press('Enter');
}

export const chatText = (t: TutorApp) => chatLog(t).innerText();

export const frameIds = (t: TutorApp): Promise<string[]> =>
  answerFrames(t).evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute('data-answer-frame-id')!),
  );

/** Waits for an answer frame that was not there before and returns its id. */
export async function newFrameId(t: TutorApp, before: readonly string[] = []): Promise<string> {
  const added = await t.page.waitForFunction(
    (before) => {
      const ids = [...document.querySelectorAll('[data-answer-frame-id]')]
        .map((node) => node.getAttribute('data-answer-frame-id')!)
        .filter((id) => !before.includes(id));
      return ids.length === 1 ? ids[0] : null;
    },
    before,
    { timeout: 20_000 },
  );
  return (await added.jsonValue())!;
}

/** A pen stroke across the free area of an answer frame, with the tool that is already chosen. */
export async function drawStroke(t: TutorApp, frameId: string): Promise<void> {
  const box = (await answerFrame(t, frameId).boundingBox())!;
  const at = (x: number, y: number) => [box.x + box.width * x, box.y + box.height * y] as const;
  await t.page.mouse.move(...at(0.3, 0.4));
  await t.page.mouse.down();
  await t.page.mouse.move(...at(0.45, 0.6), { steps: 6 });
  await t.page.mouse.move(...at(0.6, 0.45), { steps: 6 });
  await t.page.mouse.up();
}

/** True when the whole element is inside the window (not only attached to the page). */
export const inWindow = async (t: TutorApp, selector: string): Promise<boolean> =>
  t.page.locator(selector).evaluate((node) => {
    const r = node.getBoundingClientRect();
    return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
  });
