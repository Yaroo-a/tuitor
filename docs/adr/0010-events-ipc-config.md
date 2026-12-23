# 0010. Контракти шини подій, IPC і конфігурації застосунку

- Статус: запропоновано
- Задача: CONTRACT-02
- Дата: 2026-12-21

## Контекст

Після завершення контрактів дошки (ADR 0004), MCP/провайдера (ADR 0006, ADR 0009), SQLite (ADR 0007) та уроку/навчання (ADR 0008) потрібно зафіксувати межі `events.ts`, `ipc.ts` і `config.ts` у `packages/contracts`, необхідні для SHELL-02, SHELL-04, AGENT-01/03/05, UI-05 і PET-02.

Обмеження зі `SPEC.md`, `CLAUDE.md`, `QUESTIONS.md` і попередніх ADR:

- Жодного хардкоду Moodle URL, предметів/курсів, особистих шляхів, профілів CLI або шляхів до адаптерів.
- Жодного голосу (ні TTS, ні STT, ні полів під нього).
- Без фонових викликів моделі; до моделі йде лише одне зображення — фрейм відповіді при «Перевір» або явний `get_slide_image`. Renderer не повинен мати змоги надіслати довільне зображення.
- Секретні поля (зокрема FRED API-ключ із `QUESTIONS.md` п.3) зберігаються поза репо, ніколи не логуються і не повертаються в renderer.
- Усі обʼєкти закриті (`z.strictObject`), без Node/DOM-глобалів (`lib: ["ES2023"]`, `types: []`).

## Варіанти

### 1. Зображення при «Перевір» і `agent:prompt`

1. **Текстові блоки з renderer (`RendererPromptBlock`) + знімок фрейму в main** — `agent:prompt` приймає лише `{ type: 'text', text }`. На `lesson:check` main перевіряє структуровану відповідь кодом, а для `freehand` сам запитує `snapshotFrame` через `board:command`, додає PNG і шле в ACP-сесію.
2. Дозволити `PromptContentBlock` (разом із `image`) прямо в `agent:prompt` — відхилено, бо дозволяє renderer обійти правило «одне зображення — лише фрейм відповіді».

### 2. Реєстр IPC для preload

1. **Єдиний обʼєкт `ipcChannels`** (`channel -> { kind, description, request, response }`, де для `push` `request` — payload main→renderer, `response: null`) — прозоро мапиться на типізований `preload`, валідатори `parseIpcRequest`/`parseIpcResponse` і JSON Schema (`schemas/ipc.schema.json`).
2. Окремі таблиці `invokeChannels` та `pushChannels` — дублюють утиліти й ускладнюють єдиний список каналів.

### 3. Проксі `BoardApi` від MCP (main) до `<Board/>` (renderer)

1. **Пара `board:command` (push) + `board:command-result` (invoke)** з `requestId` — відповідає моделі безпеки Electron (`contextIsolation`, main не викликає `ipcRenderer.invoke`).
2. Спроба викликати методи дошки безпосередньо в main — неможлива, бо Excalidraw/DOM живе в renderer.

### 4. Зберігання й показ секрету FRED API-ключа

1. **`dataSources.fredApiKey` у `AppConfig` + `SECRET_CONFIG_PATHS` + `redactConfigSecrets()` + `RedactedAppConfig` (`hasFredApiKey: boolean`)** — схема описує опційне поле, але `config:get` і `config:update` повертають лише `RedactedAppConfig`, а реалізація SHELL-02 зобовʼязана тримати значення поза репо (OS keyring / зовнішнє сховище секретів) і не писати його в логи.
2. Повертати сирий `fredApiKey` у renderer — відхилено з міркувань безпеки.

### 5. Дефолти `libraryPath`, `moodleUrl`, `providers`

1. **`libraryPath` і `moodleUrl` опційні без дефолтів; `courses: []`; `providers: {}`** + хелпери `buildAntigravityProviderConfig` / `buildClaudeCodeProviderConfig`, які делегують у пресети `provider.ts` (`antigravityCommand`, `claudeCodeCommand`, `PROVIDER_SESSION_DEFAULTS`).
2. Підставляти прикладові URL/шляхи або дефолтні шляхи в `AppConfig` — відхилено (порушує заборону хардкоду).

### 6. Безпека провайдерів у IPC (`config:update` / `config:get`)

1. **`ProvidersConfigPatch` і `RedactedProvidersConfig` без `command`/`args`/`env`** — renderer може передавати лише `provider` (id з enum), `thoughtLevel`, обмежені `timeouts` та абсолютні шляхи (`profileDir` для `antigravity`; `adapterEntry`, опційні `configDir`/`claudeExecutable` для `claude-code`). Main збирає команди виключно через пресети (`buildAntigravityProviderConfig` / `buildClaudeCodeProviderConfig`). `RedactedAppConfig.providers` повертає лише безпечні поля й `configured: boolean` (без `command`, `args`, `env`).
2. Дозволити renderer записувати `ProviderConfig` (`command`/`args`/`env`) через `config:update` — відхилено, бо XSS у renderer перетворюється на RCE (`{ command: "node", args: ["-e", "..."] }`, `NODE_OPTIONS`, `LD_PRELOAD`).

## Рішення

### `events.ts` — шина подій (12 подій)

Усі події — `z.strictObject` із `timestamp: IsoTimestamp` (UTC, мілісекунди, повторне використання з `db/rows.ts`), дискриміновані за `type`:

- **7 подій пета (`PetEvent`):** `task_correct`, `task_wrong`, `stuck`, `hint_used` (`level: HintStepLevel`, без `'none'`), `concept_mastered`, `concept_fading`, `lesson_done` (інваріант `tasksCorrect <= tasksTotal`). `lessonId` опційний для завдань, що виконуються в щоденній сесії повторення.
- **5 службових подій (`ServiceEvent`):** `sync_done`, `limit_reached`, `lesson_stage_changed` (інваріант `stageIndex < stageCount`), `plan_updated`, **`moodle_relogin_required`**.
  - `moodle_relogin_required` додано понад базовий перелік із 4 подій, бо SPEC («Якщо сесія злітає, користувач перелогінюється вручну») і `TASKS.md` (INGEST-02) прямо вимагають цю подію для сповіщення UI без падіння синку.
- Загальний union `AppEvent` + type guards `isPetEvent` і `isServiceEvent`.

### `ipc.ts` — мінімальний реєстр каналів для M1 (12 каналів)

| Канал                  | Kind     | Request (для `push` — payload main→renderer)        | Response               | Призначення                                                              |
| ---------------------- | -------- | --------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------ |
| `config:get`           | `invoke` | `{}`                                                | `RedactedAppConfig`    | Читання конфігу без секретів                                             |
| `config:update`        | `invoke` | `{ patch: AppConfigPatch }`                         | `RedactedAppConfig`    | Часткове оновлення конфігу; секрети зберігаються поза репо               |
| `app:event`            | `push`   | `AppEvent`                                          | `null`                 | Ретрансляція шини подій main → renderer                                  |
| `agent:event`          | `push`   | `{ sessionId, event: AgentSessionEvent }`           | `null`                 | Стрім подій ACP-сесії (AGENT-01)                                         |
| `agent:prompt`         | `invoke` | `{ sessionId, blocks: RendererPromptBlock[] }`      | `PromptResult`         | Текстовий запит студента (зображення заборонені з renderer)              |
| `agent:cancel`         | `invoke` | `{ sessionId }`                                     | `{ cancelled }`        | Скасування активного ходу ACP-сесії                                      |
| `board:command`        | `push`   | `{ requestId, command: BoardCommand }`              | `null`                 | Проксі `BoardApi` (`add`/`update`/`annotate`/`snapshotFrame`) у renderer |
| `board:command-result` | `invoke` | `{ requestId, result: BoardCommandResult }`         | `{ accepted }`         | Повернення результату/помилки `BoardApi` у main                          |
| `lesson:start`         | `invoke` | `{ courseId, templateId?, mode?, title? }`          | `LessonStartResponse`  | Старт уроку (M1)                                                         |
| `lesson:stop`          | `invoke` | `{ lessonId }`                                      | `{ saved }`            | Зупинка й збереження уроку                                               |
| `lesson:check`         | `invoke` | `{ lessonId, taskId, frameId, confidence, answer }` | `{ verdict: Verdict }` | «Перевір»: код для структурованих, snapshot у main для `freehand`        |
| `lesson:verdict`       | `push`   | `{ lessonId, verdict: Verdict }`                    | `null`                 | У M1 не надсилається; вердикт у відповіді `lesson:check` (ADR 0015)      |

Main володіє шиною подій: renderer не може напряму емітити доменні події (наприклад `concept_mastered` чи `sync_done`), а лише надсилає типізовані команди через `invoke`.

#### Вимоги до хоста (main) для IPC-каналів

- **`board:command-result`:** main приймає результат лише для активного очікуваного (pending) `requestId` і **лише один раз** (після першої валідної відповіді запис видаляється; невідомі, прострочені або повторні `requestId` відхиляються з `{ accepted: false }`).
- **`agent:prompt` і `agent:cancel`:** main зобовʼязаний перевірити, що `sessionId` збігається з активною сесією (застарілі або невідомі `sessionId` відхиляються).
- **`config:update`:** renderer передає `AppConfigPatch` із `ProvidersConfigPatch` (без `command`/`args`/`env`); main будує фактичні `ProviderConfig` виключно через пресети `buildAntigravityProviderConfig` / `buildClaudeCodeProviderConfig` (`antigravityCommand`, `claudeCodeCommand`).

### `config.ts` — конфігурація з безпечними дефолтами

- `schemaVersion`: `1`.
- `libraryPath`: `AbsolutePath`, опційний, без дефолту.
- `moodleUrl`: `MoodleUrl` (**лише `https`**, без вбудованих облікових даних `user:pass@` і фрагментів `#`, шлях дозволено), опційний, без дефолту.
- `courses`: `CourseConfig[]`, дефолт `[]`; кожен курс може мати `moodleCourseId`, `syllabusPath`, `manualDeadlines` (`QUESTIONS.md` п.12). Унікальні id курсів і дедлайнів.
- `provider`: `ProviderId`, дефолт `'antigravity'`.
- `providers`: повний `ProvidersConfig` живе лише в main (закритий обʼєкт із опційними ключами `antigravity`, `claude-code`, `codex`, дефолт `{}`; перевіряє збіг ключа і `entry.id`). Для створення ізольованих записів експортуються `buildAntigravityProviderConfig` та `buildClaudeCodeProviderConfig`, які вимагають явні `profileDir` / `adapterEntry` з конфігу.
  - Renderer отримує лише **`RedactedProvidersConfig`** (`id`, `configured: boolean`, безпечні `AbsolutePath`-шляхи, `thoughtLevel`, `timeouts`, `mcpTransport` — **без `command`, `args` і `env`**).
  - Renderer надсилає лише **`ProvidersConfigPatch`** (`thoughtLevel`, обмежені `timeouts`, `AbsolutePath`-шляхи `profileDir` / `adapterEntry` / опційні `configDir` та `claudeExecutable` — **без `command`, `args` і `env`**).
- `hotkeys`: дефолти з `QUESTIONS.md` п.15 (`CommandOrControl+Enter`, `CommandOrControl+H`, `CommandOrControl+\`, `CommandOrControl+Z`), перевірка унікальності (без урахування регістру) і відсутності керівних символів.
- `theme`: `'light' | 'dark' | 'system'`, дефолт `'system'`.
- `board`: `{ x11Compat: false, waylandWindowDecorations: true }` (ADR 0001).
- `dataSources`: `{ fredApiKey?: string }` — позначено як секрет (`SECRET_CONFIG_PATHS`), зберігається поза репо, не логується; `redactConfigSecrets()` замінює його на `hasFredApiKey: boolean`.
- `learning`: ваги доказів і пороги FSRS із `QUESTIONS.md` п.1 (`firstAttempt: 25`, `hint: 15`, `direction: 8`, `solvedStep: 3`, `wrong: -15`, `desiredRetention: 0.9`, `fadingThreshold: 0.85`, `masteredUnderstanding: 80`, `propagationFailureStreak: 3`; інваріант `fadingThreshold <= desiredRetention`).
- `AppConfigPatch`: явні часткові `strictObject`-схеми (`null` очищує `libraryPath`, `moodleUrl`, `fredApiKey`, `configDir`, `claudeExecutable`); `providers` використовує `ProvidersConfigPatch`. Після злиття main будує команди через пресети і повторно парсить `AppConfig`.

### JSON Schema та drift-тести

У `src/json-schema.ts` додано `eventsSchemas`/`eventsJsonSchemas()`, `ipcJsonSchemas()`, `configSchemas`/`configJsonSchemas()` (включно з `ProvidersConfigPatch` і `RedactedProvidersConfig`); у `src/json-schema.test.ts` — drift-тести на `../schemas/{events,ipc,config}.schema.json` і структурні перевірки (закриті обʼєкти, окрім `propertyNames`-обмежених `env`-мап; текстовий `agent:prompt`; відсутність `fredApiKey`, `command`, `args`, `env` у `RedactedAppConfig` та `command`, `args`, `env` у `AppConfigPatch`).

## Наслідки

- **Оркестратор:** після встановлення залежностей прогнати `pnpm --filter @tutor/contracts gen:schemas`, щоб оновити `schemas/config.schema.json` і `schemas/ipc.schema.json` (раніше створені також `events.schema.json`), і запустити `pnpm -r typecheck lint test`.
- **architect (SHELL-02/03/04):** завантаження й валідація конфігу з `userData`, винесення `SECRET_CONFIG_PATHS` у OS keyring / зовнішнє сховище секретів, збирання `ProviderConfig` із `ProvidersConfigPatch` виключно через пресети, повторна валідація `AppConfig` після мерджу `AppConfigPatch`, одноразова перевірка pending `requestId` для `board:command-result`, перевірка активного `sessionId` для `agent:prompt`/`agent:cancel`, типізований preload на основі `ipcChannels` і `parseIpcRequest`/`parseIpcResponse`.
- **agent-bridge (AGENT-01/03/05):** приєднатися до `agent:event`/`agent:prompt`/`agent:cancel`, проксувати `BoardApi` через `board:command`/`board:command-result`, у `lesson:check` робити `snapshotFrame` лише для `freehand` і прикріплювати PNG виключно в main.
- **ui-pet (UI-05, PET-02):** підписка пета й UI на `app:event`; редактор налаштувань працює з `RedactedAppConfig` (без `command`/`args`/`env`) та `AppConfigPatch` (`ProvidersConfigPatch`).
- **Канали M2/M3 (синк, матеріали, серії даних, карта/план курсу, щоденне повторення):** додаватимуться окремими `contract-change` PR у міру потреби відповідних задач.
