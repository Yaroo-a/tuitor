# SPIKE-01 · Перо в Electron + tldraw

Одноразовий спайк. Не входить у pnpm workspace (`.npmrc` → `ignore-workspace=true`, власний
`pnpm-lock.yaml`), не збирається CI. Висновки — у `docs/adr/0001-pen.md`.

Що всередині:

- `main.cjs` — Electron 45 main: вікно з tldraw, IPC для збереження логу, режим `--self-test`.
- `preload.cjs` — sandbox-preload, дає рендереру лише `environment()` і `saveLog()`.
- `src/App.tsx` — tldraw (інструмент «draw» увімкнений одразу) + оверлей-логер.
- `src/logger.ts` — слухає `pointerdown/move/up/cancel` і `pointerrawupdate` у capture-фазі
  на `window` (до tldraw), розгортає `getCoalescedEvents()`.
- `src/metrics.ts` — чиста статистика (частота, діапазони тиску й нахилу), тести поруч.
- `src/drawInspect.ts` — читає останню draw-фігуру tldraw: `isPen`, кількість точок, діапазон `z` (тиск).
- `run.mjs` — збирає рендерер (vite) і запускає Electron з прапорцями обраної сесії.

## Встановлення

```bash
cd spikes/pen
pnpm install          # окремо від workspace, власний lock
pnpm test             # юніти metrics
```

## Варіанти запуску (Linux)

| Скрипт                               | Прапорці Electron                                                     |
| ------------------------------------ | --------------------------------------------------------------------- |
| `pnpm start` (`--session=auto`)      | `--ozone-platform-hint=auto` (те саме, що дефолт Electron ≥ 38)       |
| `pnpm start:wayland`                 | `--ozone-platform=wayland`                                            |
| `node run.mjs --session=wayland-csd` | `--ozone-platform=wayland --enable-features=WaylandWindowDecorations` |
| `pnpm start:x11`                     | `--ozone-platform=x11` (XWayland у Wayland-сесії)                     |
| `node run.mjs --session=none`        | без прапорців                                                         |

Будь-які додаткові аргументи передаються в Electron без змін, напр.
`node run.mjs --session=wayland --enable-logging=stderr`. `--rebuild` примусово перезбирає рендерер.

## Автоматична перевірка (без участі людини)

```bash
pnpm selftest:wayland     # або selftest:x11 / selftest
```

Вікно рендериться offscreen (`webPreferences.offscreen`, `show: false`): на робочому столі нічого
не зʼявляється, справжня миша не заважає. Проганяє штрих мишею (`webContents.sendInputEvent`) і
штрих «пером» через CDP `Input.dispatchMouseEvent` (`pointerType: "pen"`, `force` → `pressure`,
`tiltX/Y`). Перевіряє, що логер бачить події, що тиск і нахил доходять до PointerEvent і що tldraw
зберігає тиск у draw-фігурі (`isPen`, `z` точок). Звіт — `logs/selftest-<сесія>-<платформа>.json`,
код виходу 0/1. Це перевіряє шлях подій Chromium → DOM → tldraw, але **не** драйвер планшета і
протокол композитора (tablet-v2 / XInput2): для цього потрібне справжнє перо.

Чому offscreen: звичайне приховане вікно (`show: false`) не генерує кадрів, Chromium не віддає
вирівняні по кадрах `pointermove`, і tldraw отримує лише шматок штриха. Видиме вікно на живому
робочому столі ловить справжню мишу (на Hyprland/Wayland `setIgnoreMouseEvents` її не відсікає),
і tldraw обриває штрих пера як «долоню». `--visible` вмикає звичайне вікно лише для налагодження.

## Ручний прогін (людина)

1. `pnpm start:wayland`. У вікні одразу активний інструмент «малювати».
2. Намалюй 3–4 штрихи мишею, потім 3–4 тачпадом (затиснувши кнопку / tap-and-drag),
   повільно і швидко. Потім пером, коли буде планшет: легкий і сильний натиск, нахил.
3. Дивись на оверлей праворуч угорі: `pointerType`, `pressure`, `tilt`, частота `move Hz`
   (події, вирівняні по кадрах), `coalesced Hz` (частота пристрою), `raw Hz` (`pointerrawupdate`),
   і блок «last draw shape» — `isPen` і діапазон `z`.
4. Натисни **Export JSON** — лог збережеться у `spikes/pen/logs/pen-log-<сесія>-<час>.json`
   (шлях видно в оверлеї й у терміналі).
5. Закрий вікно. Повтори з `pnpm start:x11`.
6. Перенеси цифри з оверлею (або з `summary` у JSON) у таблицю `docs/adr/0001-pen.md`.
