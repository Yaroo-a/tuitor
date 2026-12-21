# 0008. Контракт уроку, завдань, вердикту, графа понять і плану курсу

- Статус: прийнято
- Задача: CONTRACT-05
- Дата: 2026-12-21

## Контекст

Після завершення CONTRACT-01 (`board.ts`), CONTRACT-03 (`db/`) і CONTRACT-04 (`mcp.ts`, `provider.ts`) залишалися 18 тимчасових заглушок `*Placeholder` у `packages/contracts/src/mcp-placeholders.internal.ts`, які використовувалися в `mcp.ts` і `db/rows.ts`. Для переходу до M1–M3 (`lesson`, `checkers`, `learning`, `board`, `mcp-server`, `ui`) потрібно зафіксувати реальні контракти `lesson.ts` і `learning.ts` (TASKS розділ 2) та прибрати залежність від заглушок.

Обмеження зі `SPEC.md`, `QUESTIONS.md` і попередніх ADR:

- Метод викладання уроку описується даними (`LessonTemplate`), а не зашивається у промпт; чат відкритий під час кожного етапу (`allowQuestionsAnytime: true`).
- `MicroTask` повторно використовує `CheckType`, `MicroTaskId`, `ShiftDirection`, `ChoiceOption` з `board.ts` (ADR 0004). Числові відповіді, напрямок зсуву й вибір варіанта перевіряє код локально (`QUESTIONS.md` п.2); `freehand` перевіряє модель зі знімка фрейму відповіді.
- Коментарі вердикту можуть посилатися на нормалізований прямокутник `[0..1]` на знімку фрейму відповіді (`QUESTIONS.md` п.18); опційно — без `region` коментар стосується всього фрейму. Це ніколи не координати розкладки дошки.
- Словники enum-ів відповідають `CONTRACT-03` і `CONTRACT-04`: `Confidence` (`confident | unsure | guessing`), `HintLevel` (`none | hint | direction | solved_step`), `PlanItemStatus` (`pending | done | skipped`), `ConceptState` (`new | learning | mastered | fading`), `VerdictStatus` (`correct | partial | wrong`), `ReviewFormat` (`draw_from_memory | find_error | predict | quick_calc`).
- Ваги доказів і пороги FSRS/засвоєння живуть у конфігу, не в контракті (`QUESTIONS.md` п.1).
- Поля, якими володіє застосунок (`plan.status`, `plan.locked`, `confidence` при записі хибного уявлення), не приймаються від моделі у MCP-входах; `submit_verdict` використовується лише для `freehand` (ADR 0006).
- Інваріант `status === 'done' => locked === true` контролюється бізнес-логікою `PLAN-01`, а не жорстким обмеженням схеми (узгоджено з ADR 0007).
- Усі обʼєкти закриті (`z.strictObject`), без Node/DOM-глобалів у `src/*.ts`.

## Варіанти

### Структура `plan.json`, плаский `PlanItem` і мапінг із `PlanItemProposal`

1. **Ієрархічний `CoursePlanFile` (`topics → conceptIds → lessons` + `deadlines`) як єдине джерело істини; плаский `PlanItem` — лише похідна проєкція у відповіді `plan_save`** — файл на диску й таблиця `plan_items` зберігають ієрархічну структуру специфікації (теми, вкладені уроки, порядок, пропуск із `skippedReason`, `status`, `locked`, посилання `deadlineId` на дедлайни з джерелом `moodle | manual`). Плаский `PlanItem` ніколи не зберігається окремо: він лише обчислюється для `PlanSaveOutput.items` (сумісність із CONTRACT-04). Ідентифікатори тем і уроків ділять один простір імен (`plan_items.id` PK у SQLite), тому `CoursePlanFile` вимагає унікальності id **серед усіх тем і уроків разом**.
2. Повністю переписати `plan_save` під ієрархічну структуру зараз — ламає вже затверджений `mcp.schema.json` і виходить за межі задачі.

#### Правила мапінгу `PlanItemProposal` (вхід моделі) → `CoursePlanFile` (`topics → lessons`)

- **Групування за темою:** пропозиції групуються за нормалізованим `proposal.topic.trim()`. Порядок тем (`topic.order`) визначається мінімальним `proposal.order` у групі й нормалізується у послідовні `0, 1, 2, …`.
- **Елемент без `lessonTitle`:** мапиться безпосередньо на `PlanTopic` (`id: proposal.id`, `title: proposal.topic`, `conceptIds: proposal.conceptIds`, `order`), зберігаючи наявні уроки при збігу за `id` або ініціалізуючи `lessons: []`.
- **Елемент із `lessonTitle`:** мапиться на `PlanLesson` (`id: proposal.id`, `title: proposal.lessonTitle`, `conceptIds: proposal.conceptIds`, `order` усередині теми за зростанням `proposal.order`). Якщо у групі немає явної пропозиції без `lessonTitle` і в `plan.json` ще немає теми з такою назвою, застосунок створює обгортку `PlanTopic` зі стабільним згенерованим `id` (окремим від усіх id тем і уроків), обʼєднанням унікальних `conceptIds` її уроків, `status: 'pending'` і `locked: false`.
- **Колізії id:** усі результуючі id тем і уроків мають бути унікальними по всьому плану (відповідає `plan_items.id` PK).
- **Дедлайни:** `deadline?: IsoDate` на `PlanItemProposal` **не** дублюється датою на `PlanTopic`/`PlanLesson`. Застосунок знаходить або створює запис `PlanDeadlineLink` у `plan.deadlines` (та таблиці `deadlines`, віддаючи пріоритет `source: 'moodle'` над `manual`, `QUESTIONS.md` п.12) і записує на елемент лише посилання `deadlineId`. Якщо MCP-вивід `PlanItem.deadline` потребує дати для моделі, застосунок **обчислює** її з повʼязаного дедлайну (`plan.deadlines.find(d => d.id === deadlineId)?.dueDate` або `deadlines.due_at.slice(0, 10)`).
- **App-owned поля:** `status`, `locked`, `skippedReason`, `lessonId` і `materialRefs` ніколи не приймаються з `PlanItemProposal`. Збіжні елементи зберігають стан застосунку (елементи зі `status === 'done'` / `locked === true` не змінюються); нові створюються зі `status: 'pending'`, `locked: false`.
- **Зворотна проєкція `CoursePlanFile` → `PlanItem[]` (`plan_save` output):** тема без уроків дає один `PlanItem` (без `lessonTitle`); кожен урок дає один `PlanItem` (`topic: parentTopic.title`, `lessonTitle: lesson.title`); `deadline` підставляється з `plan.deadlines` за `deadlineId`.

### Повторне використання `SafeMaterialPath` і `IsoDate` без циклів імпорту

1. **Залишити `CourseId`, `SafeMaterialPath`, `IsoDate` у `mcp.ts` (без переміщення і без змін експортів `db/rows.ts`/`mcp.test.ts`), а у `learning.ts` використати приватні атоми `MaterialRef.refine(...)`, `CalendarDate`, `CourseSlug`** — нуль циклічних імпортів, нуль TS2308, `mcp.schema.json` залишається незмінним.
2. Перенести `IsoDate`/`SafeMaterialPath` у `learning.ts` і реекспортувати з `mcp.ts` — ризик колізій TS2308 або поломки прямих імпортів із `./mcp.js`.

### Виявлення циклів і дублікатів у `concepts.json`

1. **У `ConceptsFile` і `ConceptsSaveInput` перевіряти дублі id понять, невідомі кінці ребер, self-loop і дублікати ребер за `(from, to)` (одна пара понять має щонайбільше одне ребро), а загальний пошук багатовершинних циклів залишити `LEARN-01`** — узгодженість із `mcp.ts`, первинним ключем `concept_edges` у `0001_init.sql` (`course_id, concept_id, prerequisite_id`) і `TASKS.md` (LEARN-01 прямо володіє топосортом і повідомленнями про цикли).
2. Робити повний DFS-обхід графа у zod `superRefine` — дублює логіку `LEARN-01` і ускладнює JSON-валідацію на межі.

## Рішення

### Нові модулі

- **`packages/contracts/src/lesson.ts`**:
  - `LessonId`, `StageId`, `LessonTemplateId`, `LessonMode` (`standard | exam_prep`), `LessonStatus` (`active | paused | completed`).
  - `HINT_LEVELS` / `HintLevel` (`none | hint | direction | solved_step`), `HintStepLevel`, `HintStep`.
  - `VERDICT_STATUSES` / `VerdictStatus` (`correct | partial | wrong`), `VerdictRegion` (нормалізований `[0..1]`, рішення 18), `VerdictComment`, `Verdict` (`checkedBy: 'code' | 'model'`, `nextHintAvailable?`).
  - `MicroTask` — `discriminatedUnion('check', [...])` із `NumberMicroTask` (`unit?`, `tolerance?`, `expectedAnswer`), `DirectionMicroTask` (`directions`, `expectedAnswer`), `ChoiceMicroTask` (`options`, `expectedAnswer`), `FreehandMicroTask` (`rubric?`, без `expectedAnswer`). Повторно використовує `CheckType`, `MicroTaskId`, `ShiftDirection`, `ChoiceOption` з `board.ts`. Перевіряє унікальність `directions`/`options`, належність `expectedAnswer`, унікальність та порядок `hints` (`hint → direction → solved_step`).
  - `TutorActionKind`, `TutorAction`, `QuestionTrigger`, `QuestionMoment` (використовує `CheckType`), `LessonTemplateStage` (унікальність id дій/моментів, `afterActionId` для `after_action`, унікальні `checkTypes`), `LessonTemplate` (`allowQuestionsAnytime: true`, унікальні `stages[].id`).
- **`packages/contracts/src/ids.ts`** (внутрішній модуль, не реекспортується з `src/index.ts`): спільні атоми `EntityId`, `LocalId`, `SlugId`, повторно використані в `board.ts`, `lesson.ts`, `learning.ts`, `mcp.ts` і `db/rows.ts` без зміни JSON Schema.
- **`packages/contracts/src/learning.ts`**:
  - `ConceptId`, `CONCEPT_STATES` / `ConceptState` (`new | learning | mastered | fading`), `CONFIDENCE_LEVELS` / `Confidence` (`confident | unsure | guessing`).
  - `ConceptMastery`, `MisconceptionRecord`, `ConceptNode` (`sources` валідують `MaterialRef` + відсутність `\0` та URL-схем), `CONCEPT_EDGE_RELATIONS` / `ConceptEdgeRelation` (`prerequisite | related`, використовується також у `db/rows.ts`), `ConceptEdge` (`from`, `to`, `relation` із дефолтом `'prerequisite'`), `ConceptsFile` (`concepts.json`: унікальні id понять, валідні кінці ребер, без self-loop і без дублікатів ребер за `(from, to)`).
  - `PLAN_ITEM_STATUSES` / `PlanItemStatus` (`pending | done | skipped`), `PlanDeadlineSource` (`moodle | manual`), `PlanDeadlineKind`, `PlanDeadlineLink`, `PlanItem` (лише похідна пласка проєкція для `plan_save` output), `PlanLesson` (лише `deadlineId`, без `deadlineDate`), `PlanTopic` (`skippedReason` дозволено лише для `status: 'skipped'`, лише `deadlineId`, без `deadlineDate`), `CoursePlanFile` (`plan.json`: ієрархія `topics → conceptIds → lessons`, `syllabusPath?`, `deadlines`, унікальність `order`, унікальність id **по всіх темах і уроках разом**, валідність `deadlineId`).
  - `REVIEW_FORMATS` / `ReviewFormat`, `ReviewItem` (дискримінований за `check`: `number | direction | choice | freehand`, із перевірками для локального чекера).
- **Публічні експорти (`src/index.ts`, `packages/contracts/package.json`)**: додано `export * from './learning.js';` та `export * from './lesson.js';` (без дублікатів TS2308; `ConceptEdgeRelation` експортується з `learning.ts` і імпортується в `db/rows.ts`). У `packages/contracts/package.json` (`exports`) додано `./schemas/learning.schema.json` і `./schemas/lesson.schema.json` за зразком `./schemas/board.schema.json`.
- **JSON Schema (`src/json-schema.ts`, `src/json-schema.test.ts`)**: додано `lessonSchemas` / `lessonJsonSchemas()` (цільовий знімок `schemas/lesson.schema.json`) і `learningSchemas` / `learningJsonSchemas()` (цільовий знімок `schemas/learning.schema.json`) з тестами на закриті обʼєкти та перевірку розбіжності (`toMatchFileSnapshot`).

### Заміна заглушок (`src/mcp-placeholders.internal.ts`)

Усі 18 заглушок замінено на реальні схеми; жодного споживача `mcp-placeholders.internal.ts` не залишилося:

| Заглушка                         | Реальна схема         | Модуль        |
| -------------------------------- | --------------------- | ------------- |
| `LessonIdPlaceholder`            | `LessonId`            | `lesson.ts`   |
| `StageIdPlaceholder`             | `StageId`             | `lesson.ts`   |
| `LessonStatusPlaceholder`        | `LessonStatus`        | `lesson.ts`   |
| `HintLevelPlaceholder`           | `HintLevel`           | `lesson.ts`   |
| `VerdictStatusPlaceholder`       | `VerdictStatus`       | `lesson.ts`   |
| `VerdictRegionPlaceholder`       | `VerdictRegion`       | `lesson.ts`   |
| `VerdictCommentPlaceholder`      | `VerdictComment`      | `lesson.ts`   |
| `ConfidencePlaceholder`          | `Confidence`          | `learning.ts` |
| `ConceptIdPlaceholder`           | `ConceptId`           | `learning.ts` |
| `ConceptStatePlaceholder`        | `ConceptState`        | `learning.ts` |
| `ConceptMasteryPlaceholder`      | `ConceptMastery`      | `learning.ts` |
| `MisconceptionRecordPlaceholder` | `MisconceptionRecord` | `learning.ts` |
| `ConceptNodePlaceholder`         | `ConceptNode`         | `learning.ts` |
| `ConceptEdgePlaceholder`         | `ConceptEdge`         | `learning.ts` |
| `PlanItemStatusPlaceholder`      | `PlanItemStatus`      | `learning.ts` |
| `PlanItemPlaceholder`            | `PlanItem`            | `learning.ts` |
| `ReviewFormatPlaceholder`        | `ReviewFormat`        | `learning.ts` |
| `ReviewItemPlaceholder`          | `ReviewItem`          | `learning.ts` |

У `src/db/rows.ts` також прибрано зайві приватні/дубльовані аліаси (`ConceptStatus`, `PlanItemStatus`, `LessonStatus`, `VerdictKind`, `ConfidenceLevel`, `HintLevel`, `ReviewFormat`, `ConceptEdgeRelation`) — рядки БД напряму використовують схеми з `lesson.ts` і `learning.ts`. Відповідний тест у `src/db/schema.test.ts` оновлено: перевіряє, що старі внутрішні аліаси (`ConceptStatus`, `VerdictKind`, `ConfidenceLevel`) і `*Placeholder` не витікають, а реальні CONTRACT-05 символи (`HintLevel`, `Confidence`, `ConceptState`, `PlanItemStatus`, `LessonStatus`, `VerdictStatus`, `ReviewFormat`, `LessonTemplate`, `MicroTask`, `Verdict`, `ConceptsFile`, `CoursePlanFile`, `ReviewItem`) — експортуються публічно.

Файл `src/mcp-placeholders.internal.ts` видалено.

### Фікстури і тести

- `src/fixtures/lesson.ts`: `defaultLessonTemplate` (5 етапів зі SPEC: `recap`, `overview`, `case`, `live_graphs`, `summary`; в етапі `case` мікрозадача описана лише у `questionMoments` з `trigger: 'after_nuances'`, без дублювання дії `ask_micro_task`), валідні та невалідні `MicroTask`, `Verdict`, `LessonTemplate`.
- `src/fixtures/learning.ts`: `sampleConceptsFile` (`relation: 'prerequisite' | 'related'`), `samplePlanFile` (порядок, пропуск із `skippedReason`, `done`+`locked: true`, `pending`, дедлайни `moodle`/`manual` лише через `deadlineId`), `sampleReviewItems`, невалідні кейси (включно з колізіями id між темами й уроками, відхиленням `deadlineDate`, дублікатами ребер і невалідним `relation`).
- `src/lesson.test.ts`, `src/learning.test.ts`: юніт-тести на валідні/невалідні фікстури, дефолт `ConceptEdge.relation`, різні `relation` між однаковими кінцями та порядок/значення enum-ів.

### Припущення та нюанси

- `LessonTemplate.stages[].repeatable?: boolean` дозволяє позначати повторювані кроки (етап `case` у дефолтному шаблоні).
- `PlanTopic` і `PlanLesson` посилаються на дедлайни **лише** через `deadlineId`; дата зберігається в єдиному джерелі істини (`plan.deadlines` / таблиця `deadlines`). `PlanLesson` додатково підтримує опційні `materialRefs` та `lessonId` (звʼязок із реальним уроком).
- Плаский `PlanItem` є виключно похідною проєкцією, яку повертає `plan_save`, а не форматом зберігання.
- `ConceptEdge.relation` відповідає CHECK-обмеженню `concept_edges.relation IN ('prerequisite', 'related')` у `0001_init.sql` (дефолт `'prerequisite'`). Одна пара понять `(from, to)` може мати щонайбільше одне ребро незалежно від `relation` — це прямо відповідає первинному ключу `PRIMARY KEY (course_id, concept_id, prerequisite_id)` у `concept_edges`.
- Ребро `related` трактується як симетричне, а цикли обчислюються лише по ребрах `prerequisite` (контролюється у `LEARN-01`).
- У `src/db/migrations/0001_init.sql` коментар зі згадкою `mcp-placeholders.internal.ts` не змінювався (застосована міграція, правило ADR 0007).

## Наслідки

- **`mcp-server` / `agent-bridge`**: усі інструменти використовують реальні схеми замість заглушок; `submit_verdict` лишається лише для `freehand`; `plan_save` і `learner_record_misconception` не приймають app-owned полів; `concepts_save` також відхиляє дублікати ребер за `(from, to)`.
- **`lesson` / `checkers` (CHECK-01, LESSON-01..06)**: імпортують `LessonTemplate`, `MicroTask`, `Verdict`, `HintLevel` та `defaultLessonTemplate` із `@tutor/contracts`.
- **`learning` / `ui` (LEARN-01..06, PLAN-01..03, REVIEW-01..03, UI-07..09)**: імпортують `ConceptsFile`, `ConceptEdgeRelation`, `CoursePlanFile`, `PlanTopic`, `PlanLesson`, `ConceptState`, `Confidence`, `ReviewItem`.
