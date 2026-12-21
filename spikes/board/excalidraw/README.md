# SPIKE-05 · Excalidraw + шар тютора

Одноразовий спайк. Не входить у pnpm workspace (`.npmrc` → `ignore-workspace=true`, власний
`pnpm-lock.yaml`), CI його не збирає. Висновки — розділ «Excalidraw» у
`docs/adr/0005-board-engine.md`.

Основа дошки — `@excalidraw/excalidraw` 0.18.1 (MIT): увесь UI, інструменти, зум, полотно,
перо, undo, експорт. Поверх — шар тютора:

- `src/tutor/layer.ts` — документ тютора в контрактній моделі (`BoardElement` з
  `packages/contracts/src/board.ts`, вхід валідується `boardApiSchemas.add`), з нього
  виводяться Excalidraw-елементи: layout → скелети → `convertToExcalidrawElements`, усі
  `locked`, `customData.author = "tutor"`. Формула — MathJax 4 SVG як image-файл, крива — `line`.
- `src/tutor/guard.ts` — відновлює елементи тютора, якщо щось їх розблокувало/видалило
  (наприклад, «Розблокувати все» з контекстного меню). Чиста функція, юніт-тести.
- `src/board.ts` — синхронізація сцени (`updateScene` з `captureUpdate: NEVER` — поза undo
  студента), анімація зсуву кривої (заміна точок щокадру або SVG-оверлей), `snapshotFrame`
  (`exportToBlob` з підмножиною елементів і `exportingFrame`) → контрактний `FrameSnapshot`.
- `src/pen.ts`, `src/pen-samples.ts` — додаток до freedraw: coalesced-семпли, відкидання
  чужих вказівників під час штриха, заповнення нульового тиску на старті.
- `public/asset-path.js` — `window.EXCALIDRAW_ASSET_PATH` (абсолютний URL, див. ADR), шрифти
  копіюються з пакета в `dist/fonts/` (плагін у `vite.config.mts`).
- `main.cjs` — Electron 45; `--self-test` — **лише offscreen**, вікно на робочому столі не
  зʼявляється. Платформа ozone — з `config.json` (`{"ozonePlatform":"auto"|"wayland"|"x11"}`)
  або `--ozone=…`.

## Встановлення і перевірки (без участі людини)

```bash
cd spikes/board/excalidraw
pnpm install                 # окремо від workspace, власний lock
node node_modules/electron/install.js   # якщо pnpm не запустив postinstall Electron
pnpm typecheck
pnpm test                    # юніти: guard, coalesced-семпли, layout, MathJax SVG
pnpm selftest                # offscreen, Wayland native (config за замовчуванням: auto)
node run.mjs --self-test --ozone=x11    # offscreen, XWayland
```

Самотест — один прогін, без повторів. Звіт `logs/selftest-<сесія>-<ozone>.json`, PNG знімків і
скріншоти світлої/темної теми — у `logs/`. Копії з прогону для PR — у `evidence/`.

## Ручний прогін (людина)

Відкриває звичайне вікно — запускати лише людині:

```bash
cd spikes/board/excalidraw
pnpm start                        # Wayland native
node run.mjs --ozone=x11          # XWayland
```

`--rebuild` примусово перезбирає рендерер.

1. Інтерфейс українською, тема за системною (світла/темна). Зум колесом/жестом, панорама
   пробілом, фігури, стрілки, кольори — усе як в Excalidraw.
2. Інструментом «Малювати» (P або 7) намалюй у «Твоя відповідь» кілька штрихів мишею й тачпадом, повільно й
   швидко. Натисни «Зсув кривої» і малюй, поки крива рухається, — анімація не смикається.
3. «Очищувач» (гумка, E або 0) по всій дошці й по формулі/кривій — зникають лише твої штрихи. Ctrl+A,
   Delete — те саме. Ctrl+Z / Ctrl+Shift+Z — повертаються лише твої дії; елементи тютора не
   змінюються. Правий клік по порожньому → «Розблокувати все» → елементи тютора за мить знову
   заблоковані.
4. XWayland (`--ozone=x11`): чи плавна анімація під час малювання у **видимому** вікні —
   offscreen-самотест там показав 25 fps (див. ADR), треба побачити на око.
5. Коли прийде планшет — чекліст з `docs/adr/0001-pen.md` («Чекліст, коли прийде планшет»):
   тиск у штриху, перший `pointerdown`, рука на тачпаді під час штриха, затримка на око.
