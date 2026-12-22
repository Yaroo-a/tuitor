# 0013. Поля вводу числової відповіді, допуск повторення і стан збою конфігу

- Статус: запропоновано
- Задача: CONTRACT-07
- Дата: 2026-12-22

## Контекст

Після ревʼю CHECK-01 і SHELL-02 накопичилися три невеликі зміни контрактів (`contract-change`), які потрібні до повного підключення раннера LESSON-01 та renderer UI:

1. `AnswerValue` (`check: 'number'`) містить лише розпарсене число `value`. Щоб не втрачати точний текст і одиницю вимірювання, які ввів студент (діагностика помилок формату/одиниць, історія спроб), потрібні опційні поля `raw` та `unit`. Парсинг рядка й порівняння одиниць за правилом SPEC («що можна перевірити кодом — перевіряє код») залишаються в `@tutor/checkers`, а не в контракті.
2. `NumberReviewItem` не мав поля `tolerance`, хоча `NumberMicroTask` його має, і `@tutor/checkers` уже приймає обидва типи через `NumberTask = NumberMicroTask | NumberReviewItem`. Потрібне опційне `tolerance` зі спільною схемою, щоб не дублювати правила.
3. `apps/desktop/src/main/config-store.ts` у разі нечитабельного або невалідного `config.json` переходить на `DEFAULT_APP_CONFIG` і формує `ConfigLoadError` (`config_unreadable | config_invalid_json | config_invalid_schema`), але renderer не має контрактного способу дізнатися про збій — ні через шину подій, ні при пізньому підключенні (on demand). У payload заборонено передавати шлях до файлу, сирі повідомлення парсера або вміст конфігу (ризик витоку секретів і домашнього каталогу).

Обмеження: зворотно-сумісна зміна (усі нові поля опційні; наявні поля не змінюють тип і не стають обовʼязковими; споживачі не мають ламатися на етапі компіляції). Не зараз (поза межами CONTRACT-07): `code/params` у `VerdictComment` (разом з i18n) і multiple choice.

## Варіанти

### 1. Розміщення спільних числових атомів (`NumberUnit`, `NumberRawInput`, `NumberTolerance`)

1. **У `packages/contracts/src/board.ts` (обрано).** І `lesson.ts`, і `learning.ts`, і `db/rows.ts` уже імпортують із `./board.js`, а `board.ts` не імпортує жоден із них — циклічних залежностей немає. Усі числові атоми (`AnswerValue`, `NumberUnit`, `NumberRawInput`, `NumberTolerance`) лежать в одному місці.
2. Окремий файл `numeric.ts` — зайва модульна одиниця заради трьох коротких схем.

### 2. Читання стану збою завантаження конфігу на вимогу (on demand)

1. **Опційне поле `loadError?: ConfigLoadErrorState` безпосередньо в `RedactedAppConfig` (обрано).**
   - Плюси: не додає нового IPC-каналу, тому `InvokeHandlers` у `apps/desktop/src/main/ipc.ts` (вимагає по одному handler на кожен invoke-канал) не ламається на етапі компіляції; `RedactedAppConfig.safeParse(response)` у `apps/desktop/src/main/ipc.test.ts` та `e2e/specs/app-start.e2e.ts` проходить і за відсутності, і за наявності `loadError`.
   - Мінуси: `config:update` теж використовує `RedactedAppConfig`, тож технічно допускає опційне `loadError` у відповіді (на практиці успішний `ConfigStore.update()` скидає `this.loadError = null`, тому поле не передається).
2. Окрема схема `ConfigGetResponse = RedactedAppConfig.extend({ loadError: ConfigLoadErrorState.optional() })` для `config:get` — чистіша семантично для `config:update`, але `RedactedAppConfig.safeParse(response)` у `e2e/specs/app-start.e2e.ts:44` і `apps/desktop/src/main/ipc.test.ts:106` падатиме щоразу, коли `config:get` реально поверне `loadError` (бо `RedactedAppConfig` — `strictObject`).
3. Новий invoke-канал (наприклад, `config:get-load-error`) — одразу ламає компіляцію `apps/desktop/src/main/handlers.ts` через мапований тип `InvokeHandlers`.

### 3. Розміщення `ConfigLoadErrorReason` і `ConfigLoadErrorState`

1. **У `packages/contracts/src/config.ts` з імпортом у `events.ts` (обрано).** `config.ts` не імпортує `events.ts`, тож залежність ациклічна; `ConfigLoadErrorReason` визначається один раз і перевикористовується в `RedactedAppConfig.loadError` та `ConfigLoadFailedEvent`.
2. У `events.ts` з імпортом у `config.ts` — гірше семантично (семантика конфігу жила б у шині подій).

### 4. Подія `config_load_failed` у `ServiceEvent` / `AppEvent`

Перевірено всіх споживачів у монорепо (`packages/`, `apps/`, `e2e/`): жоден не має вичерпного `switch` по `event.type` або `Record<ServiceEventType | AppEventType, ...>`. `EventBus` використовує динамічний `Map<AppEventType, ...>`, а `packages/ui/src/chat/chat-store.ts` перемикається по `AgentSessionEvent`, не по `AppEvent`. Тому додавання `'config_load_failed'` у `SERVICE_EVENT_TYPES`, `ServiceEvent` і `AppEvent` безпечне.

## Рішення

1. **`packages/contracts/src/board.ts`:**
   - Додано експортовані схеми й типи `NumberUnit` (`z.string().trim().min(1).max(32)`), `NumberRawInput` (`z.string().trim().min(1).max(64)`) і `NumberTolerance` (`z.number().min(0)`).
   - `AnswerFramePrimitive` (гілка `number`) перевикористовує `NumberUnit.optional()` (з попереднім описом).
   - `AnswerValue` (гілка `number`) отримала опційні `raw: NumberRawInput.optional()` та `unit: NumberUnit.optional()`. `value` лишається розпарсеним скінченним числом. У JSDoc зафіксовано, що парсинг рядка та нормалізація/порівняння одиниць живуть у `@tutor/checkers`, а не в контракті.
2. **`packages/contracts/src/lesson.ts`, `learning.ts`, `db/rows.ts`:**
   - `NumberMicroTask`, `NumberReviewItem` і `NumberReviewPayload` перевикористовують спільні `NumberUnit.optional()` та `NumberTolerance.optional()`.
   - Задокументовано, що за відсутності `tolerance` `@tutor/checkers` застосовує свій задокументований дефолтний фолбек (`defaultRelativeTolerance * |expected|` для ненульових очікуваних значень і `defaultAbsoluteTolerance` для `0`; див. `packages/checkers/src/types.ts`).
3. **`packages/contracts/src/config.ts`, `events.ts`, `ipc.ts`:**
   - Додано `CONFIG_LOAD_ERROR_REASONS` / `ConfigLoadErrorReason` зі значеннями, що точно відповідають `ConfigLoadErrorCode` у `config-store.ts`: `'config_unreadable'`, `'config_invalid_json'`, `'config_invalid_schema'`.
   - Додано `ConfigLoadErrorState = z.strictObject({ reason: ConfigLoadErrorReason, backupWritten: z.boolean().optional() })`.
   - До `RedactedAppConfig` додано опційне `loadError: ConfigLoadErrorState.optional()`. Оновлено опис `ipcChannels['config:get']`.
   - До `SERVICE_EVENT_TYPES`, `ServiceEvent` та `AppEvent` додано `ConfigLoadFailedEvent` (`type: 'config_load_failed'`, `timestamp`, `reason`, опційне `backupWritten`). Жодних `path`, `paths`, `message` чи вмісту конфігу; `strictObject` відхиляє зайві ключі.
4. **`packages/contracts/src/json-schema.ts`:**
   - Додано `ConfigLoadFailedEvent` до `eventsSchemas` та `ConfigLoadErrorReason`, `ConfigLoadErrorState` до `configSchemas`.

## Наслідки

Що має зробити кожен споживач у своїх окремих задачах:

- **Оркестратор (`@tutor/contracts` schemas):** перегенерувати комітнуті `packages/contracts/schemas/*.json` командою `pnpm --filter @tutor/contracts gen:schemas` (оновлено контракти `board`, `lesson`, `learning`, `config`, `events`, `ipc`; `json-schema.test.ts` не пройде до регенерації).
- **`learning-engine` (`packages/checkers`):**
  - Оновити два тести в `packages/checkers/src/checkers.test.ts`, які перевіряли відсутність ключа `tolerance` у `NumberReviewItem`: рядок 634 (`expectZodError(() => parseCheckableTask({ ...review, tolerance: 0.1 }))`) та рядок 699 (`['review item with extra tolerance key', { ...numberReviewItem(), tolerance: 0.1 }]`) — тепер валідне `tolerance` має прийматись, а відхилятись має лише невалідне (наприклад, відʼємне).
  - Код `packages/checkers/src/number.ts` (рядок 224) і `types.ts` компіляційно сумісні одразу (`'tolerance' in parsedTask ? parsedTask.tolerance : undefined`). За потреби в майбутньому `checkNumber` може читати опційні `parsedAnswer.raw` / `parsedAnswer.unit` (наприклад, для перевірки одиниць або кращої діагностики).
- **`architect` (`apps/desktop/src/main`, SHELL-03):**
  - Після `configStore.load()` за наявності `configStore.getLoadError()` емітити в `EventBus` подію `config_load_failed` із `{ reason: error.code }` (і `backupWritten`, якщо бекап було створено). Не передавати `error.paths`, `error.message` або шлях до файлу.
  - В обробнику `config:get` (`apps/desktop/src/main/handlers.ts`) додавати `loadError: { reason: error.code, ... }` до результату `getRedactedConfig()`, якщо `configStore.getLoadError() !== null`.
  - Після `config:update` `ConfigStore` очищає `loadError`, тож поле в результаті `config:update` лишається відсутнім.
  - Під час `config:update` продовжувати перевірку `libraryPath` та шляхів провайдерів у main.
- **`ui-pet` (`apps/desktop/src/renderer`, `packages/ui`):**
  - На старті читати `loadError` із відповіді `config:get` (на випадок, якщо подія відбулася до підписки) і підписатися на `app:event` для `type === 'config_load_failed'`, щоб показати користувачу сповіщення, що файл конфігу нечитабельний або невалідний і застосовано дефолти.
- **`board-engine` (`packages/board`):** без ламаючих змін; за потреби заповнювати `raw` і `unit` у `AnswerValue` для числового поля вводу.
- **`lesson` (`packages/lesson`), `agent-bridge` (`packages/mcp-server`), `data-ingest` (`packages/storage`):** без ламаючих змін; `ReviewItemRow` автоматично приймає опційне `tolerance` у `payload_json`, а `review_items_save` — через `ReviewItem`.

## Статус підключення main (SHELL-05)

Частину в `apps/desktop/src/main/` підключено:

- `toConfigLoadErrorState(code)` у `config-store.ts` будує `loadError` лише з коду помилки (`ConfigLoadErrorCode`), тому шлях до файлу, сирі повідомлення парсера й вміст конфігу не можуть потрапити ні в подію, ні в `config:get`.
- Після `configStore.load()` у `index.ts` один раз викликається `emitConfigLoadFailed(eventBus, configStore.getLoadError()?.code ?? null)` без ретраїв і replay (надійний шлях для renderer — читання `loadError` із `config:get`).
- `config:get` у `handlers.ts` додає `loadError`, поки `configStore.getLoadError() !== null`, і не містить цього поля інакше. Успішний `config:update` очищає помилку, невдалий (помилка валідації, бекапу чи запису) — залишає її.
- **Щодо `backupWritten`:** із поточною поведінкою `ConfigStore` це поле ніколи не буває `true`. Бекап створюється лише всередині `update()`, який після успішного запису одразу очищає `loadError`, а в разі невдалого запису `lastBackupPath` не оновлюється і стан бекапу для поточного збою невідомий. Тому `toConfigLoadErrorState` завжди опускає `backupWritten`, не змінюючи момент створення бекапів.

## Примітка щодо неперевірених команд

У середовищі виконання цієї задачі немає дозволу на запуск `pnpm`/`vitest`/`tsc`, тому перевірку типів, лінтера та тестів має виконати оркестратор після регенерації JSON Schema.
