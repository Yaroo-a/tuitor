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

## Доповнення (SHELL-02): завантажувач конфігу, шина подій, посилення IPC і dev-CSP

- **Дата:** 2026-12-22
- **Завантажувач конфігу (`src/main/config-store.ts`):**
  - `startup-config.ts` делегує до `loadConfigFile` із `ConfigStore`. Завантаження лишається синхронним перед `app.ready`, щоб прапорці Chromium з ADR 0001 застосовувалися до старту.
  - Невалідний JSON, нечитабельний файл або порушення схеми `AppConfig` дають `DEFAULT_APP_CONFIG` у памʼяті й типізований `ConfigLoadError` (лише шляхи полів, без значень/секретів), логуються у `stderr` **один раз** під час `configStore.load()` і **не модифікують** зламаний файл на диску. Доставка `loadError` у renderer потребує нової події в контракті та буде реалізована у **CONTRACT-07 + SHELL-03**.
  - Перед першим перезаписом зламаного файлу через `config:update` робиться резервна копія `<config.json>.bak` (якщо `.bak` уже існує — `<config.json>.bak.<timestamp>`, без перезапису попереднього бекапу). Якщо копіювання не вдалося — запис скасовується.
  - Запис атомарний: тимчасовий файл у тій самій теці з правами `0o600`, `fsync`, потім `rename`.
  - Секрет `dataSources.fredApiKey` лишається в main; `config:get` і `config:update` повертають виключно `redactConfigSecrets(...)`.
  - Шляхи провайдера з renderer (`profileDir`, `adapterEntry`, `configDir`, `claudeExecutable`) перевіряються в main (`statSync` + `accessSync`: існування, тип, читабельність або виконуваність на POSIX; на Windows для `claudeExecutable` перевіряється регулярний читабельний файл). Команди провайдерів будуються виключно через `buildAntigravityProviderConfig` / `buildClaudeCodeProviderConfig`.
- **Шина подій (`src/main/event-bus.ts`):**
  - Типізована за контрактом `AppEvent` (zod-валідація на `emit`, ізоляція винятків слухачів) і ретрансляція main → renderer через `sendPush(webContents, 'app:event', ...)`.
  - За ADR 0010 канал `app:event` — **лише main → renderer**: renderer не може напряму емітити доменні події (`concept_mastered`, `sync_done` тощо), а передає лише типізовані `invoke`-команди (`config:update`, `agent:*`, `board:command-result`, `lesson:*`).
- **Вимоги до IPC-хоста (`src/main/ipc.ts`, `src/main/board-command-broker.ts`, `src/main/handlers.ts`):**
  - `board:command-result` приймається лише для активного pending `requestId` і **один раз** (запис видаляється до `resolve`); невідомі, повторні й прострочені/пізні відповіді повертають `{ accepted: false }` і логуються в `stderr` із санітизацією керівних символів.
  - `BoardCommandBroker` завжди вимагає скінченний додатний таймаут (`DEFAULT_BOARD_COMMAND_TIMEOUT_MS = 15_000`, явно передається в `index.ts`); некоректні значення (`<= 0`, `NaN`, `Infinity`) відхиляються через `RangeError`. По таймауту або при `dispose()` (закриття вікна / завершення застосунку) pending-запис видаляється, таймер очищається, а Promise відхиляється (`BoardCommandError`: `'timeout'` / `'cancelled'`).
  - `agent:prompt` і `agent:cancel` перевіряють збіг із активним `sessionId` (інакше `IpcError('invalid_session', ...)`).
  - Будь-які не-`IpcError` винятки з handler-ів перехоплюються в `handleInvoke`, логуються в `stderr` і повертаються в renderer як узагальнений `IpcError('internal', ...)`, без витоку внутрішніх повідомлень.
- **Dev-CSP (`src/main/security.ts`, `src/main/window.ts`, `src/main/index.ts`):**
  - Прод-заголовок `CONTENT_SECURITY_POLICY` незмінний: `script-src 'self'`, без `'unsafe-inline'` і без будь-яких `http(s)`/`ws(s)`/`*` (`style-src 'self' 'unsafe-inline'` лишається для inline-стилів Excalidraw).
  - У dev-режимі `generateCspNonce()` генерує криптографічно випадковий nonce (`crypto.randomBytes(16).toString('base64')`) на кожне завантаження `mainFrame` через `createDevCspNonceSource()`, який кешує nonce за `webContentsId` для підресурсів цього завантаження і очищається при закритті вікна.
  - `buildDevContentSecurityPolicy(devOrigin, scriptNonce?)` застосовується в `webRequest.onHeadersReceived` **лише** для точного loopback-origin (`http:` + `ws:` для HMR) і **ніколи не містить `'unsafe-inline'` у `script-src`**: із `scriptNonce` формує `script-src 'self' <devOrigin> 'nonce-<value>'`, без нього — `script-src 'self' <devOrigin>`.
  - `webRequest.onHeadersReceived` змінює лише HTTP-заголовки, тому main не може підставити атрибут `nonce` у тіло dev-HTML від Vite без перехоплення всього loopback `http:`-трафіку (`protocol.handle('http', ...)`). Зараз `@vitejs/plugin-react` ще не підключений і в `src/renderer/index.html` немає inline-`<script>`, тож dev працює без `'unsafe-inline'`. Коли `UI-01` підключить `@vitejs/plugin-react` (inline React Refresh preamble), Vite має отримати nonce для preamble (наприклад, через `html.cspNonce` / dev-плагін Vite) або інший механізм без `'unsafe-inline'`.
  - Будь-який наявний заголовок `content-security-policy` від dev-сервера видаляється перед встановленням заголовка з main.
- **Прийнятий залишковий ризик (`config:update` / шляхи провайдерів):**
  - Renderer може змінювати `claudeExecutable` і `adapterEntry` (а також `profileDir` і `configDir`) через `config:update` за умови перевірки в main (`statSync` + `accessSync`). Довільні `command`, `args` і `env` лишаються забороненими.
  - Залишкові ризики — перевірка лише `X_OK`/читабельного регулярного файлу (без перевірки цілісності чи походження бінарника), TOCTOU між перевіркою і запуском процесу, а також перехід за символьними посиланнями (`statSync` розкриває symlink) — **свідомо прийняті** для локального однокористувацького desktop-застосунку.
  - Перевірка `libraryPath` додається в **SHELL-03**.
- **Наслідки / follow-ups (поза межами SHELL-02, потрібен `contract-change` у `packages/contracts`):**
  - **CONTRACT-07 + SHELL-03:** додати `config_changed` і `config_error` у `ServiceEvent` (або окремий статус-канал `config:status`), щоб помилки завантаження `config.json` і оновлення конфігу доставлялися безпосередньо в UI через `app:event`.
  - Додати канал вибору шляхів (`dialog:pick-path`) у `ipcChannels`, якщо потрібен нативний файловий діалог у `UI-05`.
  - Винести `dataSources.fredApiKey` у OS keyring / зовнішнє сховище секретів (зараз зберігається лише у файлі `userData/config.json` із правами `0o600` і ніколи не логується / не віддається в renderer).
  - **ui-pet (UI-01):** при підключенні `@vitejs/plugin-react` прибрати `<meta http-equiv="Content-Security-Policy">` із `src/renderer/index.html` (він дублює і звужує dev-CSP із main) і узгодити підстановку nonce у React Refresh preamble без `'unsafe-inline'`.
