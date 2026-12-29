# 0005. Рушій дошки: Excalidraw + шар тютора

- Статус: запропоновано
- Задачі: SPIKE-04 (власний рушій — дослідження), SPIKE-05 (Excalidraw — основа)
- Дата: 2026-12-21

> **Підсумок.** Основа дошки — `@excalidraw/excalidraw` 0.18.1 (MIT) з шаром тютора поверх
> (розділ «Excalidraw (SPIKE-05)» і «Рішення» нижче). Власний рушій зі SPIKE-04 — дослідження:
> він показав, що вимоги здійсненні на MIT/Apache-стеку, і дав готові частини (MathJax SVG,
> каталог кривих, детекцію пера, offscreen-самотест), але основою не стає — людина хоче дизайн
> і функціонал дошки як в Excalidraw 1 в 1 (QUESTIONS п.17, ревізія). Розділи «Контекст» …
> «Варіанти» описують SPIKE-04 і лишаються як історія виміру.

## Контекст

tldraw відпав через ліцензію (ADR 0001, QUESTIONS п.17): production-ключ не працює з
`file://`, без ключа є телеметрія з локальним шляхом. Людина вирішила будувати власну дошку:
React/SVG для елементів тютора, Canvas2D/Konva + perfect-freehand для пера. Спайк мав
перевірити, що такий рушій тягне вимоги SPEC «Дошка: примітиви і layout-рушій» і «Практика і
перевірка»: тиск пера, KaTeX і криву з анімацією зсуву, знімок одного фрейму в PNG, захист
елементів тютора від гумки й undo студента. Документ дошки сумісний з контрактом ADR 0004.

Стенд: Electron 45.8.2 (Chromium 156.0.8078.159, Node 24.24), Arch + Hyprland 0.57.2,
Intel UHD. Спайк — `spikes/board/` (інструкція в `spikes/board/README.md`).

## Бібліотеки (версії й ліцензії звірені з npm registry, `npm view <pkg> version license`)

| Пакет                       | Версія  | Ліцензія   | Роль                                                                                                                |
| --------------------------- | ------- | ---------- | ------------------------------------------------------------------------------------------------------------------- |
| `perfect-freehand`          | 1.2.3   | MIT        | контур штриха з тиску                                                                                               |
| `katex`                     | 0.19.1  | MIT        | формули на екрані (HTML + woff2-шрифти)                                                                             |
| `@mathjax/src`              | 4.1.3   | Apache-2.0 | TeX → SVG (гліфи як `<path>`) для знімка                                                                            |
| `@mathjax/mathjax-tex-font` | 4.1.3   | Apache-2.0 | статичні дані TeX-шрифту для SVG (без динамічного довантаження)                                                     |
| `react`, `react-dom`        | 19.3.1  | MIT        | шар тютора (SVG/HTML)                                                                                               |
| `zod`                       | 4.6.7   | MIT        | ті самі схеми контракту, що й у `@tutor/contracts`                                                                  |
| транзитивні `@mathjax/src`  | —       | Apache-2.0 | `speech-rule-engine` 5.0.0-rc.4, `mj-context-menu` 1.0.0, `mhchemparser` 4.2.1, `@mathjax/mathjax-newcm-font` 4.1.3 |
| `konva` (не взято)          | 10.14.0 | MIT        | не знадобився: чистого Canvas2D досить                                                                              |
| `mathjax-full` (не взято)   | 3.2.2   | Apache-2.0 | deprecated на npm («Version 4 replaces this package with … @mathjax/src»)                                           |

Dev: `electron` 45.8.2, `vite` 8.4.4, `@vitejs/plugin-react` 6.3.1, `vitest` 5.1.2,
`typescript` 6.0.3 (усі MIT / Apache-2.0).

## Як побудовано спайк

- **Документ** (`src/model/document.ts`): два шари. Шар тютора — контрактні `BoardElement`
  (`id`, `author: "tutor"`, `parentId`, `primitive`), створюються лише методами у формі
  `BoardApi` (`add`/`update`/`annotate`), вхід парситься `boardApiSchemas` з
  `packages/contracts/src/board.ts` (імпорт реального файлу, zod — копія спайка через alias).
  Шар студента — штрихи `{id, author: "student", input, simulatePressure, width, points[x,y,p]}`.
  Історія undo/redo містить лише операції студента (`add`, `erase`); гумка шукає влучання лише
  серед штрихів. Елементів тютора немає в жодному з цих шляхів — захист за побудовою.
- **Перо** (`src/pen/input.ts`, `src/InkLayer.tsx`): Pointer Events на верхньому canvas,
  `getCoalescedEvents()` у кожному `pointermove`, `setPointerCapture`, `pointerrawupdate` лише
  рахується. Два Canvas2D-шари (готові штрихи / живий штрих), backing store = CSS px ×
  `devicePixelRatio`, перебудова при зміні DPR (`matchMedia('(resolution: …dppx)')`).
- **Шар тютора**: SVG (рамки фреймів, осі, крива) + HTML для KaTeX. Анімація зсуву — rAF,
  `setAttribute('d', …)` без React-рендеру на кадр.
- **Знімок фрейму** (`src/snapshot/`): з документа будується окремий SVG рівно одного фрейму
  (його вміст + штрихи всередині, обрізані `clipPath`, у фіксованій світлій палітрі), далі
  `<img>` → Canvas2D (×2) → PNG → `FrameSnapshot` з контракту (`safeParse` проходить).
- **Мережа**: CSP `default-src 'self'; connect-src 'none'; font-src 'self' data:`; шрифти KaTeX
  локальні (vite-ассети), для знімка — вбудовані як `data:` woff2. Самотест слухає
  `webRequest.onBeforeRequest`: жодного запиту поза `file:`/`data:`/`blob:`.

## Виміри

Автотест — `pnpm selftest` (Wayland native) і `node run.mjs --self-test --ozone=x11` (XWayland):
offscreen-вікно (`show:false`, `webPreferences.offscreen`, 60 fps), перо — CDP
`Input.dispatchMouseEvent` з `pointerType: "pen"`, миша — `webContents.sendInputEvent`.
Обидва прогони 24/24 зелені; звіти — `spikes/board/evidence/selftest-wayland-{auto,x11}.json`.
Юніт-тести спайка: 30/30 (`pnpm test`).

| Критерій / вимір                                                | Wayland native                                       | XWayland              |
| --------------------------------------------------------------- | ---------------------------------------------------- | --------------------- |
| Перо, тиск 0.1→1.0: тип і тиск у точках штриха                  | `pen`, 30 різних значень 0.10…1.00, `simulate=false` | те саме               |
| Coalesced: 60 інжектованих семплів пачками по 4 / ~16 мс        | 31 `pointermove`, 59 coalesced, 60 точок у штриху    | 26 / 59 / 60          |
| `pointerrawupdate`                                              | доходить (33 події)                                  | доходить              |
| Перо з `pressure=0` на `pointerdown` і першому move             | лишається `pen`, перша точка отримує 0.34            | те саме               |
| Перо зі сталим 0.5 (немає даних тиску)                          | розпізнано `constant-0.5` → симуляція                | те саме               |
| Миша (0.5 при натиску)                                          | `mouse`, `not-a-pen` → симуляція                     | те саме               |
| Миша рухається й клікає посеред штриха пера                     | штрих цілий (40/40 точок), 2 move і 1 down відкинуто | те саме               |
| Гумка по всій дошці + undo всього                               | стерто 5/5 штрихів, елементи тютора без змін         | те саме               |
| Анімація кривої сама                                            | 60.0 fps, p95 16.8 мс, 0 кадрів > 20 мс              | 60.0 fps, 0 > 20 мс¹  |
| Анімація кривої **під час** штриха пером (240 точок, 1.3 с)     | 60.0 fps, p95 16.7 мс, max 16.8 мс                   | 60.0 fps, max 16.8 мс |
| Перемальовка живого штриха (perfect-freehand + Path2D), на кадр | p50 0.3 мс, p95 0.5 мс                               | p95 0.6 мс            |
| Зміна DPR на льоту (zoom 1.7 як замінник Wayland 1.7)           | canvas 1.70 px/CSS px, перемальовано                 | те саме               |
| Старт до готовності рендерера                                   | ~0.7 с                                               | ~3.3 с                |
| Мережеві запити                                                 | 0                                                    | 0                     |

¹ У попередньому прогоні XWayland один кадр 33 мс (57.9 fps); повтор — рівні 60 fps. Шум
offscreen-таймера, не рушія.

Довідково, perfect-freehand у Node на штрих (5 повторів розігріву, середнє з 20): 100 точок
0.28 мс, 500 — 0.33 мс, 2000 — 0.92 мс, 5000 — 2.4 мс. Живий штрих перераховується цілком щокадру,
тож до ~2000 точок запас великий; довші штрихи — кешувати завершену частину.

### KaTeX у PNG: `<foreignObject>` vs MathJax SVG

Фрейм «Крок 2» (формула + крива), 560×346 CSS px → PNG 1120×692 (×2), медіана з 3 прогонів:

| Шлях                                              | Растеризується          | Час знімка (Wayland / X11) | SVG перед растром | Примітки                                                              |
| ------------------------------------------------- | ----------------------- | -------------------------- | ----------------- | --------------------------------------------------------------------- |
| MathJax 4 → SVG `<path>`, `blob:` або `data:` URL | так                     | 25 / 25 мс                 | 9 КБ              | шрифтів немає взагалі; вигляд = TeX                                   |
| KaTeX у `<foreignObject>`, `data:` URL            | так                     | 39 / 27 мс                 | 365 КБ            | шрифти вбудовано (20 woff2 ≈ 296 КБ → base64)                         |
| KaTeX у `<foreignObject>`, `blob:` URL            | **ні**                  | —                          | —                 | `toBlob`: «Tainted canvases may not be exported»                      |
| KaTeX у `<foreignObject>` без вбудованих шрифтів  | так, але не тим шрифтом | 24 / 21 мс                 | 24 КБ             | системний serif; 0.44 % пікселів відрізняються від версії зі шрифтами |

Обидва шляхи дають формулу й криву в PNG (частка «чорнила» в області формули 1.9 %, кривої
3.3 %, однаково). Зразки: `spikes/board/evidence/snapshot-step-{mathjax,foreignObject}.png`,
знімок фрейму відповіді зі штрихом — `snapshot-answer-mathjax.png`, скріншоти дошки —
`board-{light,dark}.png`.

**Обрано MathJax SVG для знімка**, KaTeX — для екрана:

- `foreignObject` крихкий: псує canvas при `blob:` URL; залежить від того, що Chromium
  дочекається data:-шрифтів до `decode()` (зараз так, але це не гарантована поведінка);
  тягне 365 КБ CSS/шрифтів у кожен знімок; HTML треба серіалізувати як XHTML.
- MathJax SVG — самодостатні `<path>`, не залежить від шрифтів, URL-схеми і taint-правил,
  те саме працює в Node (тест `math.test.ts`).
- Ціна: формула в знімку виглядає як TeX (MathJax), а на екрані — KaTeX; метрики трохи
  різні. Якщо розбіжність заважатиме, MathJax SVG можна показувати й на екрані (вмикається
  `?math=mathjax`) і прибрати KaTeX. Рішення про шрифт на екрані — за BOARD-03.
- Розмір: бандл рендерера спайка 3.8 МБ (MathJax + вбудовані шрифти KaTeX для порівняння);
  без `foreignObject`-шляху вбудовані шрифти не потрібні.

## Варіанти

1. **Власний рушій: React/SVG (тютор) + Canvas2D + perfect-freehand (перо) + MathJax SVG
   (знімок).** Плюси: ліцензії MIT/Apache, без мережі й телеметрії, повний контроль над
   детекцією пера й palm rejection, документ збігається з контрактом. Мінуси: шари, undo,
   гумку, серіалізацію, layout, зум/скрол пишемо самі.
2. **Те саме, але Konva для пера.** Konva (MIT) дає сцену, hit-test і кешування, але штрих
   однаково малює perfect-freehand, а для двох шарів (готове/живе) і гумки за відстанню до
   полілінії Canvas2D вистачає. Зайва залежність.
3. **KaTeX у `<foreignObject>` для знімка.** Працює лише через `data:` URL і з вбудованими
   шрифтами — див. таблицю; відкинуто як крихкий.

## Вердикт SPIKE-04 (дослідження)

**Власний рушій здійсненний** (варіант 1): усі критерії SPIKE-04 зелені на Wayland і XWayland.
Але це вердикт про здійсненність, **не** вибір основи: основа — Excalidraw (розділ нижче).
Зі SPIKE-04 у продукт ідуть не рушій, а перевірені частини й правила:

- Перо: Pointer Events + `getCoalescedEvents()`, захоплення вказівника, що почав штрих;
  події інших вказівників під час штриха відкидаються. Перо — це `pointerType: "pen"` навіть
  із тиском 0 на `pointerdown`; штрих лише з 0 або сталим 0.5 — без даних тиску → симуляція.
- Знімок фрейму — у фіксованій світлій палітрі ×2, формули в знімку — MathJax 4 SVG.
- Історія undo/redo і гумка — лише студентські.
- Прапорець X11 — налаштування конфігу (`ozonePlatform`), `appendSwitch` до `ready`;
  за замовчуванням `auto` (Wayland native у Wayland-сесії).

## Excalidraw (SPIKE-05)

Спайк — `spikes/board/excalidraw/` (інструкція в `README.md` там же), той самий стенд:
Electron 45.8.2 (Chromium 156.0.8078.159), Arch + Hyprland 0.57.2, Intel UHD.

### Версія і ліцензія

| Пакет                        | Версія | Ліцензія   | Примітка                                                                                                             |
| ---------------------------- | ------ | ---------- | -------------------------------------------------------------------------------------------------------------------- |
| `@excalidraw/excalidraw`     | 0.18.1 | MIT        | `latest` у npm (0.18.1 від 2026-04-20; `next` — снапшоти 0.18.0-…); peer `react ^17–^19`                             |
| транзитивні (усі)            | —      | MIT        | `perfect-freehand` 1.2.0, `roughjs`, `jotai`, `@radix-ui/*`, `@excalidraw/mermaid-to-excalidraw` 2.2.2, `mermaid` 11 |
| `@mathjax/src`, `…-tex-font` | 4.1.3  | Apache-2.0 | з SPIKE-04, без змін                                                                                                 |
| `react`, `react-dom`         | 19.3.1 | MIT        | `@radix-ui/*` 1.0.x пишуть peer `react ^16.8–^18` — лише попередження pnpm, працює                                   |

Звірено: `npm view @excalidraw/excalidraw version license dist-tags peerDependencies`, API — за
типами `dist/types` і кодом `dist/dev` пакета (не з памʼяті).

### Як побудовано

- **Шар тютора** (`src/tutor/layer.ts`): документ тютора — контрактні `BoardElement`
  (`TutorLayer.add` парсить `boardApiSchemas.add.input`). Excalidraw-елементи **виводяться** з
  нього: layout (чиста функція) → `ExcalidrawElementSkeleton` → `convertToExcalidrawElements(…,
{ regenerateIds: false })`. Кожен елемент `locked: true`, `customData = { author: "tutor",
boardId, part }`. У сцену — `updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER })`
  (не потрапляє в undo студента), формули — `addFiles`.
- **Захист.** Три рівні: `locked` (не виділяється, `Ctrl+A`/`Delete` не бере; гумка
  `handleEraser` пропускає locked); `captureUpdate: NEVER` (поза історією); `guardTutor` в
  `onChange` — якщо елемент тютора зник/видалений/розблокований/змінив версію, повертає
  канонічну копію з `NEVER` (закриває «Розблокувати все» з контекстного меню, чужий
  `updateScene`, вставку з підробленим `customData.author`).
- **Анімація зсуву кривої**: (а) «сцена» — кожен кадр `newElementWith(line, { points })` +
  `updateScene(NEVER)`; (б) «оверлей» — лінія прозора, SVG-шлях над canvas стежить за
  `scrollX/scrollY/zoom`, у сцену пишеться лише кінцевий стан.
- **Знімок фрейму**: `exportToBlob({ elements: фрейм + діти за frameId + чорнило, що перетинає
фрейм, exportingFrame: frame, exportPadding: 0, appState: { exportWithDarkMode: false,
viewBackgroundColor: "#ffffff" }, getDimensions: ×2 })` → base64 → `FrameSnapshot.safeParse`.
- **Перо**: власний freedraw Excalidraw + додаток `src/pen.ts` (нижче).
- **Офлайн**: шрифти пакета копіюються в `dist/fonts/`, `window.EXCALIDRAW_ASSET_PATH` —
  абсолютний `file://…/dist/`; CSP без жодного `http(s)`.

### Виміри

`pnpm selftest` (Wayland native) і `node run.mjs --self-test --ozone=x11` (XWayland): offscreen
(`show:false`, `webPreferences.offscreen`, 60 fps), перо — CDP `Input.dispatchMouseEvent`
(`pointerType: "pen"`), миша — `sendInputEvent`, клавіші — CDP `Input.dispatchKeyEvent`.
Wayland: **34/34**; XWayland: 30/34 (усі 4 провали — fps, див. нижче). Звіти —
`spikes/board/excalidraw/evidence/selftest-wayland-{auto,x11}.json`. Юніт-тести спайка 14/14.

| Критерій / вимір                                                                | Wayland native                                     | XWayland     |
| ------------------------------------------------------------------------------- | -------------------------------------------------- | ------------ |
| Елементи тютора з коду: фрейм, формула (image), крива (line), фрейм відповіді   | 7 елементів, усі `locked`                          | те саме      |
| `Ctrl+A`, `Delete` → лише чорнило; `Ctrl+Z` повертає                            | так                                                | так          |
| Гумка рядами по всій дошці (9 штрихів, у т.ч. поверх фреймів)                   | стерто 9/9, тютор без змін                         | те саме      |
| Елемент тютора, доданий **посеред** сесії; 40× `Ctrl+Z`, 40× `Ctrl+Shift+Z`     | штрихів 0, тютор (8 ел.) без змін                  | те саме      |
| «Розблокувати все + видалити» через `updateScene(IMMEDIATELY)`; потім undo/redo | guard відновив 8/8, undo/redo не повертає атаку    | те саме      |
| Тиск пера (60 семплів 0.1→1.0)                                                  | `simulatePressure=false`, 15 різних значень        | те саме      |
| Точок у штриху з 60 семплів: Excalidraw сам / з додатком                        | **17** / **61**, 0 відкатів назад                  | 11 / 61      |
| Перо з 0 на `pointerdown`                                                       | не симуляція; сам — перший тиск 0, з додатком 0.34 | те саме      |
| Перо зі сталим 0.5; миша                                                        | `simulatePressure=true` обидва                     | те саме      |
| Миша рухається й клікає посеред штриха пера: сам / з додатком                   | штрих «стрибає» до миші / цілий, 4 події відкинуто | те саме      |
| Анімація кривої «сцена», сама / **під час** штриха (240 точок)                  | 60 / 60 fps, 0 кадрів > 20 мс                      | 46 / 23 fps  |
| Анімація «оверлей», сама / під час штриха                                       | 60 / 60 fps                                        | 31 / 17 fps  |
| Робота в rAF-колбеках на кадр (рендер Excalidraw + анімація), p95               | 0.5 мс; long tasks 0                               | 0.9–1.2 мс   |
| `updateScene` одного кадру кривої, p50 / p95                                    | 0.1 / 0.3 мс                                       | 0.1 / 0.2 мс |
| Знімок фрейму «Крок 2» 560×417 → PNG 1120×834, `FrameSnapshot` валідний         | 40–60 мс; формула 10 %, крива 1.8 % «чорнила»      | 29–51 мс     |
| Знімок фрейму відповіді зі штрихами                                             | 37–54 мс, чорнило 4.3 %                            | те саме      |
| Знімок у темній темі = світлий                                                  | так (однакова частка пікселів)                     | так          |
| Зміна DPR на льоту (zoom 1.7)                                                   | canvas 1.70 px/CSS px                              | те саме      |
| UI `langCode="uk-UA"`                                                           | «Виділення — V або 1», «Рука (інструмент …)»       | те саме      |
| Старт до готовності                                                             | 0.8 с                                              | 3.2 с        |
| Мережеві запити (`webRequest.onBeforeRequest`)                                  | **0**                                              | 0            |

**XWayland fps.** Під час провалів робота головного потоку в rAF ≤ 1.2 мс на кадр, long tasks
майже 0 — кадри губляться не в JS, а в композиторі/копіюванні offscreen-кадру під X11
(Excalidraw перемальовує canvas на все вікно; SPIKE-04 мав малий canvas і 60 fps). Чи є це у
**видимому** вікні XWayland — перевірити людині (README спайка, п.4). Wayland native — режим
за замовчуванням (ADR 0001), там 60 fps.

Скріншоти: `spikes/board/excalidraw/evidence/board-{light,dark}.png` (фрейм тютора з
формулою й кривою, фрейм «Твоя відповідь» зі штрихом пера), знімки фреймів —
`snapshot-{step,answer}.png`.

### Що Excalidraw робить сам, а що додаємо (перенесене зі SPIKE-04)

| Вимога зі SPIKE-04                              | Excalidraw 0.18.1 сам                                                                                         | Що робимо                                                                                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Pointer Events, pointer capture                 | так (`setPointerCapture` на canvas)                                                                           | —                                                                                                                                |
| Coalesced events                                | **ні**; `pointermove` через `throttleRAF` без trailing — лише **перший** move кадру                           | додаток: capture-слухач на `window` забирає move-и свого вказівника, усі coalesced-семпли → `mutateElement(appState.newElement)` |
| Тиск 0 на `pointerdown` = перо                  | так (`simulatePressure = pressure === 0.5`), але перша точка лишається з тиском 0                             | додаток заповнює початкові нулі першим реальним значенням                                                                        |
| Стала 0.5 → симуляція                           | так                                                                                                           | —                                                                                                                                |
| Миша посеред штриха не рве                      | **ні** (немає фільтра `pointerId`)                                                                            | додаток: чужі `pointerdown/move/up` під час штриха — `stopImmediatePropagation`                                                  |
| Кінець штриха                                   | `pointerup` додає точку з тиском події (у пера 0 → тонкий хвіст)                                              | лишили; вирішувати в BOARD-01 (див. обмеження)                                                                                   |
| Перебудова canvas при зміні DPR                 | так                                                                                                           | —                                                                                                                                |
| Шари tutor/student, гумка/undo лише студента    | частково: `locked` + `captureUpdate: NEVER`                                                                   | `customData.author`, `guardTutor`                                                                                                |
| Формули в PNG (MathJax 4 SVG)                   | SVG-файли як `image` рендеряться і на екрані, і в `exportToBlob`                                              | `src/tutor/math.ts` зі SPIKE-04 (колір замість `currentColor`)                                                                   |
| Каталог кривих, easing зсуву, layout згори вниз | —                                                                                                             | `curves.ts`, `shiftAt`, `layout.ts` зі SPIKE-04                                                                                  |
| Знімок у світлій палітрі ×2 → `FrameSnapshot`   | `exportToBlob` + `exportingFrame` (обрізає по фрейму)                                                         | `exportWithDarkMode: false`; масштаб — лише через `getDimensions`                                                                |
| Offscreen-самотест (CDP-перо, fps, 0 мережі)    | —                                                                                                             | `main.cjs` зі SPIKE-04, розширений                                                                                               |
| Параметри perfect-freehand з ADR 0001           | **зашиті**: `size = strokeWidth·4.25, thinning .6, smoothing .5, streamline .5`, easeOutSine, без ×1.25 тиску | без патча пакета не змінити; приймаємо вигляд Excalidraw («1 в 1»)                                                               |

Додаток пера тримається на внутрішніх деталях (мутабельний `appState.newElement`,
`mutateElement` перемальовує його). Версію пінимо точно, `pen:*`-перевірки самотесту — сторож
оновлень. Чистіший шлях — PR в Excalidraw (coalesced + фільтр `pointerId`).

### Мапінг на контракт примітивів (`packages/contracts/src/board.ts`)

Один контрактний `BoardElement` → кілька Excalidraw-елементів з тим самим
`customData.boardId`; id Excalidraw = id контракту (`t2`) або з суфіксом (`t2-curve`) —
обидва проходять `BoardElementId`. Координат від моделі немає: усе з layout.

| Примітив                       | Excalidraw                                                                                                                                          | Перевірено                |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `frame`                        | `frame` (`name` = заголовок), діти через `frameId`                                                                                                  | так                       |
| `text` + `latex`               | MathJax SVG → `BinaryFileData` (`image/svg+xml`) + `image`                                                                                          | так                       |
| `text`                         | `text`                                                                                                                                              | так (підписи осей)        |
| `curve` + `shift`              | `line` (осі), `line` (крива), `text` (підписи); зсув — заміна `points`                                                                              | так                       |
| `series`                       | те саме, що крива; числа — через IPC від data-ingest                                                                                                | ні                        |
| `slide`                        | `image` з PNG сторінки (data-ingest / `get_slide_image`), анотації поверх                                                                           | ні                        |
| `image`                        | `image` (файл Wikimedia від data-ingest)                                                                                                            | ні                        |
| `diagram` `blocks`             | `rectangle` з `label` + `arrow` зі `start/end`-привʼязкою — `convertToExcalidrawElements` уміє сам                                                  | ні                        |
| `diagram` `mermaid`            | одне SVG-`image` (QUESTIONS п.13); є й `@excalidraw/mermaid-to-excalidraw` (у залежностях)                                                          | ні                        |
| `annotate` `arrow`/`highlight` | `arrow` з привʼязкою до цілі / напівпрозорий `rectangle` навколо bbox цілі; `label` — bound text                                                    | ні                        |
| `answer`                       | `frame` «Твоя відповідь» (locked); віджети (число/напрям/вибір/впевненість) — React-оверлей за `sceneCoordsToViewportCoords`, як SVG-оверлей кривої | рамка — так, віджети — ні |
| чорнило студента               | `freedraw` (без `customData.author` = студент)                                                                                                      | так                       |

Серіалізація: зберігати контрактний документ тютора + студентські елементи
(`serializeAsJSON` лише для них); при відновленні — перебудувати тютора з документа й злити.

**`parentId` фрейму відповіді (питання до CONTRACT).** Excalidraw не має вкладених фреймів, тож
фрейм відповіді — окремий верхньорівневий `frame`, а звʼязок «біля якого фрейму» потрібен
layout-у й знімку. Пропозиція: `parentId` фрейму відповіді = id фрейму тютора, до якого він
належить (так, як його й передають у `add({ frameId, element: answer })`), і виправити коментар
у `BoardElement`. Це логічний звʼязок, не вкладення; окрема мапа (`answerNextTo` у SPIKE-04) і
нове поле не потрібні. Спайк так і робить.

### Офлайн, телеметрія, розмір, мова, теми

- **Ассети.** Шрифти лежать у пакеті (`dist/prod/fonts`), копіюються в збірку. Excalidraw
  резолвить відносний `EXCALIDRAW_ASSET_PATH` від `location.origin`, а під `file://` це рядок
  `"null"` — тому шлях абсолютний (`new URL('./', location.href)`). Кожен `FontFace`
  реєструється з двома `src`: локальний і `https://esm.sh/@excalidraw/excalidraw@0.18.1/…`.
  Chromium звітує CSP-порушення для другого `src` уже при `document.fonts.add` (231 повідомлення
  на старті; перевірено пробою: шрифт із двома `src` завантажився з локального, порушення 1),
  але запит не йде — `webRequest` бачить 0. У продукті: CSP без `http(s)` + блок `webRequest`
  поза `file:/app:` як другий рубіж; власний протокол (`app://`) прибере й проблему `"null"`.
- **Телеметрія.** `trackEvent` шле лише через `window.sa_event` (Simple Analytics), якого ми не
  завантажуємо; `VITE_APP_ENABLE_TRACKING` вшитий у збірку пакета, але без `sa_event` — no-op.
  Мережевих запитів 0. Посилання назовні в UI: «Бібліотека» → `libraries.excalidraw.com`,
  посилання в меню/довідці — у продукті `setWindowOpenHandler` → deny/зовнішній браузер, а
  бібліотеку й меню прибрати через `UIOptions`/власний `MainMenu`. `aiEnabled={false}`,
  `validateEmbeddable={false}`, без `onExportToBackend` (excalidraw.com).
- **Розмір.** Збірка спайка 24 МБ: JS 11 МБ (стартовий `index.js` 4.2 МБ / 1.47 МБ gzip —
  Excalidraw + React + MathJax; решта — ліниві чанки mermaid, локалі, `subset-worker`), шрифти
  13.6 МБ, з них **Xiaolai (CJK) 13 МБ** — його можна не класти (CJK-текст тоді впаде на
  системний шрифт). Для десктопу прийнятно.
- **Мова.** `langCode="uk-UA"` є (`locales/uk-UA`), UI українською («Виділення — V або 1»,
  «Малювати», «Очищувач», «Розблокувати все», «Бібліотека»). Підказки на полотні теж.
- **Теми.** Проп `theme` (`light`/`dark`) — з `prefers-color-scheme`. Темна тема інвертує
  canvas (`invert(93%) hue-rotate(180deg)`), зокрема SVG-формули — вони стають світлими. Знімок
  завжди світлий (`exportWithDarkMode: false`).

### Обмеження Excalidraw і як обходимо

1. Немає coalesced events, `pointermove` — перший у кадрі (≤ 60 точок/с) → додаток пера.
2. Немає фільтра `pointerId`: миша/тачпад посеред штриха псує штрих → додаток пера.
3. Тиск 0 на першій точці і на `pointerup` → додаток лікує початок; хвіст лишається (видно
   як звуження в кінці, так само, як у самого Excalidraw).
4. Параметри perfect-freehand зашиті (ADR 0001 не застосувати) → приймаємо, або патч/PR.
5. «Розблокувати все» в контекстному меню розблоковує й тютора → `guardTutor` відновлює.
   У `handleEraser` locked-елемент робить `return` з обробки точки (не `continue`) — чорнило
   прямо поверх елемента тютора в тій самій точці може не стертися з першого проходу; у тесті
   гумка стерла 9/9, але BOARD-01 варто перевірити штрих поверх формули.
6. `convertToExcalidrawElements` трактує `x: 0`/`y: 0` фрейму як «не задано» (`frame?.x || minX`)
   → layout починається з (40, 40).
7. `exportToBlob` ігнорує `appState.exportScale` → масштаб через `getDimensions`.
8. Немає вкладених фреймів → фрейм відповіді верхньорівневий (див. `parentId`).
9. Віджети фрейму відповіді — не елементи Excalidraw: React-оверлей, що стежить за
   `scrollX/scrollY/zoom` (`onScrollChange`), з власним hit-test.
10. XWayland offscreen: 23–46 fps (див. вище) — перевірити у видимому вікні.

## Варіанти основи

1. **Excalidraw 0.18.1 + шар тютора + додаток пера.** Плюси: дизайн і функціонал, які хоче
   людина, «з коробки» (фігури, стрілки, виділення, зум, панелі, теми, uk-UA, undo, експорт);
   MIT; 0 мережі; усі критерії SPIKE-05 на Wayland зелені. Мінуси: додаток пера й guard на
   внутрішніх деталях, зашиті параметри пера, 4.2 МБ стартового JS.
2. **Власний рушій (SPIKE-04).** Повний контроль над пером, менший бандл, але інструменти,
   виділення, фігури, стрілки, панелі, зум/скрол, теми й локалізацію довелося б писати самим,
   щоб наблизитись до Excalidraw. Відкинуто рішенням людини (QUESTIONS п.17).
3. **tldraw.** Відпав через ліцензію (ADR 0001).

## Рішення

**Вердикт: go для Excalidraw (варіант 1).** Основа дошки — `@excalidraw/excalidraw` 0.18.1
(точний пін), поверх — шар тютора: контрактний документ → `convertToExcalidrawElements`,
`locked` + `customData.author = "tutor"` + `captureUpdate: NEVER` + `guardTutor`. Перо —
freedraw Excalidraw з додатком (coalesced, фільтр `pointerId`, нулі на старті). Формули —
MathJax 4 SVG як image і на екрані, і в знімку (KaTeX не потрібен). Анімація зсуву — заміна
`points` через `updateScene(NEVER)` (крива лишається справжнім елементом, знімок і guard
бачать актуальний стан; оверлей не дав виграшу). Знімок — `exportToBlob` з підмножиною й
`exportingFrame`, світла палітра, ×2. Офлайн: локальні шрифти, абсолютний
`EXCALIDRAW_ASSET_PATH`, CSP без мережі.

## Наслідки

- **BOARD-01:** `packages/board` = `<Excalidraw/>` + `TutorLayer` + `guardTutor` + додаток пера
  - `snapshotFrame` зі спайка (`spikes/board/excalidraw/src`), з тестами. Залежність
    `@excalidraw/excalidraw@0.18.1` додати в `packages/board` (`pnpm add`, точна версія). Прибрати
    зовнішні посилання з UI (бібліотека, меню), `setWindowOpenHandler` у shell (tutor-architect).
    Перевірити гумку по чорнилу поверх формули (обмеження 5).
- **BOARD-02 (layout):** чиста функція як у спайку; висота формули — з виміру MathJax SVG.
- **BOARD-03:** MathJax SVG скрізь; KaTeX не потрібен.
- **BOARD-05:** анімація — заміна `points` через `updateScene(NEVER)`, 60 fps разом із пером
  (Wayland).
- **BOARD-06:** віджети фрейму відповіді — React-оверлей над canvas за координатами сцени.
- **CONTRACT (architect):** `parentId` фрейму відповіді = фрейм тютора; виправити коментар у
  `BoardElement`. Не блокує BOARD-01.
- **SPIKE-04-код** (`spikes/board/src`) — довідка; у продукт ідуть лише `math.ts`, `curves.ts`,
  `layout.ts` і правила детекції пера.
- **qa:** offscreen-самотест (CDP-перо, клавіші, fps, 0 мережі) — основа e2e на трьох ОС.
- Не перевірено: справжнє перо (п.16), Windows/macOS, плавність у видимому вікні XWayland,
  затримка «перо → лінія» на око, примітиви `series/slide/image/diagram/annotate` і віджети
  відповіді в Excalidraw. Чекліст — README спайка і ADR 0001 «Чекліст, коли прийде планшет».

## Реалізація (BOARD-01)

`packages/board` (README там же). Що уточнено відносно спайка:

- **Guard — семантичний.** Порівнює тип, геометрію, вміст (текст, `fileId`, точки), стиль,
  `frameId`, `locked/isDeleted` і `customData.author/boardId/part`; `version`, `versionNonce`,
  `index`, `updated`, статус зображення й розмір тексту (Excalidraw перераховує його після
  завантаження шрифту) — ні. Канонічні копії — клони (Excalidraw мутує елементи на місці).
  Зміни без семантики приймаються як нова канонічна копія. Після «Розблокувати все» елементи
  тютора ще й знімаються з виділення (дія виділяє все, що розблокувала).
- **Хвіст пера** (обмеження 3) закрито: після фіналізації штриха нульовий тиск `pointerup`
  замінюється останнім реальним — слухач `pointerup`, доданий після Excalidraw-ового, у тому самому
  dispatch, до коміту історії.
- **Гумка поверх формули** (обмеження 5): `getElementsAtPosition` за замовчуванням відкидає locked,
  тож `return` у `handleEraser` не досягається — самотест стирає штрихи прямо поверх формули й
  тексту за один прохід, тютор без змін.
- **Офлайн UI** (QUESTIONS п.19): власний `MainMenu` (очистити полотно, фон), `UIOptions` без
  завантаження/збереження/експорту; тригер і вкладка бібліотеки, кнопка довідки, посилання в
  заголовку довідки, «Вбудувати з вебу» і «Mermaid» — сховані CSS (пропсів немає), вкладку
  бібліотеки `<Board/>` ще й закриває. Шрифти — Vite-плагін `@tutor/board/vite` без Xiaolai.
- **Самотест** — `pnpm --filter @tutor/board selftest` (offscreen, 33 перевірки, зокрема справжнє
  «Розблокувати все» правим кліком через CDP і 0 мережевих запитів). Для CI на Linux — `xvfb-run`.

### BOARD-05: fps анімації кривої в самотесті, шрифти esm.sh

**fps.** Ревʼю BOARD-05 бачило 24.7 fps анімації зсуву під час штриха (`--disable-gpu`).
Причина — не код дошки, а режим композиції. У пісочниці агента окремий GPU-процес Chromium не
стартує (його sandbox потребує namespace-ів, які забороняє зовнішня пісочниця): сторінка не
отримує жодного кадру rAF, самотест висне до таймауту. Тому прогін робили з `--disable-gpu`, а
це **програмна** композиція: копіювання offscreen-кадру 1280×860 у софті обмежує частоту для
будь-якого canvas на все вікно. Заміри в тих самих умовах (Wayland, offscreen, 60 Гц):

| Режим                               | `@tutor/board`, анімація під час штриха                                        | SPIKE-05 «сцена» / «оверлей», під час штриха |
| ----------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------- |
| `--disable-gpu` (софт-композиція)   | 18–20 fps; JS у rAF p95 0.6 мс, `setCurveShift` p95 0.5 мс, long tasks 0       | 16.8 / 19.3 fps; JS у rAF p95 0.5 / 0.4 мс   |
| `--in-process-gpu` (GPU-композиція) | **60 fps**, p95 кадру 16.7 мс; JS у rAF p95 0.7 мс, `setCurveShift` p95 0.7 мс | 60 / 60 fps                                  |

Робота головного потоку на кадр < 1 мс в обох режимах — оптимізувати в `setCurveShift` нічого
(вже оновлюються лише рухомі елементи, без клонування сцени; SVG-оверлей у софт-режимі теж
не дає 60). `--in-process-gpu` запускає GPU-потік у процесі браузера: композиція лишається
GPU, тож це той самий режим, у якому SPIKE-05 давав 60 fps.

Самотест визначає режим через `app.getGPUFeatureStatus().gpu_compositing`: на GPU — гейт
**≥ 55 fps**; на софт-композиції — гейт на частку дошки: JS у rAF-колбеках (включно з рендером
Excalidraw) p95 ≤ 8 мс і 0 long tasks, fps лише звітується. Для пісочниці агента —
`node selftest/run.mjs --in-process-gpu`. Прапорець лише для offscreen-самотесту, не для
застосунку.

**Шрифти esm.sh.** Обидва `src` кожного `FontFace` (див. «Ассети» вище) давали CSP-порушення
на старті (і в desktop-smoke — console error на кожне). Тепер `@tutor/board/vite` вирізає
фолбек з коду Excalidraw під час збірки і в dev-пребандлі (`optimizeDeps.rolldownOptions`):
`urls.push(new URL(…, X.ASSETS_FALLBACK_URL))` → `void 0`, рядок `https://esm.sh/` →
`tutor-offline:/`. Незнайома форма фолбеку (нова версія Excalidraw) — помилка збірки, як і
`esm.sh` у будь-якому вихідному чанку. Останнє порушення CSP на старті — проба JIT у Zod 4
(`Function('')`); пакет вмикає `z.config({ jitless: true })` (`src/csp.ts`). Самотест рахує
спроби, а не лише запити: `securitypolicyviolation` на сторінці + CSP/esm.sh у консолі — 0.

### BOARD-06: відхилення згладжування від ADR 0001, pointer capture, HTML-оверлей

**Відхилення згладжування пера від ADR 0001.** У `@excalidraw/excalidraw` 0.18.1 опції
`perfect-freehand` (`getStroke`) зашиті в `getFreeDrawSvgPath`, тож без патча `node_modules`
значення з `docs/adr/0001-pen.md` (tldraw 5.7 reference) застосувати неможливо. Зафіксовано в
`packages/board/src/pen/config.ts`:

| Параметр              | ADR 0001 (tldraw 5.7, ціль)                              | Excalidraw 0.18.1 (фактично)                          | Налаштовується |
| --------------------- | -------------------------------------------------------- | ----------------------------------------------------- | -------------- |
| `size` (перо / миша)  | `1 + strokeWidth × 1.2` / `strokeWidth`                  | `strokeWidth × 4.25` (для `strokeWidth` = 1, 2 або 4) | ні (зашито)    |
| `thinning`            | `0.62` (перо) / `0.5` (миша)                             | `0.6`                                                 | ні (зашито)    |
| `streamline`          | `0.62` (перо) / `0.64…0.74` (миша)                       | `0.5`                                                 | ні (зашито)    |
| `smoothing`           | `0.62`                                                   | `0.5`                                                 | ні (зашито)    |
| `easing`              | `t·0.65 + sin(t·π/2)·0.35` (перо) / `easeOutSine` (миша) | `easeOutSine`                                         | ні (зашито)    |
| множник тиску         | `×1.25` перед `perfect-freehand`                         | `×1` (сирі `[0, 1]`; множення насичує тиск ≥ 0.8)     | ні (зашито)    |
| `simulatePressure`    | `false` для пера, `true` для миші                        | керується додатком пера (`pen/addon.ts`)              | так            |
| coalesced-події       | `getCoalescedEvents()`                                   | додано в `pen/addon.ts`                               | так            |
| мін. відстань семплів | 1 CSS px (з урахуванням зуму)                            | `minDistanceInScene(zoom)` у `pen/addon.ts`           | так            |
| фільтр `pointerId`    | захист від миші посеред штриха                           | додано в `pen/addon.ts`                               | так            |

**Інші уточнення BOARD-06:**

- **Pointer capture у `pen/addon.ts`.** За активного інструмента `freedraw` на `pointerdown` по
  canvas (і не по інтерактивних елементах оверлею `[data-tutor-interactive]`) додаток захоплює
  вказівник (`setPointerCapture`), щоб перетягування поза межами дошки не губило `pointermove`.
  Захоплення звільняється після фіналізації штриха (`pointerup`), на `pointercancel`,
  `setEnabled(false)` і `dispose()`. Інші інструменти не зачіпаються. Excalidraw 0.18.1 сам теж
  викликає `setPointerCapture` на canvas, тож захоплення додатка — страховка: самотест проходить і
  без нього, а окремо від Excalidraw його внесок перевірити не можна.
- **Space + перетягування** (панорамування з будь-яким інструментом) не є штрихом: додаток стежить
  за клавішею і не перехоплює `pointermove`. До BOARD-06 з активним пером панорамування пробілом
  не працювало.
- **Межі штриха** для фрейму відповіді рахуються з `points` (з урахуванням `angle`): `x`/`y`
  елемента Excalidraw — це початок штриха, а не лівий верхній кут, тож штрих, проведений ліворуч
  або вгору, інакше випадав із фрейму та PNG.
- **Нестабільність fps-гейта.** У самотесті (offscreen, `--in-process-gpu`) трапляється один-два
  кадри по 300–500 мс без long tasks і без роботи в rAF; fps падає до 31–42. Те саме відбувається
  на `main` без BOARD-06 (3 з 5 прогонів), тобто це не регресія. Поріг 55 fps не змінювався.
- **Видалено `fixTailPressure`.** Використовувався лише в юніт-тестах; його поведінку повністю
  покриває `finalizeStrokePressure` (одинарні й множинні кінцеві нулі, початкові нулі, провали
  всередині штриха, clamping `[0, 1]`, фолбек на `simulatePressure: true` для фейкових констант).
- **Віджети фрейму відповіді та `snapshotFrame(id)`.** Віджети (`number`, `direction`, `choice`,
  впевненість, «Перевір») — це нейтральний HTML-оверлей поверх canvas (кольори й розміри лише
  через CSS custom properties, тексти через об'єкт `labels`). Вони **не** входять до PNG
  `snapshotFrame(id)`. Впевненість не потрапляє ні на canvas, ні в PNG. Знімок включає лише
  елементи цільового фрейму й студентське чорнило всередині нього (штрихи інших фреймів, навіть
  якщо bbox перетинається, відсіюються; штрих, що перетинає межу, обрізається по краю фрейму).

### BOARD-06: уточнення після ревʼю

- **Який фрейм надсилає хоткей** (`submitCheck()` без id), по черзі:
  1. фрейм, з яким студент взаємодіяв останнім: фокус або ввід у його віджетах, штрих,
     намальований чи змінений усередині. Не готовий — не надсилається нічого, інший не береться;
  2. якщо такого немає (нічого не чіпали; фрейм зник, отримав нове питання або вже був
     надісланий, коли зʼявився новий фрейм відповіді) — єдиний готовий, не надісланий після
     останньої взаємодії;
  3. інакше (жодного або кілька) — не надсилається нічого.
- **Нове питання** (інший `taskId`, тип перевірки, одиниця, напрямки чи варіанти) скидає і
  відповідь, і впевненість.
- **Подвійне натискання:** `pending`, незавершений проміс `onCheck`, а коли `onCheck` повертає
  `void` — `VOID_CHECK_GUARD_MS` (1 с).
- **Чорнило у freehand-фреймі** — відрізок штриха всередині прямокутника, а не перетин bbox.
  Підрахунок інкрементальний (`answer/ink-index.ts`): геометрія перераховується лише для змінених
  штрихів. 8 фреймів і 500 штрихів по 200 точок: `onChange` p50 46,9 мс → 0,28 мс, бюджет 2 мс
  (`controller.test.ts`, `[board-bench]`).
- **`overflow: clip`** на `.tutor-board` і оверлеї: `hidden` лишає scroll-контейнер, і фокус на
  віджеті за межами екрана зсував усі віджети. Сам фрейм — `overflow: visible`, щоб на малому зумі
  «Перевір» не обрізалась.
- **Число** розбирає лише `parseNumberInput` з `@tutor/checkers`; у `AnswerValue` йдуть `raw` і
  введена одиниця.
- **Самотест:** `expected 1 new stroke, got 0` після Space-панорамування — точка старту була
  фіксованою, а зсув після панорамування залежить від таймінгу, і перо потрапляло у футер фрейму
  відповіді (там не малюється навмисно). Точки тепер вибираються на голому полотні.

### BOARD-07: оверлей вердикту, ізоляція старих елементів, попередження LaTeX

- **Оверлей вердикту** (`src/verdict/`) — нейтральний HTML у шарі тютора поверх canvas за тим
  самим шаблоном, що й `AnswerFramesOverlay` (`overflow: clip`, стежить за `scrollX/scrollY/zoom`
  та `offset`). Не є елементами Excalidraw: не зсуває й не змінює рукопис, не стирається гумкою,
  не потрапляє в undo/redo і не растеризується в PNG `snapshotFrame`. Усі елементи оверлею (корінь
  `.tutor-verdict-overlay`, рамка, області, бейджі, панель, коментарі та `sr-only`-текст) мають
  `pointer-events: none`, тож перо проходить наскрізь до полотна. Весь текст від моделі (`summary`,
  `comments[].text`) рендериться як звичайний текст через React без `dangerouslySetInnerHTML`.
  Статус позначається текстом, символом (`✓`/`◐`/`✗`) і стилем рамки (не лише кольором). Для
  крихітних областей застосовано мінімальний видимий розмір `MIN_VERDICT_REGION_PX` (14 px),
  обмежений межами фрейму; бейдж індексу фліпається всередину біля країв.
- **Компактна панель вердикту та межа перекриття.** Панель розташовується під фреймом відповіді
  (`VERDICT_PANEL_GAP_PX = 6`), має ширину `240–440 px` (`VERDICT_PANEL_MAX_WIDTH_PX`) і жорстку
  межу висоти `max-height: 220 px` (`VERDICT_PANEL_MAX_HEIGHT_PX`, `overflow: clip`), тож навіть
  при 20 довгих коментарях займає не більше ~8,8 % (**≤ 10 %**, `VERDICT_PANEL_MAX_BOARD_SHARE`)
  видимої дошки `1280×860`. Візуально показуються `summary` (2 рядки, line-clamp) і перші 3
  коментарі (`VERDICT_PANEL_VISIBLE_COMMENTS`, по 2 рядки кожен) плюс підказка «Ще коментарів: N»
  (`aria-hidden="true"`). Решта коментарів (4..20) лишаються в тому самому `<ol>` з класом
  `tutor-verdict-sr-only`, щоб повний текст усіх 20 коментарів залишався доступним для екранного
  диктора без додавання `pointer-events: auto` і скролу. Панель не закриває рукопис, віджети, футер
  чи заголовок власного фрейму. **Відоме обмеження:** оскільки `layout.frameGap` дорівнює `72 px`,
  панель під фреймом може візуально перекривати верхню частину наступного фрейму нижче, але через
  `pointer-events: none` малювання й кліки проходять прямо крізь неї.
- **Доступність.** Живий регіон `role="status" aria-live="polite" aria-atomic="true"` винесено в
  окремий `memo`-компонент `VerdictStatusAnnouncement` поза трансформованою панеллю: він оновлює
  оголошення лише при появі/зміні вердикту (`status`/`summary`) або зміні `stale`, і **не**
  переоголошується на панорамуванні чи зумі. Номери бейджів областей (`1..N`) і `value` елементів
  `<ol>` відповідають 1-в-1; декоративні символи (`statusSymbol`), рамки областей, дубльовані
  числові маркери коментарів областей і підказка «Ще коментарів: N» позначені `aria-hidden="true"`
  (підпис «Увесь фрейм» лишається читабельним).
- **Правка відповіді після вердикту.** Коли студент змінює значення віджета (крім самої
  впевненості) або малює/редагує/стирає штрих усередині фрейму відповіді, активний вердикт **не
  зникає**, а позначається `stale: true` («Відповідь змінено після перевірки»), щоб коментарі
  залишалися перед очима під час виправлення. `InkIndex` повертає `erased` і `touched` лише тоді,
  коли змінилася геометрія самого штриха (`!sameGeometry`) або штрих видалено/відновлено —
  переміщення чи ресайз фрейму тютором (навіть зі зміною `version`/`versionNonce` штриха) і зміна
  множини виключень ніколи не позначають вердикт як `stale`. Очищається при `clearVerdict`, заміні
  новим вердиктом, видаленні фрейму або зміні питання (`taskId`, тип перевірки, одиниця, напрямки,
  варіанти). Вердикт із чужим `taskId` відхиляється з `BoardApiError('conflict')`.
- **Старі елементи студента після зміни `taskId`.** Коли наявний фрейм відповіді отримує нове
  питання (`reset` у `reconcileAnswers`), робота студента **не видаляється**. Контролер записує в
  `excludedElementIds: Map<frameId, Set<elementId>>` id **усіх** студентських елементів (не лише
  `freedraw`, а й `text`, фігур, стрілок, ліній — усіх не-тюторських і не-`frame` елементів) із
  `getSceneElementsIncludingDeleted()`, які належали цьому фрейму (`el.frameId === frameId`) або
  як вільні елементи (`el.frameId === null`) перетинали **попередній АБО новий** прямокутник
  фрейму (`strokeInkInRect` для `freedraw`, `bboxOverlapsRect` для решти). Елементи, привʼязані до
  іншого фрейму (`el.frameId !== null && el.frameId !== frameId`), не виключаються і залишаються
  відповіддю свого фрейму. Також виключається незавершений елемент у `appState.newElement`, якщо
  він початий до скидання (`frameId === null || frameId === frameId`): він зберігає той самий `id`
  при коміті на `pointerup`, тож вважається частиною попередньої спроби, а **наступний** штрих або
  елемент уже рахується й потрапляє у знімок. При повторному скиданні множина доповнюється
  (union), а при видаленні фрейму — очищається. `InkIndex` перевіряє лічильник `excludedVersion`
  (одне порівняння цілих чисел на звичайному `onChange`, тож бюджет p50 ≤ 2 мс не порушується),
  не рахує виключені штрихи й не вважає їхні правки взаємодією з новим питанням; `frameContent`
  виключає всі виключені студентські елементи зі знімка `snapshotFrame`.
  - _Що покрито:_ undo/redo стертих старих елементів (той самий `id`), переміщення або редагування
    старого елемента з тим самим `id`, повторні зміни `taskId`, зсув або ресайз фрейму при
    перерозкладці (перевіряються обидва прямокутники — старий і новий), старі тексти й фігури,
    незавершений штрих у `appState.newElement`.
  - _Межі:_ памʼять у `Map` втрачається при перезавантаженні сцени (доки серіалізація не зберігає
    цю множину); дублювання/копіювання старого елемента створює новий `id` і трактується як новий
    елемент; вільний елемент, який на момент скидання був повністю поза і старим, і новим
    прямокутником фрейму, може бути перетягнутий усередину як частина нової відповіді.
- **Ціль хоткея.** У `reconcileAnswers` скидання вже надісланого `activeAnswerFrameId` тепер
  спрацьовує при `added.length > 0 || reset.length > 0` (нове питання в іншому наявному фреймі теж
  знімає старий надісланий фрейм як ціль хоткея).
- **Попередження LaTeX (`CONTRACT-08`).** `BoardEngine.sync()` має типізований результат
  `BoardSyncResult` (`{ readonly warnings: readonly SceneWarning[] }`) без ручного розбору
  `unknown`; `api.ts` мапить `SceneWarning` (`kind: 'latex_error'`) лише для елемента поточного
  виклику `add`/`update` у `BoardElementWarning` (`code: 'latex_invalid'`) із фіксованим безпечним
  повідомленням без сирого LaTeX і тексту парсера.

### BOARD-14: перо на старті, заморожена ширина розкладки, авто-скрол

- **Причина.**
  1. У Excalidraw 0.18.1 `initializeScene` виконується асинхронно: очікує `props.initialData`,
     викликає `restore(initialData)`, застосовує відновлений `appState` (зокрема `activeTool` зі
     значенням за замовчуванням `selection`) і синхронізує порожні елементи, скидаючи store та
     історію. Через це виклик `setActiveTool({ type: 'freedraw' })` в ефекті `Board.tsx`
     перезаписувався.
  2. `BoardController.sync()` викликав `buildTutorScene` без `viewportWidth` (завжди 1280, тож
     фрейм відповіді ставав праворуч аж до `x = 1128` навіть у вікні 800 px з чатом, де ширина
     дошки ≈ 530 px) і не прокручував сцену до нового фрейму.
- **Рішення.**
  - **Перо на старті.** Винесено стабільну модульну константу `INITIAL_BOARD_DATA`
    (`src/initial-data.ts`) з `appState.activeTool` = `freedraw` і передано її в
    `<Excalidraw initialData={INITIAL_BOARD_DATA} />`. Виклик `setActiveTool` з ефекту `Board.tsx`
    прибрано, тож інструмент застосовується рівно один раз і ніколи не перебиває вибір студента
    на ре-рендерах, зміні теми, StrictMode або ресайзі.
  - **Захист до завершення `initializeScene`.** Елементи тютора, додані до завершення
    `initializeScene`, уже зберігаються в `canonical` і відновлюються `guard()` у `onChange` з
    `CaptureUpdateAction.NEVER`; додатково `ensureTutorFiles()` повертає файли MathJax SVG із
    `last.files`, якщо їх не виявилося в `host.getFiles()`.
  - **Накриті краї дошки.** Власний UI Excalidraw накриває полотно; `src/panel-inset.ts` міряє в
    DOM відносно дошки, на скільки він заходить з кожного краю: ліворуч колонка десктопної
    розкладки (панель властивостей `.App-menu__left` і кнопки масштабу й undo під нею), зверху
    `.App-toolbar-container`, знизу панель мобільної розкладки (`.App-bottom-bar footer`, без меню
    стилю, яке студент відкриває над нею). Кнопки лишаються, коли панель зникає (гумка, рука,
    виділення), тож інсет і розміщення фреймів не залежать від інструмента, а перемикання дошку не
    рухає. Праворуч суцільних смуг немає (кнопки мобільної розкладки вгорі вужчі за відступ
    фрейму й не міряються).
    Ліва смуга віднімається від ширини розкладки лише на дошці вужчій за 1280 одиниць сцени (ширші
    зберігають попередню розкладку фреймів); для прокручування всі смуги вважаються невидимими
    (`computeScrollToShow`, `insets`). Панелі не ховаються і не переставляються, масштаб не
    змінюється.
  - **Пріоритет у вільній області.** Спершу «Перевір» і весь фрейм відповіді. Якщо умова й фрейм не
    вміщуються разом, фрейм стає біля нижнього краю вільної області (відступ 8 px), тож над ним
    лишається якомога більше низу умови. Якщо сам фрейм вищий за вільну область, так само
    вирівнюється його низ: «Перевір» і впевненість доступні, обрізається верх. Умова поруч (широка
    розкладка), накрита ліворуч, виводиться настільки, наскільки дозволяє правий край фрейму
    відповіді.
  - **Панель, що зʼявилася пізніше** (розширення вікна з мобільної розкладки, рання перша
    синхронізація): коли якась смуга росте й накриває поточний фрейм, він розміщується ще раз
    (`syncInsets`), але тільки якщо від останнього автоматичного прокручування студент не рухав
    дошку й не малював. Зникнення смуги нічого не рухає.
  - **Ширина розкладки.** Чиста функція `resolveLayoutWidth(containerWidth, zoom, originX, inset)`
    (`src/layout/scroll.ts`) переводить ширину контейнера в одиниці сцени (`width / zoom`),
    віднімає симетричний відступ `2 * ORIGIN.x`, обмежує знизу `DEFAULT_LAYOUT_OPTIONS.minFrameWidth`
    (320) і зверху `DEFAULT_LAYOUT_OPTIONS.viewportWidth` (1280). За відсутньої/нульової/невалідної
    ширини чи зуму береться 1280. Ширина береться при першому непорожньому `sync()` (після успішної
    побудови сцени), заморожується на час життя документа і скидається лише коли документ стає
    порожнім (`doc.clear()` + `sync()`).
  - **Авто-скрол.** Чиста функція `computeScrollToShow(viewport, target, marginPx)`
    (`src/layout/scroll.ts`) повертає нові `{ scrollX, scrollY }` без зміни зуму лише при додаванні
    нового фрейму тютора або відповіді (оновлення, зсуви кривих, вердикти, видалення й повторні
    синки не скролять). Якщо ціль уже видима — повертає `null`; якщо більша за viewport — вирівнює
    лівий верхній кут із відступом; якщо фрейм тютора і новий фрейм відповіді вміщуються разом —
    показує обидва. Скрол миттєвий (автоматично узгоджується з `prefers-reduced-motion`) через
    `updateScene({ appState: { scrollX, scrollY }, captureUpdate: CaptureUpdateAction.NEVER })`,
    тому не потрапляє в undo і тримає оверлеї синхронізованими через `onScrollChange`. Під час дії
    студента (`pointerDown`, `newElement`, `editingTextElement`, `selectionElement`, `isResizing`,
    `isRotating`, `selectedElementsAreBeingDragged`, `multiElement`, фокус у числовому полі
    фрейму, доки відповідь не надіслана) скрол відкладається до її завершення і виконується один раз лише для останньої цілі.
    Якщо студент тим часом сам змінив `scrollX/scrollY/zoom`, відкладений скрол відкидається
    (наступний новий фрейм прокручує як завжди); на `dispose()` він скасовується.
  - **Відпускання пера.** `src/pointer-tracker.ts`: `pointerup/pointercancel` повідомляються на
    наступному такті (Excalidraw спершу завершує гумку чи перетягування у старих координатах);
    загублений `pointerup` компенсується `pointermove` без кнопок від того самого вказівника чи
    типу, або від іншого (миші), якщо контакт мовчить 1 с (гумка чи рука, що триває, надсилає
    рухи й лишається), `lostpointercapture` або новим основним контактом того самого типу.
- **Межі.**
  - Якщо `initializeScene` завершиться вже після додавання кількох екранів елементів, Excalidraw
    скине `scrollX/scrollY` на `0, 0` (`guard()` відновлює елементи й файли, але не скролить
    повторно, щоб не втручатися в «Очистити полотно»).
  - Згортання/розгортання чату чи ресайз вікна не перебудовують уже намальований документ, доки
    він не спорожніє.
  - Скрол виконується миттєво без анімації переходу.
  - Ширина заморожена на весь запуск: у продукті документ не спорожнюється (`clear()` викликає
    лише selftest), тож «новий урок» її не скидає.
  - Якщо вільна від панелі ширина менша за мінімальний фрейм (320), лівий край фрейму стає після
    панелі, а правий виходить за екран (доступний прокручуванням).
  - Фрейм, розміщений без панелі, не звужується, коли вона зʼявляється: лише зсувається вид. На
    широкій дошці з фреймами поруч пріоритет має фрейм відповіді, тож умова може частково лишитися
    під панеллю; так само після того, як студент уже рухав дошку чи малював.
  - На низьких вікнах (800x600, 1100x700 з чатом) текст умови, написаний угорі фрейму тютора,
    на старті не видно або видно частково: потрібне прокручування.
  - **Вердикт у полі зору (BOARD-17).** Штамп виду (`viewStamp`) і `frameSeq` фіксуються під час
    `submitCheck()` (живуть до наступного надсилання, невдалого надсилання з тим самим токеном,
    видалення чи скидання фрейму або `dispose()`); без зафіксованого надсилання береться поточний
    вид. У `showVerdict()` контролер одноразово планує показ панелі, лише якщо студент не зрушив
    вид від надсилання (`sameView`) і після нього не додавався новий фрейм тютора
    (`frameSeq > submitted.seq`, навіть коли його скрол уже застосовано). Власні прокручування
    контролера через `scrollTo()` оновлюють штампи, що збігалися з видом до них (у
    `submittedChecks`, `pendingVerdictScroll` і `autoPlaced`), за записаними значеннями, щоб не
    вважалися рухом студента. `VerdictOverlay` у `useLayoutEffect` передає розмір панелі
    (`offsetHeight`) у `verdictPanelRendered()`, який викликає `computeScrollToShow` (`primary` —
    панель, `context` — фрейм відповіді, `answer: true`, без зміни зуму, з `insets`). Ввід у поля
    відповіді (`number`/`direction`/`choice`) скидає `textEntryDone`, тож повторна правка після
    надсилання чекає на втрату фокусу; програмний `setAnswerValue()` цього не робить. Після скролу
    вердикту `autoPlaced` скидається, щоб `syncInsets` не повернув вид назад. Повторні звіти,
    `stale`-оновлення, панорамування/зум і StrictMode не скролять; запит очищається в
    `clearVerdict`, при видаленні/скиданні фрейму, спорожненні документа і в `dispose()`.

### BOARD-16: відповіді без пера у `freehand`-фреймі

- У `freehand`-фреймі відповіді студента зараховуються не лише `freedraw`, а й `text`, `line`,
  `arrow`, `rectangle`, `ellipse`, `diamond` (`STUDENT_ANSWER_ELEMENT_TYPES`,
  `isStudentAnswerContentInFrame` у `src/answer/geometry.ts`). Елемент зараховується лише тоді,
  коли його видима частина справді потрапляє у прямокутник фрейму: «видимий» означає `opacity > 0`
  (`undefined` = 100) і непрозорий колір (не порожній, не `'transparent'`, не `#rrggbb00`/`#rgb0`).
  Для `freedraw`/`text`/`line`/`arrow` потрібна видима обводка (`undefined` вважається видимою).
  Для замкнених фігур (`rectangle`, `ellipse`, `diamond`) перевіряється перетин замкненого контуру
  (4 ребра прямокутника/ромба, 32 сегменти еліпса з урахуванням `angle`) за видимої обводки АБО
  перетин площі (центр/кути фрейму всередині фігури) за видимої заливки (`undefined` = без
  заливки); прозорий прямокутник навколо фрейму й еліпс/ромб, чий bbox лише торкається кута, не
  зараховуються.
- **Привʼязаний текст (`containerId`, зокрема підпис стрілки).** Якщо контейнер зараховано в
  цьому фреймі, рахується лише контейнер (один раз); якщо контейнер не зараховано (поза фреймом,
  невидимий, видалений тощо), але сам текст непорожній, видимий і перетинає фрейм — рахується
  текст, щоб видима відповідь не губилася. Редагування такого тексту позначає вердикт як `stale`
  в обох випадках.
- Для `line` і `arrow` діє сегментна перевірка `strokeInkInRect` (і в `recordExcludedElements`
  при скиданні питання), а для замкнених фігур при скиданні лишається перевірка bbox та контуру,
  щоб усе, що могло бути видимим у старому фреймі (включно з привʼязаним текстом і залитими
  фігурами), не потрапляло в нову відповідь. Поки активне редагування тексту
  (`appState.editingTextElement`), кнопка «Перевір» та `submitCheck` для `freehand` вимкнені.
- `InkIndex` лишається інкрементальним: зворотна мапа `boundByContainer` перераховує лише змінені
  пари контейнер↔текст (незалежно від порядку оновлення й без O(n) роботи на сторонніх штрихах).
  `hasSameContent` відстежує ті самі видимі поля, що й `computeAnswerFingerprint` (`opacity`,
  `roughness`, `roundness` за вмістом, `startArrowhead`, `endArrowhead`, `elbowed`, `pressures`,
  `simulatePressure`, `fontSize`, `fontFamily`, `textAlign`, `verticalAlign`), тож правки стилю
  одразу позначають вердикт як `stale`, а порожній bump `version` — ні.
- **Пересилання колеса й pinch-zoom.** Смуги `.tutor-answer-widget` і `.tutor-answer-footer` мають
  `pointer-events: auto`, тож події `wheel` над ними не доходять до сусіднього canvas Excalidraw.
  Ефект у `Board.tsx` підключає непасивний слухач (`src/wheel-forward.ts`), який пересилає
  `WheelEvent` з цих смуг (усі поля `delta*`, координати й модифікатори `ctrl`/`meta`/`shift`/`alt`)
  на `canvas.interactive` без циклу й із прибиранням на розмонтуванні. `VerdictOverlay` повністю має
  `pointer-events: none` і не блокує колесо; числове поле використовує
  `type="text" inputMode="decimal"`, тому колесо не змінює його значення.

### BOARD-15: хром дошки під макет уроку (opt-in, сумісно з поточним UI)

Поки не готовий новий чат із кнопкою перевірки (`UI-03`), усі зміни хрому винесені в opt-in пропси
з типовими значеннями, які повністю зберігають поточну поведінку, «Перевір», радіо впевненості й
меню Excalidraw.

- **Нові пропси `<Board/>`:**
  - `checkControls?: 'frame' | 'host'` (типово `'frame'`). У режимі `'host'` фрейм відповіді не
    рендерить ні «Перевір», ні вибір впевненості, і не резервує під них місце; поля `number`,
    `direction` і `choice` лишаються у фреймі.
  - `showMenu?: boolean` (типово `true`). При `false` кнопка меню Excalidraw і її порожній
    контейнер сховані й недоступні для фокусу в десктопній і вузькій/мобільній розкладці;
    `<BoardMainMenu />` лишається змонтованим, щоб Excalidraw не підставляв стандартні пункти із
    зовнішніми посиланнями.
  - `renderTopLeft?: () => ReactNode` — слот у лівому верхньому куті рядка панелі (кнопка на кшталт
    «Кейс 3/6 ▾», ~44 px). Обгортка тримає `pointer-events: none`, щоб перо проходило повз кнопку;
    розгорнутий список позиціонує хост (`position: absolute`). `.tutor-board` стає query-контейнером
    лише разом зі слотом; на ширині `≤ 960 px` тулбар Excalidraw притискається праворуч (у вузькій
    мобільній розкладці, нижче ~730 px, — теж). Тулбар зберігає власну ширину (~590 px), тому на
    дошці 760 px слот може мати до ~130 px, на 660 px — до ~170 px. Панель властивостей пера
    лишається розгорнутою під слотом. `panel-inset.ts` враховує слот лише зверху: кнопка 44 px не
    повинна резервувати цілу колонку ліворуч.
- **API `BoardHandle`:**
  - `answerStatus(frameId?) → { frameId, ready, pending } | null` — готовність відповіді **без**
    вимоги впевненості; кешоване стабільне посилання для `useSyncExternalStore`. Оновлюється при
    додаванні/стиранні позначок, зміні полів, перемиканні активного фрейму, старті/завершенні
    редагування тексту, `pending`/in-flight і заміні питання.
  - `subscribeAnswers(listener)` — підписка на зміни стану відповідей і `answerStatus`.
  - `submitCheck(frameId?, options?)` — зворотно сумісне розширення з `{ confidence }`.
    Впевненість лишається обовʼязковою (без неї повертає `false`). У режимі `checkControls="host"`
    виклик без `options.confidence` (зокрема старий хоткей) **завжди** повертає `false` і нічого
    не надсилає мовчки.
  - `clearStudentLayer()` — очищає лише студентські елементи (`CaptureUpdateAction.IMMEDIATELY`,
    відміняється через `Ctrl+Z`, після чого запускається `guard()`).
  - `setCanvasBackground(color: string | null)` — змінює/скидає (`#ffffff`) фон полотна з
    `CaptureUpdateAction.NEVER`.
- **Правило палітри (зелений тютор, синій студент):**
  - Кольори — через CSS custom properties `--tutor-*` на `.tutor-board` і
    `.tutor-board[data-theme='dark']`. Перекриття змінних Excalidraw — запасна палітра пакета:
    специфічність не вища за `(0,2,0)` (через `:where`), блоки самої бібліотеки перемагає порядок
    імпорту, а хост перекриває будь-яку змінну правилом на кшталт `:root .excalidraw.excalidraw`
    (`@tutor/ui/board-theme.css`), включно з порталами `.excalidraw.excalidraw-modal-container`.
    Текстові пари тримають контраст ≥ 4.5:1 в обох темах. Фіолетовий у видимому хромі прибрано:
    самотест обходить DOM у спокої, при наведенні, у виборі кольору, контекстному меню й довідці.
  - Фрейм відповіді має синю пунктирну рамку й мітку «Твоя відповідь». Оверлей вердикту використовує
    кольори `ok` / «ще ні» (не червоний — червоний лишається лише для помилок полів) і зберігає
    текст і стиль рамки; символ «ще ні» — `↺`, без хрестика.
  - Типовий колір пера, тексту й фігур студента — `#2B568F` через `INITIAL_BOARD_DATA`
    (`currentItemStrokeColor`), не перебиває вибір студента або збережену дошку.
  - `CURVE_COLORS` без синього: `#8F6200` (primary), `#2D6B52` (secondary), `#7A3E6B` (tertiary),
    `#495057` (reference) — контраст кожного до білого ≥ 4.5:1; темну тему дає інверсія Excalidraw.
- **Геометрія `freehand`:** `closedShapeOutlineInRect` і перевірка заливки повторюють шляхи, які
  малює Excalidraw 0.18.1: прямокутник — один радіус від меншої сторони, кут квадратичною кривою
  через вершину; ромб — два радіуси від половин ширини й висоти (`getDiamondPoints`), кут кубічною
  кривою з обома контрольними точками у вершині. Типи 1/2 — 25 %, тип 3 — 32 з порогом 128. Замкнена
  `line` (кінці не далі 8 px, як `isPathALoop`) із видимою заливкою та прозорим контуром навколо
  фрейму зараховується; незалита або незамкнена — ні. Скруглена `line` наближається многокутником
  своїх точок.
- **Відомі обмеження:** точку під курсором у редакторі ліній Excalidraw малює на canvas зашитим
  фіолетовим (`rgba(105,101,219,0.4)`), CSS її не дістає; зразки у виборі кольору — палітра для
  малювання, а не хром, їх не змінено.
- **Що має увімкнути `UI-03`:** передати у `<Board/>` `checkControls="host"`, `showMenu={false}` і
  `renderTopLeft`, підписати кнопку перевірки в чаті на `handle.subscribeAnswers` +
  `handle.answerStatus()`, надсилати відповідь через `handle.submitCheck(status.frameId, { confidence })`
  (і оновити хоткей), а дії очищення дошки/фону викликати через `handle.clearStudentLayer()` та
  `handle.setCanvasBackground()`.

### BOARD-12: збереження і відновлення дошки уроку

- **Формат** (`src/persistence/format.ts`, zod): `{ format: "tutor-board", version: 1, tutor, student,
order, answers, activeAnswer, verdicts, view }`.
  - `tutor` — лише контрактні `BoardElement`, лічильник id і заморожена ширина розкладки. Геометрія,
    криві й SVG формул перебудовуються; у файлі їх немає. Анотації й нові примітиви потраплять сюди
    самі, щойно дошка почне їх підтримувати.
  - `student` — елементи Excalidraw як є (точки й тиск без округлення, групи, фрейми, привʼязки) і
    файли вставлених зображень. Без видалених елементів і без `index`, `version`, `versionNonce`,
    `updated`: Excalidraw оновлює їх при кожному завантаженні.
  - `order` — порядок знизу вгору: id елемента тютора або число (стільки наступних елементів
    студента). Потрібен, бо новий фрейм тютора лягає під усе, а студент може перенести штрих назад.
  - `answers` — впевненість, значення, сирий текст поля, «вже надіслано», елементи від попереднього
    питання; `verdicts` — разом зі `stale`; `view` — прокрутка, масштаб, фон.
- **Не `serializeAsJSON`.** Він записує й елементи тютора та не має місця для відповідей; фільтр і
  обгортка коштували б стільки ж, а власна схема ще й перевіряє файл на вході.
- **Помилки** — `BoardSaveError`: `corrupt`, `unsupported_version`, `unsupported_content` (невідома
  крива чи примітив), `not_ready`, `too_large`. Окремо від `BoardApiError`, коди якого йдуть моделі. Усе
  перевіряється і будується до першої зміни дошки, а сцену Excalidraw міняємо раніше за власний стан:
  якщо він кине виняток, повертаємо попередню сцену. Тож невдале відновлення дошки не чіпає.
- **Межі файлу.** Координати до 1e9, масштаб 0,01–100, лічильник id до 1e9, 128 МБ тексту, 100 тис.
  елементів студента. `serialize()` ніколи не пише файл поза цими межами. id елементів тютора мають
  вигляд `tN` з `N ≤ seq`, а студентові такі id заборонені: інакше наступний елемент тютора замінив би
  штрих.
- **Старт Excalidraw.** `initializeScene` стирає сцену, тому `restore()`, викликаний з `onReady`,
  чекає на перший `onChange` (`isLoading: false`). Доти команди тютора й `serialize()` відповідають
  `not_ready`, щоб порожня дошка не перезаписала файл. Проміс виконується, коли й `appState` уже
  відновлений (React застосовує його пізніше за елементи).
- **Розмонтування.** Excalidraw лишає по собі порожню сцену, а handle живе далі. `Board` відʼєднує
  контролер у cleanup `useLayoutEffect`, раніше за cleanup самого Excalidraw: `serialize()` і
  відкладений `restore()` відповідають `not_ready`, `hasUnsavedChanges()` — `false`. Якщо React
  монтує ту саму дошку знову (StrictMode, `<Activity>`), сцена й вид повертаються на місце.
- **Після відновлення:** `captureUpdate: NEVER` і чиста історія; `canonical` заповнений; криві стоять
  на `shift.to` без програвання (`replay` працює), навіть якщо збережено посеред анімації; чорнило не
  старить вердикт. Перевірка, що тривала під час збереження, втрачена: відповідь можна надіслати знову.
- **Seed елементів тютора** тепер виводиться з id: Rough.js малює навіть рівні осі з часткою
  випадковості, і перебудований шар давав інші байти PNG.
- **Зміни.** `hasUnsavedChanges()`/`subscribeChanges()` порівнюють відбиток сцени, документ, відповіді,
  вердикти й вид; кадри анімації кривої змінами не є. `markSaved(revision)` не гасить змін, зроблених
  під час запису.
- **Швидкість.** `StudentLayerWriter` тримає готовий текст незмінених елементів, тож автозбереження
  майже не займає потоку малювання; повну ціну має лише перше збереження після відкриття.
- **Межі.** Зміна layout-рушія чи каталогу кривих зсуне шар тютора відносно вільного чорнила в старих
  файлах: така зміна потребує нової версії формату. Історія undo, вибраний інструмент і стиль пера не
  зберігаються. Веб-вставки пропускаються (`skipped`).
- **Обовʼязки хоста:** пауза перед записом, атомарний запис, не писати поверх файлу, який не
  відкрився, дочекатися `restore()` перед командами тютора.

### BOARD-20: інструмент не перемикається сам, тонші лінії

- **Вада з живого уроку** (будь-який інструмент повертається на олівець). У self-test її відтворює лише
  утримана `7`: Excalidraw слухає клавіатуру глобально й ставить олівець на кожен автоповтор. Хід тютора,
  анімована крива, перевірка, вердикт і зміна фокуса інструмента не змінюють. Чи саме клавіша залипла в
  людини, не доведено. Повтори символьних клавіш без Ctrl/Alt тепер не доходять до Excalidraw (пробіл,
  стрілки й Ctrl+Z повторюються далі), а зміни не з панелі пишуться в консоль із джерелом. Окремі
  натискання `7` без ознаки повтору не фільтруються, їх видно лише в журналі.
- **`locked: true`**: інструмент лишається після фігури.
- **Стрілку тягнуть, а не гнуть** (`src/arrow-drag.ts`): ручка посередині прямої стрілки на час натискання
  прихована від Excalidraw. Кінці тягнуться, подвійний клік відкриває редагування точок.
- **Товщина.** Опції в Excalidraw немає, тож `patchStrokeWidths` у `vite/assets.mjs` робить зі сталої
  `STROKE_WIDTH` гетери, а збірка падає, якщо сталу не знайдено. Перо малює `width * 4.25`, фігура —
  `width`, тому набори різні, а обраний рівень (тонка, середня, товста) спільний.
- **Масштаб тексту системи** на Wayland входить у `devicePixelRatio` разом із масштабом екрана, і сторінка
  їх не розділить (ADR 0022). Тому це властивість `textScale`, яку має передати хост.

**BOARD-27, доповнення.**

- `Escape` на гумці повертає інструмент, вибраний останнім: Excalidraw запамʼятовує його лише для клавіші `E`/`0`
  і кнопки пера, а для гумки з панелі лишає старий запис (`eraser-return.ts`).
- Привʼязана до фігури пряма стрілка чи лінія, взята за середину, гнеться, а не рухається: рух її відвʼязав би. Так
  само, якщо її ще не вибрано. Вільна стрілка рухається, як і раніше. Межі: взята за тіло поза серединою або
  коротша за 40 px на екрані, вона рухається й може відвʼязатися (поведінка Excalidraw).
- У журнал не пишуться лише зміни з кнопок самої панелі. Натиск у чаті чи у віджеті причиною більше не вважається,
  а дошка, відкрита знову на тій самій сторінці, пише перехід від попереднього інструмента.

### BOARD-31: команда тютора не обриває штрих

- Поки студент веде штрих, Excalidraw дописує точки в той самий обʼєкт сцени (`appState.newElement`).
  `sync()` копіював усі елементи, тож на дошці лишалася копія з точками до команди. Тепер обʼєкти студента
  переходять у нову сцену як є, а `index: null` отримують лише елементи тютора.
- Правило для всіх місць, де сцена замінюється: елемент студента не копіювати, якщо його не змінюють.
- Відновлення замінює всю дошку, тому незакінчений штрих старої дошки в нову не переходить.

### BOARD-18: кольори й панель пера

- **Шість кольорів** (`src/pen-palette.json`). Опції в Excalidraw немає, тож `patchStrokePicks` замінює список
  у збірці, а збірка падає, якщо його не знайдено. Повна палітра Excalidraw лишилася за останньою кнопкою.
- **Одне значення на обидві теми.** Темну дошку Excalidraw малює CSS-фільтром, тож другий колір на тему
  означав би перефарбовувати вже намальоване. Значення підібрано так, щоб контраст був не менший за 4,5 до
  фільтра й після нього (тест). Червоний навмисно темніший за помаранчевий: при дейтеранопії відтінки
  однакові, і розрізняє їх світлота. Чорний — `#000000`: на темній дошці це `#ededed`, а `#1e1e1e` давав сірий.
- **Чия робота** видно не лише за кольором: студент пише у власних рамках із пунктиром і підписом «Твоя
  відповідь», його лінії від руки, а елементи тютора рівні, у фреймах із назвою і не виділяються.
- **Перо не заливає.** Excalidraw залив би замкнений штрих тлом, вибраним для фігур, а кнопок тла в панелі
  пера немає. Тому на час пера `Board` ставить прозоре тло, а вибране повертає з іншим інструментом.
- **Панель**: `data-panel` (перо, фігура, виділення) ставить `Board`, зайве ховає CSS.

### BOARD-11: схема з блоків і стрілок

- **Розкладка** (`src/diagram/layout.ts`) — чиста детермінована функція без нових залежностей. Блоки
  стоять рядами вздовж стрілок (цикл розриває стрілка, що його замикає), порядок у ряду зменшує перетини,
  завеликий ряд ділиться. Незвʼязні частини йдуть одна під одною, блоки без стрілок — сіткою наприкінці.
- **Стрілки** ортогональні й проходять лише каналами між рядами та доріжками біля країв, де блоків немає,
  тож блока не перетинають ніколи. Перетинатися між собою вони можуть. Усі стрілки в один блок
  зливаються й входять згори одним вістрям. У дуже густих схемах (понад 20 блоків) стрілки різних
  блоків можуть лежати впритул.
- **Підписи стрілок**: крізь підпис не проходить жодна лінія, без обмежень на розмір схеми. Підпис стоїть
  біля початку своєї стрілки, якщо там вільно; інакше над блоком-ціллю, якщо туди входить лише ця
  стрілка (віяло); інакше у власній колонці біля правого краю, яку стрілка обходить гаком. У випадкових
  схемах, де підписано всі стрілки, гак дістають 8 % підписів на ширині 1200 px, 13 % на 512, 31 % на 300 і
  50 % на 240. Підпис петлі стоїть збоку від блока.
- **Ширина тексту** рахується за таблицею ширин Excalifont (`src/diagram/text.ts`), а не за середньою:
  великі літери ширші в півтора раза, і Excalidraw обрізав би їх за межею рамки.
- **Межа знімка** (виміряно, фрейм 560 px, щільний текст, ×2): до висоти 17 446 px знімок є, від 18 780 px
  PNG перевищує 8 МіБ контракту `FrameSnapshot`, на 43 496 px його не створює сам Chromium.
- **Елементи Excalidraw**, а не зображення: rectangle, text, arrow з id `tN::…`, без привʼязок. Ширину
  тексту задає розкладка: виміряна залежить від того, чи встиг завантажитися шрифт, і відновлена дошка
  відрізнялася б.
- **Mermaid** (`src/mermaid/`) показується як зображення. `mermaid` 11.17.2 дозволила людина; ту саму версію
  тягне Excalidraw. Код ледачий: він вантажиться з першою такою схемою. Приріст збірки 72,5 КБ (gzip 52,5),
  з них у стартовому файлі 4,3 КБ; найбільше важать шрифти для SVG.
  - Mermaid малює асинхронно, а шар тютора будується синхронно. Тому `add`/`update` спершу готують
    картинку, а потім змінюють документ; наступні команди чекають і зберігають порядок. У файлі дошки
    лише текст і розмір, `restore` малює картинку знову.
  - Текст моделі недовірений: `securityLevel: 'strict'` без HTML-міток, блоки `%%{init}%%` і frontmatter
    вирізаються, усі ключі налаштувань у `secure`. Посилання, картинки, іконки, HTML і формули
    відхиляються до рендера: явні адреси й HTML за текстом (`source.ts`), а картинки вузлів і дані акторів за
    тим, що прочитав парсер самої Mermaid (`inspect.ts`): вона починає вантажити картинку вже під час рендера,
    а регулярний вираз обходили лапки й `}` у підписі. SVG проходить через список дозволених елементів, показується лише як `<img>`
    і нічого не вантажить. CSP не змінено.
  - Дозволено flowchart, sequence, gantt, ER, state і pie: їх малює self-test. Решта типів — помилка.
  - Межі: 6000 символів, 120 стрілок, SVG до 1000×4000 px і 1 МБ, 10 с. Розкладка Mermaid блокує потік, і
    перервати її не можна, тож від довгого зависання захищають межі розміру, а не час.
  - Gantt не залежить від дня: без власної дати чи з `dateFormat` без року, місяця або дня Mermaid бере їх із
    годинника, тому такий текст відхиляється; лінію «сьогодні» вимкнено.
  - Збережена схема, яка більше не малюється, не блокує дошку: на її місці пояснення мовою інтерфейсу, текст
    схеми лишається в документі, наступне відкриття пробує знову. Розмір картинки зберігається
    (`tutor.pictures`, формат версії 3; версії 1 і 2 читаються), тож фрейми нижче не зсуваються відносно написаного студентом.

### BOARD-29, BOARD-19: місце під вердикт, без меню, назва фрейму відповіді

У другому живому уроці картка вердикту лягла на наступний крок, текст у ній обривався на «…», меню
накривало панель пера і давало стерти роботу, а під «Your answer» виднілося «ідь».

- **Місце під карткою** рахує layout-рушій (`spaceBelow` відповіді). Воно визначається один раз, коли під
  відповіддю вперше щось зʼявляється: за виміряною висотою картки, а якщо вердикту ще немає, то 130 px. Далі
  воно не змінюється: нічого з намальованого не рухається через вердикт.
- **Картка не накриває фрейм під собою**, якщо студент її не розгорнув. Їй дозволено стільки, скільки є
  до наступного фрейму за поточного масштабу, але не більше 220 px (`verdictPanelMaxHeight`). Решта тексту
  плавно зникає, а в заголовку є кнопка «Показати все». Це єдине місце картки, яке приймає перо. Новий вердикт
  знову згорнутий. За масштабу менше ~40 % лишається тільки заголовок, і він може торкнутися назви фрейму.
- **Збереження версії 2**: `tutor.spaceBelow`. У дошках версії 1 місця не було, і після відновлення все
  стоїть там, де стояло; місце дістають лише нові кроки.
- **Меню прибрано**, проп `showMenu` теж (скасовує рішення BOARD-15). `Ctrl+Delete` в Excalidraw відкриває
  «Очистити полотно» попри `UIOptions`, тому `src/tool-keys.ts` його перехоплює.
- **Назва фрейму відповіді** — `labels.answerFrameAria`. Зміна мови перейменовує фрейми на місці. Тексти кнопки
  картки дошка бере за `langCode`, якщо хост не дав своїх (`expand`, `collapse` у `verdictLabels`).
