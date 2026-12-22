# 0014. Реєстрація мікрозадач, довіра до результатів інструментів і допоміжні контракти

- Статус: запропоновано
- Задача: CONTRACT-08 (`contract-change`)
- Дата: 2026-12-22

## Контекст

Після звіту LESSON-01 та ревʼю STORE-01, BOARD-04 і CONTRACT-07 накопичилося вісім точкових змін у `@tutor/contracts`:

1. `LessonRunner` використовував тимчасовий метод `registerMicroTask()`, бо модель не мала MCP-інструмента для передачі мікрозадачі (разом з `expectedAnswer` і підказками) застосунку перед розміщенням фрейму відповіді.
2. Потрібен студентсько-безпечний зріз `MicroTask`, який гарантовано не пропускає `expectedAnswer`, `tolerance`, `hints` чи `rubric` в IPC і renderer навіть після майбутніх змін `MicroTask`.
3. `AgentSessionEvent.tool_call` містить лише ідентичність інструмента без аргументів і результату, тому `LessonRunner` потребує контрактного типу `ToolResultReport` та валідатора.
4. `AddElementResult` / `UpdateElementResult` не мали опційного `warning`, тож при невалідному LaTeX модель не бачила, що формула показана текстом із позначкою.
5. `tolerance` на числових задачах і картках повторення не мав верхньої межі на MCP-вході, тому модель теоретично могла задати настільки великий допуск, що будь-яка відповідь зараховувалась би.
6. SQL-міграції резолвилися через структуру каталогів (`dirname(entry)/db/migrations`), а не через `exports` пакета.
7. Потрібно явно зафіксувати в описах `MaterialRef` / `rel_path`, що шляхи відносні до **каталогу курсу** (наприклад, `slides/lecture5.pdf`).
8. Фікстури контракту потрібні в тестах споживачів, але не мають потрапляти в продуктовий бандл через головний експорт.

## Варіанти

1. **Форма входу `lesson_set_micro_task`:**
   - `{ lessonId?, task: MicroTask }` (обрано) — верхній рівень JSON Schema є `type: "object"` із `additionalProperties: false`, повторно використовує `MicroTask` без дублювання схем, узгоджується з шаблоном `board_add_*` та `lesson_get_state`.
   - Плоский `MicroTask` із опційним `lessonId` — незручно через `discriminatedUnion` із `superRefine` у zod v4 та заборону верхньорівневих union у MCP `inputSchema`.
2. **Виведення `PublicMicroTask`:**
   - Strict allowlist через `.pick(...)` від кожної гілки `MicroTask` + явне копіювання полів у `toPublicMicroTask` (обрано) — будь-яке нове поле, додане до `MicroTask` у майбутньому, автоматично відсікається й не може випадково просочитися.
   - Destructuring `{ expectedAnswer, hints, ...rest }` (blocklist) — відхилено, бо нове поле на `MicroTask` мовчки потрапить у `rest`.
3. **Верхня межа `tolerance`:**
   - Лише на MCP-входах (`lesson_set_micro_task`, `review_items_save`) (обрано) — захищає від помилок/маніпуляцій моделі, не ламаючи вже збережені `NumberMicroTask` / `NumberReviewItem`.
   - На самих збережених схемах — відхилено, бо може відхилити існуючі фікстури чи збережені записи.
4. **Доступ до SQL-міграцій:**
   - Окремий subpath pattern `"./migrations/*.sql": "./src/db/migrations/*.sql"` у `package.json` `exports` (обрано) — файли лишаються на місці, поточні споживачі продовжують працювати, а `storage` і `electron-vite` можуть переходити на `resolve('@tutor/contracts/migrations/<filename>')`.

## Рішення

1. **MCP-інструмент `lesson_set_micro_task`** (`src/mcp.ts`):
   - `LessonSetMicroTaskInput = z.strictObject({ lessonId?: LessonId, task: MicroTask })` із runtime-перевіркою верхньої межі `tolerance`.
   - `LessonSetMicroTaskOutput = z.strictObject({ taskId: MicroTaskId, check: CheckType })` — повертає лише `taskId` і тип перевірки, ніколи `expectedAnswer`, `tolerance`, `hints` чи `rubric`.
   - Опис фіксує порядок (`lesson_set_micro_task` → `board_add_answer_frame` із тим самим `id` у `element.answer`), заборону писати `expectedAnswer` на дошці чи в чаті, правило `tolerance` та поведінку хоста: повторна реєстрація `id`, на який уже надіслано відповідь, є помилкою.
2. **Студентсько-безпечний `PublicMicroTask` і `toPublicMicroTask`** (`src/lesson.ts`):
   - Варіанти `PublicNumberMicroTask`, `PublicDirectionMicroTask`, `PublicChoiceMicroTask`, `PublicFreehandMicroTask` побудовані через `.pick(...)` від відповідних гілок `MicroTask` (дозволені лише `id`, `conceptId`, `prompt`, `check`, плюс `unit` / `directions` / `options`).
   - `PublicMicroTask` перевіряє унікальність `directions` і `options[].id` та є єдиною формою мікрозадачі, дозволеною в IPC і renderer.
   - `toPublicMicroTask(task)` копіює поля явно (без rest/spread) і пропускає результат через `PublicMicroTask.parse(...)`.
3. **`ToolResultReport` і `parseToolResultReport`** (`src/mcp.ts`):
   - `ToolResultReportFor<N>` та дискримінований union `ToolResultReport` (`{ toolName, input, output }`), типізований каталогом `mcpTools`.
   - `parseToolResultReport(raw)` перевіряє закритий конверт (`strictObject`), `isMcpToolName`, `parseToolInput` і `parseToolOutput`.
4. **Опційне `warning` на результатах дошки** (`src/board.ts`, перевикористовується в `src/ipc.ts` і `src/mcp.ts`):
   - `BOARD_WARNING_CODES = ['latex_invalid']`, `BoardWarningCode`, `MAX_BOARD_WARNING_MESSAGE_CHARS = 500`, `BoardElementWarning = z.strictObject({ code, message })`.
   - Додано `warning: BoardElementWarning.optional()` до `AddElementResult` та `UpdateElementResult` — усі `board_add_*` MCP-інструменти автоматично отримують це поле.
5. **Межа `tolerance` для вводу моделі** (`src/mcp.ts`):
   - Експортовані константи `MAX_MODEL_RELATIVE_TOLERANCE = 0.25` (25% від `|expected|`) і `MAX_MODEL_ZERO_TOLERANCE = 0.5` (коли `expected === 0`), хелпер `maxModelTolerance(expected)`.
   - Застосовується лише в `LessonSetMicroTaskInput` і `ReviewItemsSaveInput` (не в збережених схемах) і продубльовано в описах обох інструментів, бо refinement не виражається в JSON Schema.
6. **Експорт SQL-міграцій** (`package.json` `exports`, `src/db/index.ts`):
   - Додано `"./migrations/*.sql": "./src/db/migrations/*.sql"`. Файли лишаються в `src/db/migrations/`, усі поточні споживачі працюють без змін.
7. **Уточнення описів шляхів матеріалів** (`src/board.ts`, `src/mcp.ts`, `src/learning.ts`, `src/db/rows.ts`):
   - Описи `MaterialRef`, `SlidePrimitive.slide`, `SafeMaterialPath`, `read_material`, `SafeCourseMaterialRef`, `MaterialRow.rel_path` (а також `syllabus_rel_path`, `plan_rel_path`, `lesson_rel_path`) явно вказують, що шлях відносний до **каталогу курсу** (наприклад, `slides/lecture5.pdf`). Валідація не змінювалася.
8. **Окремий експорт фікстур** (`src/fixtures/index.ts`, `package.json` `exports`):
   - Додано `"./fixtures": "./src/fixtures/index.ts"`, без реекспорту з головного `src/index.ts`, тож тестові фікстури не потрапляють у продуктовий бандл.

## Модель довіри та витоків

- **Походження `ToolResultReport`:** тип формується **виключно** Electron main із zod-валідованого виклику, що прийшов авторизованим локальним каналом від нашого процесу `@tutor/mcp-server`, разом із результатом, який main виробив або отримав від дошки (уточнено в [ADR 0015](./0015-lesson-host.md)). Його **заборонено** будувати з ACP-подій `tool_call`, `tool_call_update`, заголовків інструментів або тексту агента. `parseToolResultReport` перевіряє лише _форму_ даних, а не їхнє _походження_ — канал доставки має бути довіреним.
- **Межа витоків мікрозадачі:** `expectedAnswer`, `tolerance`, `hints` і `rubric` зберігаються лише на боці хоста/main/БД.
  - `lesson_set_micro_task` повертає моделі лише `{ taskId, check }`.
  - `board_add_answer_frame` не містить правильної відповіді.
  - По IPC і в renderer передається виключно `PublicMicroTask` (отриманий через `toPublicMicroTask`).
  - `ToolResultReport.input` містить `expectedAnswer` і **ніколи** не має потрапляти в renderer, логи чи повідомлення про помилки.
  - Помилки валідації (`checkModelTolerance`, `MicroTask.superRefine`, `ReviewItem.superRefine`, `ReviewItemPayload.superRefine`), що повертаються моделі або проксіються в чат, формулюють лише правило (зі збереженням `path`) і не повторюють `expectedAnswer`, `tolerance`, `maxAllowed` чи будь-яке похідне від правильної відповіді значення.
- **Шлях витоку `agent:event` (статус: ЗАКРИТИЙ):**
  - Події `AgentSessionEvent` у каналі `agent:event` (`tool_call.title`, `tool_call_update.detail`, а також сирий `content` / `rawInput` / `rawOutput` адаптера) потенційно несли аргументи виклику `lesson_set_micro_task` / `review_items_save` разом із `expectedAnswer`.
  - Закрито трьома незалежними рубежами:
    - **AGENT-04 (`packages/agent-bridge`):** `mapSessionUpdate` відкидає `title`, `detail`, `content`, `rawInput` і `rawOutput` для всіх викликів інструментів ще на джерелі (`leaks.test.ts`).
    - **UI-11 (`packages/ui`):** панель чату показує лише назву інструмента та його статус і не рендерить `title`/`detail` (`chat-panel.test.tsx`).
    - **SHELL-06 (`apps/desktop`):** другий рубіж на межі push (`sanitizeAgentEventPayload` / `createAgentEventPusher` у `service-host.ts` відсікає `title`/`detail` перед `sendPush`), безпечне логування помилок (без перекриття дефолтного `onError` у `main/mcp/host.ts` і через `errorSummary` без дампів `message`) та межовий тест `leak-boundary.test.ts`.
  - **Де повний текст помилки ще логується:** `main/ipc.ts` (необроблена помилка обробника, зі стеком), `main/board-ipc-server.ts` (збій обробника команди), `main/service-host.ts` (відкриття БД, старт сесії) і `main/storage.ts` (синк бібліотеки). Зараз вхід інструмента туди не доходить; перед підключенням `lesson:*` і звітів інструментів перші два місця треба перевести на `errorSummary` (SHELL-08).
  - **Залишкове обмеження:** власний текст моделі (`text_delta`, `thought_delta`) не фільтрується програмно — заборона розкривати еталонну відповідь на дошці чи в чаті тримається лише на системному промпті.
- **Захист від тривіального зарахування:** верхня межа `tolerance` не дає моделі задати надто широкий допуск у `lesson_set_micro_task` або `review_items_save`.

## Наслідки

Що має зробити кожен споживач у своїх окремих задачах:

- **Оркестратор:**
  - Перегенерувати схеми командою `pnpm --filter @tutor/contracts gen:schemas` (змінено `board`, `lesson`, `learning`, `mcp` JSON Schema; `src/json-schema.test.ts` не пройде до регенерації).
- **`packages/mcp-server`:**
  - **Зламається компіляція тесту:** `packages/mcp-server/test/server.test.ts:59-61` (`VALID_NON_BOARD_INPUTS: Record<Exclude<McpToolName, \`board_${string}\`>, ...>`) — додати ключ `lesson_set_micro_task`.
  - Реалізувати обробник `lesson_set_micro_task` (хост відхиляє повторну реєстрацію `id`, що вже має надіслану відповідь).
  - Передавати раннеру валідовані `ToolResultReport` із довіреного каналу MCP-сервера.
- **`packages/lesson`:**
  - Перевести `src/runner.ts` з локального `ToolResultReport` на контрактний `ToolResultReport` (і при потребі `parseToolResultReport`); обробляти `call.toolName === 'lesson_set_micro_task'` замість тимчасового `registerMicroTask()`; віддавати в UI лише `toPublicMicroTask(task)`.
  - Оновити `prompts/tutor-system.md` і `prompts/stage.md`: пояснити порядок (`lesson_set_micro_task` → `board_add_answer_frame`), заборону писати `expectedAnswer` на дошці або в чаті, та правило `tolerance`.
- **`packages/board`:**
  - У `src/api.ts` мапити внутрішні `SceneWarning` (`kind: 'latex_error'`) у `BoardElementWarning` (`code: 'latex_invalid'`, `message` обмежений `MAX_BOARD_WARNING_MESSAGE_CHARS`) на виходах `add()` / `update()`.
  - Коли `api.ts` почне повертати `warning`, оновити точні перевірки `expect(bad).toEqual({ id: bad.id })` у `packages/board/src/api.test.ts:165` і `expect(updated).toEqual({ id: good.id })` у `packages/board/src/api.test.ts:187`.
- **`packages/storage`:**
  - У `src/migrations.ts` перейти з `dirname(import.meta.resolve('@tutor/contracts')) + 'db/migrations'` на резолв кожного файлу зі списку `MIGRATIONS` через `fileURLToPath(import.meta.resolve(\`@tutor/contracts/migrations/${m.filename}\`))`.
- **`apps/desktop`:**
  - В `electron.vite.config.ts` (`sqlMigrations()`) перейти на ітерацію по `MIGRATIONS` із `requireFromApp.resolve(\`@tutor/contracts/migrations/${m.filename}\`)`замість`readdirSync(dirname(...)/db/migrations)`.
  - Підключити потік `ToolResultReport` від MCP-хоста до `LessonRunner` і стежити, що в IPC/renderer передається лише `PublicMicroTask`.
  - Межа витоку `agent:event`, безпечний `onError` у `main/mcp/host.ts` і базовий межовий тест реалізовані в SHELL-06 (`apps/desktop/src/main/leak-boundary.test.ts`). Коли будуть підключені `lesson:*` обробники, задача lesson flow має доповнити таблицю каналів у цьому тесті.
- **Неперевірені команди:** у цьому середовищі немає доступу до запуску `pnpm` / `tsc` / `eslint` / `vitest`, тому оркестратор має запустити регенерацію схем, `typecheck`, `lint` і тести.
