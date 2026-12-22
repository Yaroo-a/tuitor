# 0012. Хост сервісів у main: MCP-процес, канал дошки, SQLite під Electron, завершення

- Статус: запропоновано
- Задача: SHELL-03
- Дата: 2026-12-22

## Контекст

SHELL-03 збирає в main те, що досі жило окремо: SQLite (STORE-01), наш MCP-сервер (AGENT-03), ACP-сесію
(AGENT-01/02), брокер дошки й IPC (SHELL-02). Обмеження:

- MCP-сервер запускає **агент** як stdio-дочірній процес (ADR 0002), тобто він живе поза main, а дошка — у
  renderer, з яким говорить лише main. Інструментам дошки потрібен канал MCP-процес ↔ main.
- Без хардкоду шляхів; без 0.0.0.0; renderer без Node; без фонових викликів моделі.
- `better-sqlite3` — нативний addon; тести пакетів ідуть на системному Node, застосунок — в Electron 45.
- Закриття вікна не має лишати процесів CLI; падіння CLI — подія в UI, застосунок живий.

## Варіанти

### 1. Як MCP-процес дістається до дошки

1. **Локальний сокет main + токен сесії.** Unix domain socket у свіжій теці `mkdtemp` (права 0700) / іменований
   pipe з випадковою назвою (Windows). Адресу й 32-байтовий токен main кладе в `env` опису MCP-сервера в
   `session/new`; процес читає й одразу видаляє їх із `process.env`. Плюси: працює для будь-якого агента, бо агент
   лише передає `env`; не TCP. Мінуси: токен проходить через агента (він і так запускає процес).
2. Додатковий stdio-канал (fd 3). Агент створює процес сам і не дає нам додаткових fd — неможливо.
3. HTTP MCP на loopback, який хостить main. Не всі агенти підтримують HTTP MCP (ADR 0002 гарантує лише stdio),
   і це TCP-порт на машині.

### 2. Як запускати MCP-сервер без системного Node

1. **Той самий бінарник Electron у режимі Node:** `command = process.execPath`,
   `args = [<out/main>/mcp-server.js]`, `env.ELECTRON_RUN_AS_NODE = 1`. Шлях виводиться з розташування бандла
   (`__dirname`), у пакованому застосунку — з `app.asar` (Electron у режимі Node читає asar).
2. Системний `node` — у студента його може не бути.

### 3. `better-sqlite3` під Electron

1. **Node-API prebuild без перезбірки.** `better-sqlite3@13.2.0` — Node-API addon (`node-addon-api`) з
   prebuild-ами для linux/win32/darwin × x64/arm64 у самому пакеті; Node-API стабільний між Node і Electron.
   Виміряно: той самий `.node` відкривається в Electron 45.8.2 (`process.versions.modules = 150`), SQLite 3.54.1,
   FTS5 є. Тести на системному Node не чіпаються.
2. `@electron/rebuild` під ABI Electron. Для Node-API-модуля це нічого не змінює, але перезаписує бінарник у
   `node_modules` → ламає тести на Node (або потребує окремої копії модуля), і додає завантаження заголовків
   Electron у збірку.

## Рішення

- **Порядок старту** (`src/main/index.ts`, `src/main/service-host.ts`): конфіг (до `ready`) → файл-лог →
  `ready`: безпека сесії, IPC → `ServiceHost.start()`: SQLite у `userData/tutor.sqlite` + міграції → канал дошки
  слухає → вікно. ACP-сесія **не** стартує сама: лише `ServiceHost.startSession()` (виклик із флоу уроку за дією
  студента). Одна сесія одночасно.
- **Канал дошки** (`board-ipc-server.ts`, `board-ipc-protocol.ts`, `mcp/board-client.ts`) — варіант 1.1:
  рядки JSON (`\n`), zod на обох кінцях; `hello{token}` першим рядком за ≤5 с, порівняння `timingSafeEqual`;
  `command{requestId, command}` валідується контрактом `BoardCommand` і йде в брокер SHELL-02 → renderer;
  відповідь `result{requestId, result}`. Ліміти рядка: 1 MiB до main, 16 MiB від main (PNG фрейму). Новий токен
  на кожну сесію; `revokeSession` рве всі зʼєднання. Помилки брокера (`BoardCommandError`: таймаут, вікно
  закрите) і відсутність вікна стають результатом `{ ok: false, error: internal }` — без unhandled rejection.
  Таймаут MCP-боку (20 с) більший за брокерний (15 с), тож відповідає main. Це внутрішній протокол
  `apps/desktop` (обидва кінці тут), не контракт між пакетами.
- **MCP-процес** — варіант 2.1. Окремий вхід збірки `out/main/mcp-server.js` (`electron.vite.config.ts`).
  Тіло завантажується динамічним `import` в окремий чанк: `bin.ts` пакета `@tutor/mcp-server` сам стартує
  неналаштований сервер, коли `import.meta.url === argv[1]`; в окремому чанку це не так, тож на stdio говорить
  рівно один сервер. Перевірено вручну: `initialize` і `tools/call` дають по одній відповіді, stdout чистий,
  процес виходить, коли агент закриває stdin або main закриває канал.
- **SQLite** — варіант 3.1. `better-sqlite3` лишається external у бандлі main і є залежністю
  `@tutor/desktop`; SQL-міграції `@tutor/contracts` копіюються в `out/main/db/migrations/` плагіном збірки й
  читаються звідти (`loadMigrations(dir)`). Для пакування в `apps/desktop/package.json` → `build.asarUnpack`
  задано `**/node_modules/better-sqlite3/**` (`.node` не завантажується зсередини asar); міграції можуть лишатися
  в asar. CI `desktop-native` на 3 ОС збирає застосунок і відкриває БД з міграціями й FTS5 в Electron
  (`scripts/check-native-sqlite.mjs`). Збій SQLite логується й не валить застосунок (`status().storage = failed`).
  Якщо `libraryPath` задано — курси з конфігу синхронізуються в бібліотеку (`syncCoursesFromConfig`); погана
  бібліотека — запис у лог, не падіння. `config:update` тепер перевіряє `libraryPath` як наявну теку.
- **Завершення.** Закриття вікна → `stopSession()`: `cancel` (чекаємо ≤2 с) → `kill()` дерева CLI (група
  процесів / `taskkill /T`, agent-bridge) → відкликання каналу (MCP-процес виходить сам). `before-quit`
  тримає вихід до `ServiceHost.shutdown()` (сесія → канал → БД), максимум 10 с; повторні виклики чекають той
  самий stop. `SIGINT/SIGTERM` → `app.quit()`. Запасна сітка — синхронне вбивство дерев у `process.on('exit')`
  agent-bridge.
- **Падіння CLI** — наявна подія контракту `agent:event` з `process_exit {code, signal}` (сесія емітить її сама);
  хост реєструє `#active` до виклику `session.onEvent()`, щоб синхронний `process_exit` під час підписки не
  губився (сесія скидається, токен каналу відкликається, підписка знімається). Нова подія контракту не потрібна.
- **Лог** (`logger.ts`): `userData/logs/main.log`, ротація за розміром (1 MiB × 3 файли), права 0600/0700,
  синхронний запис, ніколи не кидає. Пишемо коди, шляхи полів, id — без значень конфігу, prompt-ів і токенів;
  токен каналу додатково замінюється на `[redacted]`, керівні символи екрануються. Помилки IPC, брокера, шини й
  конфігу (`ConfigLoadError`: код + шляхи полів) теж ідуть у цей лог.
- **IPC/безпека** (ревʼю SHELL-01): не-`IpcError` з handler-ів уже загортались у `[internal]` (SHELL-02),
  тепер ще й логуються у файл; помилки хоста мапляться в `invalid_session` / `invalid_request` / `internal`
  без деталей. Обробники дозволів перевіряють origin: дозвіл зі списку **і** запит від верхнього фрейму сторінки
  застосунку (`file:` з `out/renderer` або dev-сервер у dev); `data:`, `blob:`, підфрейми, чужі сторінки —
  відмова.
- **Тестовий шов e2e:** лише якщо застосунок не пакований і `TUTOR_E2E_HOOKS=1`, main кладе
  `globalThis.__tutorE2E` (`startSession`, `stopSession`, `status`) для Playwright `app.evaluate`. Причина:
  флоу уроку, який стартує сесію з UI (`lesson:start`), ще не підключений.

## Наслідки

- **agent-bridge (AGENT-04):** `bin.ts` варто прибрати автостарт за `import.meta.url` (або винести його в
  окремий файл без реекспорту з `index.ts`), щоб імпорт пакета не мав побічних ефектів; тоді динамічний
  `import` у `mcp/entry.ts` стане необовʼязковим. Ловлення `BoardCommandError` на боці main зроблено тут
  (`createBrokerCommandHandler`); MCP-бік уже перетворює `BoardBridgeError` на помилку інструмента.
  Також `SessionEventHub` наразі реплеїть лише `quota_update`: буферизація останнього `process_exit` для
  підписника, що приєднався після виходу CLI, закриє прогалину до підписки на боці емітера.
- **CONTRACT-07:** показ битого `config.json` у UI потребує події/стану `config_load_failed`; зараз
  `ConfigLoadError` лише в логу. Після контракту main шле її з `configStore.getLoadError()` при старті.
- **Флоу уроку (LESSON-01 у main / AGENT-05):** `lesson:start/stop` лишаються `not_implemented`; підключення —
  виклик `ServiceHost.startSession()` / `stopSession()` + раннер, що отримує результати інструментів
  (CONTRACT-08).
- **qa:** e2e хоста лежить у `scripts/e2e/` (зона `e2e/` належить qa) і запускається `pnpm e2e:shell`; його
  можна перенести в `e2e/specs/`. Для пошуку процесів використано `ps` / `Get-CimInstance`.
- **Ризик пакування (Electron fuse `RunAsNode`):** MCP-сервер запускається через
  `<process.execPath> out/main/mcp-server.js` із `ELECTRON_RUN_AS_NODE=1`, тож fuse `RunAsNode` **має
  лишатися увімкненим**. Якщо вимкнути його в конфігурації hardening (`@electron/fuses`), MCP-сервер не
  стартує й інструменти дошки перестануть працювати в пакованому застосунку. Якщо політика безпеки колись
  вимагатиме вимкнути `RunAsNode`, знадобиться альтернативний спосіб запуску (окремий бінарник Node у бандлі
  або інший транспорт без `ELECTRON_RUN_AS_NODE=1`). `asarUnpack` для `better-sqlite3` уже в `package.json`.
- **Перевірити пізніше:** Windows/macOS e2e (закриття вікна на macOS не завершує застосунок, але сесію
  зупиняє); реальні `agy`/Claude з каналом дошки (передача `env` MCP-серверу) — ручний прогін QA-02.
