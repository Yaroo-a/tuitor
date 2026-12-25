# 0021. Контракти для затвердженого вигляду

- Статус: запропоновано
- Задача: CONTRACT-17
- Дата: 2026-12-25

## Контекст

Після затвердження вигляду (QUESTIONS п.40) UI-04, UI-06, UI-16 і UI-22 потрібні контракти для видалення курсу, історії уроків, поступу синку джерела й налаштувань вигляду в `AppConfig`. Старий `config.json` (`schemaVersion: 1`) має читатися без змін, а наявний код у `apps/desktop` і `packages/ui` не повинен ламатися на типах там, де цього можна уникнути.

## Варіанти

1. **Додати `'clock'` безпосередньо в `ThemeMode`** — ламає вичерпні `Record<ThemeMode, ...>` і `resolveTheme` у `packages/ui` (`theme-toggle.tsx`, `header.tsx`, `theme.ts`).
2. **Окремий перемикач `themeClock` + `themeSchedule` поруч із `theme` (обрано)** — `ThemeMode` лишається `light | dark | system`, усі наявні споживачі збираються без правок.
3. **Повернути шлях до мініатюри дошки в `lesson:open`** — суперечить правилу безпеки (renderer не отримує шляхів до файлів бібліотеки; `file:` протокол у `window.ts` відкриває лише `rendererDir`).

## Рішення

- **`course:delete`** (`{ courseId, keepFiles: boolean }` → `{ deleted: true }`). `keepFiles` без значення за замовчуванням: застосунок щоразу питає. Нових кодів помилок не додано — перевикористовуються наявні `unknown_course` і `lesson_active` з `IpcErrorCode`.
- **`lesson:list` і `lesson:open`** (новий модуль `lesson-history.ts`).
  - `lesson:list`: `{ courseId, limit }` (типово 20, максимум 100) → `lessons[]` (найновіші спершу).
  - `lesson:open`: `{ lessonId }` → `{ lesson, summaryText? }`, де `summaryText` відповідає `lessons.summary_text`.
  - Звірка з `0001_init.sql`: у таблиці `lessons` є `id`, `course_id`, `title`, `status` (`active | paused | completed`), `current_stage`, `lesson_rel_path`, `summary_text`, `started_at`, `ended_at`. Немає колонок для `index`/`count` етапу (беруться із шаблону), кількості розвʼязаних задач (рахується з `evidence`) і факту збереженої дошки (`lesson_rel_path` не гарантує окремий файл дошки). Усі ці три поля зроблено необовʼязковими. `currentStage` дозволений лише коли `state === 'unfinished'`.
  - Мініатюру дошки в `lesson:open` опущено, бо безпечного механізму віддачі зображень із теки курсу в main ще немає.
- **Поступ джерела.** У `syncStateShape` (`course.ts`) додано необовʼязковий `progress: { done, total }` (цілі ≥ 0, `done <= total`), тож він автоматично доступний і в `SourceView` (`course:*`, `source:*`), і в push-події `source:state`.
- **Налаштування вигляду в `AppConfig`** (`schemaVersion` лишається 1, усе з типовими значеннями; у `RedactedAppConfig` — необовʼязкові й завжди заповнюються `redactConfigSecrets`; у `AppConfigPatch` — необовʼязкові без `null`):
  - `themeClock: false` і `themeSchedule: { darkFrom: '20:00', lightFrom: '07:00' }` (`"HH:MM"`, години мають відрізнятися; частковий патч перевіряє рівність, якщо передані обидві межі).
  - `eveningSky: true`.
  - `textScale`: `'small' | 'normal' | 'large' | 'xlarge'`, типово `'normal'`.
  - `motion`: `'system' | 'reduced'`, типово `'system'`.
  - `penColor`: `'blue' | 'graphite' | 'indigo' | 'plum' | 'amber'`, типово `'blue'`. Hex-кольори лишаються у `@tutor/board` (`STUDENT_DEFAULT_STROKE_COLOR`), зелені відсутні (зелений належить тютору, п.35).
  - `backdrop`: `'pet' | 'meadow' | 'forest' | 'mountains' | 'coast' | 'autumn' | 'snow'`, типово `'pet'`.
  - Наявний `penless` не дублюється.

## Наслідки

- **Оновлення снапшотів схем:** після мерджу/збору змін треба виконати `pnpm --filter @tutor/contracts gen:schemas` (`config.schema.json`, `ipc.schema.json`, `lesson.schema.json`).
- **SHELL-16 / обробники в main:** додати реалізації для `course:delete`, `lesson:list`, `lesson:open` у `apps/desktop/src/main/{course-handlers,handlers,test-support}.ts`.
- **`ConfigStore` (`apps/desktop/src/main/config-store.ts`):** `mergeConfig` має переносити 7 нових полів вигляду (інакше `config:update` скидатиме їх на типові).
- **UI-22:** читати `themeClock`, `themeSchedule`, `eveningSky`, `textScale`, `motion`, `penColor`, `backdrop`; за потреби звести `themeClock` у `ThemeMode` разом із правкою `theme-toggle.tsx`, `header.tsx` і `theme.ts`.

## Відкриті питання

1. **Мініатюра дошки в `lesson:open`:** обрати між окремим захищеним протоколом в Electron (лише перевірені файли мініатюр у теці курсу) і обмеженим inline base64 PNG у відповіді `lesson:open`.
2. **Стан `stopped` в історії уроків:** у `lessons.status` зараз лише `active | paused | completed`. Потрібно вирішити, чи зупинений користувачем урок записується як `paused` (і тоді мапиться на `unfinished`), чи потрібна міграція для окремого статусу.
3. **Коди відмови `course:delete` у `CourseService`:** `lesson_active` уже є в `IpcErrorCode`, але відсутній у `COURSE_ERROR_CODES`. SHELL-16 має або повертати `IpcError('lesson_active', ...)` у `course-handlers.ts`, або додати `lesson_active` до `COURSE_ERROR_CODES` (перевіривши дедуплікацію в `IpcErrorCode`).
