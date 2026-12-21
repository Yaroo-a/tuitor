# SPIKE-04 · Власний рушій дошки (MIT/Apache-стек)

Одноразовий спайк. Не входить у pnpm workspace (`.npmrc` → `ignore-workspace=true`, власний
`pnpm-lock.yaml`), CI його не збирає. Висновки — `docs/adr/0005-board-engine.md`.

> Це дослідження. Основа дошки — Excalidraw з шаром тютора: спайк `excalidraw/` (SPIKE-05).

Що всередині:

- `src/model/document.ts` — документ дошки: шар тютора (контрактні `BoardElement` з
  `packages/contracts/src/board.ts`, валідуються zod-схемами `boardApiSchemas`) і шар студента
  (штрихи). Гумка й undo/redo працюють лише зі штрихами. Серіалізація `toJSON`/`fromJSON`.
- `src/pen/input.ts` — визначення пристрою, нормалізація тиску (0 на `pointerdown`, стала 0.5),
  захоплення штриха з coalesced-семплів, відкидання чужих вказівників (миша/тачпад/долоня).
- `src/pen/freehand.ts` — perfect-freehand з параметрами tldraw з ADR 0001.
- `src/tutor/` — каталог кривих (`demand`, `supply`), шлях кривої для зсуву, тимчасовий layout,
  KaTeX (HTML) і MathJax 4 (SVG).
- `src/snapshot/` — SVG одного фрейму → PNG (`<img>` + Canvas2D), аналіз пікселів для самотесту.
- `src/InkLayer.tsx` — Canvas2D перо (два шари: готові штрихи і живий штрих), масштаб за DPR.
- `main.cjs` — Electron 45; `--self-test` — **лише offscreen**, вікно на робочому столі не
  зʼявляється. Платформа ozone — з `config.json` (`{"ozonePlatform":"auto"|"wayland"|"x11"}`)
  або `--ozone=…`.

## Встановлення і перевірки (без участі людини)

```bash
cd spikes/board
pnpm install          # окремо від workspace, власний lock
pnpm typecheck
pnpm test             # юніти: документ, перо, криві, layout, знімок фрейму, KaTeX/MathJax
pnpm selftest         # offscreen, Wayland native (config за замовчуванням: auto)
node run.mjs --self-test --ozone=x11   # offscreen, XWayland
```

Самотест — один прогін, без повторів. Звіт `logs/selftest-<сесія>-<ozone>.json`, PNG знімків і
скріншоти світлої/темної теми в `logs/`. Копії з прогону для PR — у `evidence/`.

Самотест перевіряє шлях подій Chromium → DOM → рушій (CDP `Input.dispatchMouseEvent` з
`pointerType: "pen"`; миша — `webContents.sendInputEvent`), але **не** драйвер планшета і
протокол композитора: для цього потрібне справжнє перо.

## Ручний прогін (людина)

Відкриває звичайне вікно — запускати лише людині:

```bash
cd spikes/board
pnpm start                        # Wayland native
node run.mjs --ozone=x11          # XWayland
```

`--rebuild` примусово перезбирає рендерер.

Формули на екрані можна перемкнути на MathJax: у DevTools `location.search = '?math=mathjax'`.

1. Мишею і тачпадом: намалюй кілька штрихів у «Твоя відповідь», повільно і швидко. Штрих
   має бути гладким, без розривів. Натисни «Зсув кривої» і малюй, поки крива рухається —
   анімація не має смикатися.
2. «Гумка»: проведи по штрихах і по формулі/кривій — зникають лише штрихи. Ctrl+Z / Ctrl+Shift+Z
   (або Undo/Redo) — повертаються лише штрихи, елементи тютора не змінюються.
3. Коли прийде планшет — чекліст з `docs/adr/0001-pen.md` («Чекліст, коли прийде планшет»):
   тиск у штриху (тоншає/товщає), `pressure` на першому `pointerdown`, рука на тачпаді під час
   штриха, кнопка-гумка пера (`buttons & 32` вмикає гумку), затримка на око. Обидві сесії.
