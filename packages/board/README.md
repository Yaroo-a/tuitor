# @tutor/board

Дошка ШІ-тютора: `<Board/>` на `@excalidraw/excalidraw` 0.18.1 (MIT, точний пін) + шар тютора +
додаток пера + фасад `BoardApi` за контрактом (`packages/contracts/src/board.ts`). Рішення й
обмеження — `docs/adr/0005-board-engine.md` (розділ «Excalidraw») і `docs/adr/0001-pen.md`.

## Як влаштовано

- `src/tutor/document.ts` — документ тютора: контрактні `BoardElement` (джерело правди). Excalidraw-
  елементи **виводяться** з нього: `scene.ts` (чиста функція: виміри → `layout.ts` → скелети),
  `controller.ts` (`convertToExcalidrawElements` → `updateScene` з `captureUpdate: NEVER`).
  Кожен елемент тютора `locked: true`, `customData = { author: "tutor", boardId, part }`.
- `src/tutor/guard.ts` — guard порівнює **семантичні** поля (тип, геометрія, вміст, стиль, фрейм,
  locked/deleted, автор), а не `version`: Excalidraw підіймає версії з безпечних причин
  (перерахунок тексту після шрифту тощо). Відновлює елементи тютора після «Розблокувати все»,
  «Очистити полотно», чужого `updateScene`; знімає підроблений `author: "tutor"` зі вставок.
- `src/pen/` — додаток до freedraw (`addon.ts`, `samples.ts`, `config.ts`): coalesced-семпли з
  `pointermove` (без дублювання через `pointerrawupdate`), злиття точок ближче 1 CSS px (з
  урахуванням зуму), фільтр чужих вказівників під час штриха, клампінг тиску в `[0, 1]`,
  заповнення нульового тиску на старті, утримання останнього реального тиску на провалах `0`
  посеред штриха й заміна хвостового `0` на `pointerup`, промоція штриха пера зі стартом `0.5`
  при появі реального тиску та відкат до `simulatePressure: true` для суцільних `0` / `0.5` / `1`.
  Параметри згладжування `perfect-freehand` з ADR 0001 **зашиті** в Excalidraw 0.18.1
  (`size = strokeWidth × 4.25`, `thinning = 0.6`, `streamline = 0.5`, `smoothing = 0.5`,
  `easing = easeOutSine`, `pressureScale = 1`); без патчу `node_modules` вони не змінюються —
  таблиця й константи зафіксовані в `src/pen/config.ts`.
- `src/api.ts` — `createBoardApi(engine): BoardApi`: zod-валідація входу/виходу на межі, помилки
  `BoardApiError` з `code` (`invalid_input`, `unsupported_primitive`, `not_found`, `kind_mismatch`,
  `conflict`, `not_ready`, `render_failed`). Зараз рендеряться `frame`, `text` (+ `latex` через
  MathJax 4 SVG), `curve`, `diagram` (`blocks` — `src/diagram`, `mermaid` — `src/mermaid`) і фрейм відповіді;
  `series/slide/image/annotate` фасад відхиляє з `unsupported_primitive`.
- `parentId` фрейму відповіді = id фрейму тютора, біля якого він стоїть (CONTRACT-06).
- `snapshotFrame` — PNG рівно одного фрейму, світла палітра незалежно від теми, ×2.

## Збереження (BOARD-12)

```ts
const { json, revision } = handle.serialize(); // текст JSON, пишеться у файл як є
handle.markSaved(revision); // після успішного запису
await handle.restore(textFromFile); // можна одразу з onReady; BoardSaveError, якщо файл непридатний
handle.subscribeChanges(() => restartPauseTimer()); // разом із handle.hasUnsavedChanges()
```

Останнє збереження роби **до** розмонтування `<Board>` (або в cleanup `useLayoutEffect` батьківського
компонента): після нього Excalidraw порожній, тож `serialize()` і `restore()` відповідають `not_ready`,
а `hasUnsavedChanges()` — `false`. Так само `serialize()` відмовляє, доки Excalidraw стартує.

Пакет файлів не пише й таймерів не має. Формат, межі й обовʼязки хоста — ADR 0005, «BOARD-12».

## Інструменти й товщина (BOARD-20)

- Вибраний інструмент лишається після кожної фігури (`activeTool.locked`). Повтори утриманої клавіші
  (`event.repeat`) інструмента не перемикають. Зміни інструмента не з панелі пишуться в консоль рядком
  `[board] tool arrow -> freedraw (key "7")`, без вмісту дошки.
- Товщина (`src/stroke-width.ts`): перо 0,25 / 0,5 / 1, фігури вдвічі більше; кнопки Excalidraw беруть ці
  числа через патч збірки `@tutor/board/vite`. Старі штрихи свою товщину зберігають.
- Кольори (BOARD-18): шість із `src/pen-palette.json`, той самий список збірка ставить у панель замість пʼяти
  кольорів Excalidraw. `penColor` у `<Board>` — типовий колір із налаштувань, зміна діє на нові штрихи.
  `penColorOnScreen(color, theme)` дає видимий колір для зразків у налаштуваннях.
- Штрихи пера завжди без заливки: тло фігур на час пера відкладається (`src/shape-background.ts`).
- Кнопки кольорів мають назви мовою інтерфейсу (`patchColorNames`), а не hex-коди.
- Панель пера — колір, товщина, прозорість. «Тло» є в інструментів-фігур і виділеного, «Шари» — лише у
  виділеного (`data-panel`, `src/panel-kind.ts`).
- `textScale` у `<Board>`: масштаб тексту системи, якщо він збільшує сторінку (Wayland). Нові штрихи
  тоншають у стільки ж разів. Сама сторінка його дізнатися не може, тож передає хост.

## Офлайн (QUESTIONS п.19)

- Меню немає: порожній `MainMenu` змонтований лише для того, щоб Excalidraw не показав власне з
  посиланнями, кнопка схована (BOARD-29). `UIOptions` вимикає завантаження, збереження, експорт, фон і
  «Очистити полотно»; `Ctrl+Delete` і `Ctrl+Backspace` до Excalidraw не доходять.
- Бібліотека (libraries.excalidraw.com): тригер і вкладка сховані CSS, а якщо її щось відкриє,
  `<Board/>` закриває. Кнопка довідки схована; у діалозі «?» сховані зовнішні посилання.
  «Вбудувати з вебу» і «Mermaid» у додаткових інструментах сховані (`validateEmbeddable={false}`,
  `aiEnabled={false}`). Пропсів для цього в Excalidraw 0.18.1 немає — тому CSS (`src/board.css`).
- Шрифти Excalidraw кладе хост поруч з `index.html` (`fonts/…`) через Vite-плагін
  `@tutor/board/vite` (`excalidrawAssets()`), **без Xiaolai** (CJK, 13 МБ). Решта шрифтів ≈ 0.5 МБ —
  їх пропонує вибір шрифту в UI. `window.EXCALIDRAW_ASSET_PATH` — абсолютний URL каталогу сторінки
  (`src/asset-path.ts`, виконується до Excalidraw).
- Excalidraw реєструє кожен шрифт ще й з `https://esm.sh/...` як запасний `src`; запит туди не йде,
  поки локальний файл є, але CSP хоста має забороняти `http(s)` (як у `selftest/index.html`).

Підключення в хост (renderer desktop-застосунку — зона ui-pet/architect):

```ts
// vite / electron-vite config, renderer
import { excalidrawAssets } from '@tutor/board/vite';
plugins: [react(), excalidrawAssets()];

// renderer
import { Board } from '@tutor/board';
<Board onReady={({ api }) => /* api: BoardApi */ undefined} />;
```

## Перевірки

```bash
pnpm --filter @tutor/board typecheck
pnpm --filter @tutor/board lint
pnpm --filter @tutor/board test       # юніти: guard, layout, scene/MathJax, api, перо, шрифти
pnpm --filter @tutor/board selftest   # offscreen Electron, один прогін
```

`selftest` збирає `selftest/` Vite-ом і запускає Electron **лише offscreen** (`show: false`,
`webPreferences.offscreen`): вікно на робочому столі не зʼявляється, мишу людини не чіпає.
Перо — CDP `Input.dispatchMouseEvent` (`pointerType: "pen"`), правий клік і клавіші — CDP.
Перевіряє: шар тютора через `BoardApi`, типізовані помилки фасаду, тиск/coalesced/хвіст пера,
візуальні PNG-снапшоти ширини штрихів (`pen-pressure-ramp.png`: `0.1→1.0→0.1`, max/min ≥ 1.8;
`pen-mouse-constant.png`: штрих мишею, `simulatePressure`, max/min ≤ 1.3),
штрихи поверх формули → гумка → undo/redo (тютор без змін), `Ctrl+A`/`Delete`, справжнє
«Розблокувати все» з контекстного меню, меню/довідку/бібліотеку без зовнішніх посилань, знімки
фреймів, світлу/темну тему, відсутність Xiaolai і **0 мережевих запитів**. Звіт —
`selftest/dist/report/selftest.json` + PNG; `--evidence=<dir>` копіює скріншоти.
Опції: `--ozone=auto|wayland|x11` (Linux). У CI на Linux — під `xvfb-run`.
Прапорці Chromium передаються наскрізь. Гейт анімації кривої (≥ 55 fps під час штриха) діє
при GPU-композиції; при програмній (`--disable-gpu`) гейт — JS на кадр p95 ≤ 8 мс, fps лише
звітується (ADR 0005, «BOARD-05»). Якщо самотест висне без жодного кадру (пісочниця агента не
дає стартувати GPU-процесу) — `node selftest/run.mjs --in-process-gpu`.
Також перевіряє 0 CSP-порушень (спроби завантажити віддалений шрифт, `eval`), а не лише
0 запитів.

Якщо Electron не розпакувався при `pnpm install` (pnpm блокує postinstall):
`node packages/board/node_modules/electron/install.js`.

**Оновлення Excalidraw** — лише вручну, точним піном, без авто-мерджу: додаток пера і guard
тримаються на внутрішніх деталях; `selftest` (`pen:*`, guard, «Розблокувати все») — сторож.

## Ручна перевірка (людина)

Самотест не відкриває вікон. Подивитися дошку наживо — після інтеграції в `apps/desktop`
(`pnpm dev`) або тимчасово:

1. `cd packages/board && pnpm exec vite build --config selftest/vite.config.mjs && pnpm exec vite preview --config selftest/vite.config.mjs`
   → відкрити показану адресу в браузері (сторінка самотесту з демо-вмістом).
2. Інтерфейс українською, тема за системною. «Малювати» (P/7): штрихи мишею/тачпадом.
3. «Очищувач» (E/0) по формулі й тексту — зникає лише твоє чорнило. `Ctrl+Z`/`Ctrl+Shift+Z` —
   лише твої дії. Правий клік по порожньому → «Розблокувати все» → елементи тютора за мить знову
   заблоковані й не виділені.
4. Меню (☰): лише «Очистити полотно» і фон. «?» — список клавіш без посилань назовні.
5. Справжнє перо — чекліст `docs/adr/0001-pen.md` («Чекліст, коли прийде планшет»).
