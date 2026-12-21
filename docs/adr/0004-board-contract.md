# 0004. Контракт дошки: примітиви, фрейм відповіді, BoardApi

- Статус: запропоновано
- Задача: CONTRACT-01
- Дата: 2026-12-21

## Контекст

`packages/contracts/src/board.ts` — перший контракт між board, mcp-server і lesson (TASKS розділ 2). Вимоги: 8 примітивів із таблиці SPEC («Дошка: примітиви і layout-рушій»), `AnswerFrame`, `author`, `BoardApi` (add/update/annotate/snapshotFrame), JSON Schema для MCP. Обмеження: модель не передає координат; реальні дані тягне застосунок; каталоги кривих і серій — дані, а не enum (QUESTIONS п.9); у фреймі відповіді віджет за типом мікрозадачі, вердикт для number/direction/choice дає код (п.2); Mermaid — одне SVG-зображення, анотації поверх цілого блоку (п.13).

## Варіанти

1. **Формат SPEC «ключ = тип»** (`{"frame":…}`, `{"curve":…}`): приклади з таблиці SPEC валідні як є, модель бачить компактний JSON. Мінус: union без явного дискримінатора, помилки zod менш точні.
2. Явний дискримінатор (`{"type":"curve","curve":…}`): точніші помилки, простіший `switch`. Мінус: приклади SPEC перестають бути валідними, модель пише більше.

Для JSON Schema:

1. **Згенерований файл у репо + тест на розбіжність** (`toMatchFileSnapshot`): не-TS споживачі читають готовий JSON, зміна контракту видно в diff. Мінус: треба перегенеровувати.
2. Лише рантайм-функція: без артефакту, але diff схеми в PR не видно.

## Рішення

- **Формат SPEC «ключ = тип»**, усі обʼєкти `strictObject`: невідомі ключі (зокрема `x`/`y`) відхиляються, тож координати неможливо передати навіть випадково. `primitiveKind()` повертає вид за ключем.
- `Annotation{targetId}` з TASKS = ключ `annotate` зі SPEC (його значення — id цілі); `kind: arrow | highlight`, опційний `label`.
- `curve`/`series` — рядкові id каталогу (slug `^[a-z0-9]+(?:[-_][a-z0-9]+)*$`), `country` — 2 великі літери (UA, US, EU). Самі каталоги належать board/data-sources.
- `slide` — шлях відносно матеріалів курсу: абсолютні шляхи й `..` відхиляються вже на межі.
- `image` — пошуковий запит, `license` лише `"free"`.
- `diagram`: `mermaid` (`src`) або `blocks` (`blocks[]` + `arrows[]`, стрілки посилаються лише на наявні блоки).
- **AnswerFrame** — `{"answer":<MicroTaskId>,"check":"number"|"direction"|"choice"|"freehand", …}`: `unit` для числа, `directions` (підмножина `left|right|up|down|none`) для напрямку, `options[]` для варіанта. Правильної відповіді у фреймі немає: дошка лише збирає ввід. `CheckType` і `MicroTaskId` визначені тут; `MicroTask` у lesson.ts (CONTRACT-05) має їх імпортувати, а не дублювати.
- **BoardApi**: `add({element: Frame})` для фреймів верхнього рівня, `add({frameId, element})` для решти (фрейм відповіді — поруч із фреймом тютора `frameId`); `update({id, element})` замінює примітив (зміну виду відхиляє дошка); `annotate(Annotation)`; `snapshotFrame({frameId})` → `{frameId, image: {mimeType: "image/png", data: base64}, answer: AnswerValue | null}`. Знімок завжди містить і PNG, і значення віджета; рішення, що йде в модель (лише PNG для `freehand`), ухвалює agent-bridge. `boardApiSchemas` дає input/output-схему кожного методу для валідації на IPC/MCP.
- `BoardElement` = `{id, author: "tutor"|"student", parentId, primitive}` — без геометрії. Штрихи пера не є примітивами.
- **JSON Schema**: `z.toJSONSchema` (zod 4, draft 2020-12, `io: "input"`), файл `packages/contracts/schemas/board.schema.json` (експорт `@tutor/contracts/schemas/board.schema.json`), тест порівнює його зі згенерованим; перегенерація — `pnpm --filter @tutor/contracts gen:schemas`. Рефайнменти (порядок років, унікальні id, відносні шляхи) у JSON Schema не виражаються, тому кожна межа **парсить zod-схемою**, а JSON Schema лише описує ввід моделі.

## Наслідки

- board-engine (BOARD-01, 03–11): рендер за `primitiveKind`, фасад `BoardApi` з `boardApiSchemas`; каталог кривих — дані з id у форматі slug.
- agent-bridge (AGENT-03/04/06): MCP `inputSchema` має бути `type: "object"` на верхньому рівні — для `board_add_*` загортати конкретні примітиви (`FramePrimitive`, `CurvePrimitive`, …) в обʼєкт із `frameId`, а не віддавати union `BoardPrimitive`. Каталог інструментів — у `mcp.ts` (CONTRACT-04).
- learning-engine / CONTRACT-05: `MicroTask` імпортує `CheckType`, `MicroTaskId`, `ShiftDirection`, `ChoiceOption`; `Confidence` — у learning.ts, не в знімку фрейму.
- Ліміти довжин (заголовок 200, текст 10 000, Mermaid 20 000, ≤ 50 блоків, 2–8 варіантів) — захист меж, не продуктові константи; змінювати окремим `contract-change`.
