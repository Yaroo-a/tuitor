# 0011. Electron-оболонка: офлайн-політика безпеки, preload-міст, smoke-тест старту

- Статус: запропоновано
- Задача: SHELL-01
- Дата: 2026-12-22

## Контекст

SHELL-01 — скелет `apps/desktop`: одне вікно, renderer без Node, лише preload API,
прапорці Wayland/X11 з ADR 0001, підключення `@tutor/board/vite` і CSP без http(s)
(Excalidraw реєструє шрифти з `https://esm.sh` як запасний `src`, ADR 0005). Реєстр IPC і
вимоги до хоста — ADR 0010. Перевірка має йти без видимих вікон на робочому столі людини.

## Варіанти

### 1. Де задавати CSP

1. **Заголовок із main** для всіх відповідей: dev-сервер — через `webRequest.onHeadersReceived`;
   прод (`file:`) — через власний обробник `protocol.handle('file')`, який додає заголовок.
   Одне джерело правди (`src/main/security.ts`), renderer (зона ui-pet) не потрібно чіпати.
2. `<meta>` в `src/renderer/index.html` — це зона ui-pet, і CSP розходився б між dev і прод.
3. Власна схема `app://` замість `file:` — теж дає заголовки, але міняє origin, на якому
   ADR 0001/0005 міряли перо й шрифти (`file://`, secure context). Відкладено.

### 2. Видимість вікна в smoke-тесті

1. **`show: false` + `webPreferences.offscreen` лише в smoke-режимі.** Виміряно на Hyprland:
   приховане on-screen вікно отримує `ready-to-show` не завжди (2 з 4 прогонів), offscreen — 4/4.
2. Приховане on-screen вікно — нестабільно (див. вище).
3. Показати вікно поза екраном — на тайлінговому Hyprland воно стане видимим.

### 3. Перевірка «`pnpm dev` запускає вікно»

1. **Smoke-режим у main (`TUTOR_SMOKE=1`, лише не в пакованому застосунку) + раннер
   `scripts/desktop-smoke.mjs`**, який запускає прод-збірку або `electron-vite dev`.
2. Playwright-Electron — це e2e зони qa (`packages/testkit`), і він потребує нової залежності.

## Рішення

- **Вікно:** `contextIsolation`, `sandbox` (+ `app.enableSandbox()`), `nodeIntegration*: false`,
  `webviewTag: false`. `setWindowOpenHandler` → `deny`; `will-navigate`, `will-redirect`,
  `will-attach-webview` скасовуються для всіх web contents. Одне вікно:
  `requestSingleInstanceLock`. Показ — на `ready-to-show` або через 1,5 с після
  `did-finish-load`, якщо `ready-to-show` не прийшов (див. варіант 2).
- **Мережа:** `webRequest.onBeforeRequest` скасовує все, крім `file:`, `data:`, `blob:`,
  `devtools:`; у dev — ще origin dev-сервера (`http:` і HMR `ws:`), лише loopback.
  `file:` віддається тільки з `out/renderer` (інакше 403).
- **CSP** (заголовок із main): `default-src 'self'`, `script-src 'self'`, шрифти й зображення —
  `'self' data: blob:`, `connect-src 'self' data: blob:`, `object-src/frame-src/base-uri/form-action
  'none'`. Жодного http(s). `<meta>` у renderer може лише додатково звужувати.
- **Дозволи:** усе відхилено, крім `clipboard-sanitized-write` (копіювання з дошки).
  Мікрофона/камери немає (голосу в продукті немає).
- **IPC:** main реєструє рівно invoke-канали `ipcChannels` (тип `InvokeHandlers` робить
  пропущений канал помилкою компіляції), перевіряє відправника (верхній фрейм сторінки
  застосунку), валідує запит і відповідь zod; push — валідований `sendPush`. Помилки — з кодом
  у префіксі (`[invalid_request] …`), без значень payload. Preload (`window.tutor`:
  `platform`, `invoke`, `on`) пропускає лише канали реєстру потрібного виду, валідує запити до
  відправки й відповіді/push після, не віддає Electron-event у renderer. Зараз реальний лише
  `config:get`; `config:update` — SHELL-02, агент/урок — SHELL-03, `lesson:check` — AGENT-05;
  `board:command-result` уже повертає `{ accepted: false }` (pending-запитів ще немає).
- **Збірка:** main і preload бандлять `@tutor/contracts` і `zod` (контракти — TS-джерела;
  sandboxed preload може `require` лише `electron`). Renderer підключає `excalidrawAssets()`.
- **Прапорці (ADR 0001):** на Linux `WaylandWindowDecorations` (якщо `board.waylandWindowDecorations`),
  `--ozone-platform=x11` — лише з `board.x11Compat`; `--ozone-platform` з командного рядка має
  пріоритет. Конфіг поки читається мінімально (`<userData>/config.json`, без запису; невалідний
  файл → дефолти й попередження без значень). Повний завантажувач — SHELL-02.

## Наслідки

- **ui-pet (UI-01):** CSP задає main; `<meta>` в `index.html` можна прибрати або тримати не
  ширшим (зараз у ньому немає `blob:` для `img-src` — Excalidraw його потребує). Тип
  `TutorBridge` експортується з `src/preload/bridge.ts` для оголошення `window.tutor`.
  React-плагін Vite додається разом з React у UI-01.
- **SHELL-02:** замінити `startup-config.ts` повним завантажувачем, реалізувати `config:update`.
- **qa:** e2e на Playwright-Electron може спиратися на ту саму політику; smoke-раннер лишається
  швидкою перевіркою старту.
- **Перевірити пізніше:** справжній X11/XWayland локально (на стенді XWayland-сокет не
  відповідав; у CI X11 — під Xvfb), Windows/macOS-старт (CI їх не запускає).
- **Середовище агентів:** у пісочниці агента GPU-процес не стартує — раннер має `--disable-gpu`.
