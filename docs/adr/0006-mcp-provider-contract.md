# 0006. Каталог MCP-інструментів і контракт AgentProvider

- Статус: запропоновано
- Задача: CONTRACT-04
- Дата: 2026-12-21

## Контекст

Після завершення CONTRACT-01 (`board.ts`) і SPIKE-02 (`docs/adr/0002-acp.md`) потрібно зафіксувати межу між `mcp-server`, `agent-bridge`, `testkit` і рушієм уроку: повний каталог MCP-інструментів (`packages/contracts/src/mcp.ts`) та контракт провайдера ACP (`packages/contracts/src/provider.ts`).

Обмеження зі `SPEC.md`, `adr/0002-acp.md` і `QUESTIONS.md`:

- MCP вимагає `inputSchema` з верхньорівневим `type: "object"`, тоді як `DiagramPrimitive` і `AnswerFramePrimitive` у `board.ts` є union (`oneOf`).
- Жодних координат розкладки дошки від моделі; жодного хардкоду URL, курсів, шляхів чи особистого профілю.
- Фонових викликів моделі немає: побудова графа понять, плану і банку карток повторення — лише за явною дією студента.
- Команда запуску CLI має працювати на Linux, Windows і macOS (без shell-рядка, пробілів у `command` або inline env-префікса).
- `agy acp` вимагає ізольованого профілю (`--gemini-dir` з абсолютним шляхом + `--app-data-dir antigravity-cli` + `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true`), повертає `-32000 Authentication required` без токена, не має `quota/status`, не підтримує `allow_always` і може зависнути на ході.
- Доменні типи `lesson.ts` і `learning.ts` належать задачі CONTRACT-05 (ще не виконана).
- Рішення 18 (закріплення коментарів вердикту): нормалізований прямокутник `region` `[0..1]` дозволений **виключно** для коментарів `submit_verdict` і посилається на знімок фрейму відповіді, який отримала модель — він ніколи не використовується для розміщення елементів дошки.

## Варіанти

### Обгортка примітивів дошки у MCP

1. **Загортання в `{ frameId, element }` (`board_add_frame` — `{ element }`)** — один узгоджений шаблон із `BoardApi.add`, кожна схема має верхньорівневий `type: "object"`, типи повторно використовуються з `board.ts` без дублювання. `board_annotate` повторно використовує `AnnotateInput` (уже `strictObject`). `frameId` усюди вказує на id, повернений `board_add_frame` (у `submit_verdict` — `board_add_answer_frame`).
2. Розплющення полів кожного примітива на верхній рівень — дублює схеми `board.ts` і ускладнює union для `diagram`/`answer`.

### Повернення зображення слайда (`get_slide_image`)

1. **PNG у MCP `ImageContent` блоці, лише метадані в `structuredContent`** — не роздуває JSON-відповідь і відповідає нативному формату зображень MCP. `outputSchema` містить `{ material, page, width, height, mimeType: 'image/png' }`.
2. Base64 усередині `structuredContent` — відхилено (подвійна серіалізація, невідповідність MCP ImageContent).

### Мінімальний набір `lesson_*` і `learner_*` (припущення)

1. **Мінімальний набір за SPEC і AGENT-09:**
   - `lesson_get_state` — поточний стан уроку (етапи, активний етап, активна мікрозадача, рівень підказки, остання впевненість).
   - `lesson_set_stage` — перехід на етап шаблону з опційним стислим підсумком попереднього етапу (економія контексту, AGENT-07).
   - `lesson_save_summary` — підсумок уроку, ключові тези й анонс наступного (LESSON-04).
   - `learner_get_state` — стан понять, слабкі/згасаючі поняття і хибні уявлення курсу (назва з AGENT-09).
   - `learner_record_misconception` — фіксація хибного уявлення, коли студент упевнений, але помилився (назва з AGENT-09); поле `confidence` не передається моделлю, його додає застосунок.
2. Надання моделі `lesson_request_hint` або `learner_record_evidence` — не обрано, бо драбину підказок ініціює студент (SPEC / LESSON-03), а докази засвоєння мають писати детермінований код (`checkers`, `submit_verdict`, раннер підказок), щоб модель не могла напряму завищувати розуміння.

## Рішення

- **21 інструмент у `packages/contracts/src/mcp.ts`:** 9 інструментів дошки (`board_add_frame`, `board_add_text`, `board_add_curve`, `board_add_series`, `board_add_slide`, `board_add_image`, `board_add_diagram`, `board_annotate`, `board_add_answer_frame`), `submit_verdict`, 3 інструменти матеріалів (`search_materials`, `read_material`, `get_slide_image`), 3 `lesson_*`, 2 `learner_*`, 3 інструменти артефактів навчання (`concepts_save`, `plan_save`, `review_items_save`).
- **Обидві схеми (`inputSchema` і `outputSchema`)** мають верхньорівневий `type: "object"` і `additionalProperties: false` (усі обʼєкти закриті).
- **Повторна валідація zod на межах:** `parseToolInput(name, raw)` і `parseToolOutput(name, raw)` делегують у спільний узагальнений helper `parseToolPayload`, повертають `{ ok: true, data } | { ok: false, error }` зі структурованими кодами `unknown_tool | invalid_input | invalid_output`. Перевірка імені використовує `hasOwnProperty` (захист від `toString`, `constructor`, `__proto__`).
- **Повторне використання `MaterialRef` із `board.ts`:** `MaterialRef` експортовано з `board.ts` без зміни його поведінки (щоб не зачіпати `board.schema.json`). У `mcp.ts` його обгорнуто в `SafeMaterialPath` із додатковими перевірками на NUL-байти (`\0`) та URL-схеми на початку шляху (`file:`, `http:` тощо); дубль `RelativeMaterialPath` видалено.
- **Обмеження розмірів і `get_slide_image`:** PNG із `get_slide_image` передається як MCP `ImageContent` блок, а `outputSchema` (`structuredContent`) містить лише метадані (`material`, `page`, `width`, `height`, `mimeType: 'image/png'`). На всі base64-поля в `mcp.ts` і `provider.ts` (`PngImage.data`, `PromptContentBlock.data`) встановлено ліміт `MAX_IMAGE_BASE64_CHARS` (8 MiB base64); на `ReadMaterialOutput.content` — `MAX_MATERIAL_CONTENT_CHARS` (200 000 символів із прапорцем `truncated: boolean`). Обмеження `FrameSnapshot.image.data` у `board.ts` лишається окремою правкою, оскільки у цій задачі `board.ts` дозволено змінювати лише для експорту `MaterialRef`.
- **`submit_verdict` лише для `freehand`:** числові відповіді, напрямок зсуву і вибір варіанта перевіряє код локально (`QUESTIONS.md` п.2). Із входу прибрано `checkType`, `answer`, `nextHintAvailable`; із виходу прибрано `answer`. Опис інструмента прямо зазначає «only for freehand answers». За рішенням 18 опційне поле `region` `[0..1]` у коментарях привʼязується до отриманого моделлю знімка фрейму відповіді, дозволене лише для коментарів вердикту й ніколи не використовується для розміщення елементів дошки; якщо `region` не передано — коментар стосується всього фрейму.
- **Поля, якими володіє застосунок (заборонені у вході моделі):**
  - `plan_save`: модель передає `PlanItemProposal` без `status` і `locked`; застосунок зберігає заблоковані/завершені пункти, а `PlanSaveOutput` повертає `lockedCount` і опційний read-only масив `items` із `status`/`locked`.
  - `learner_record_misconception`: `confidence` прибрано з вхідної схеми (застосунок знає впевненість студента); опис прямо визначає хибне уявлення як ситуацію «learner is confident but wrong».
  - `review_items_save`: `ReviewItemPlaceholder` — `discriminatedUnion('check', [...])`, де code-checked типи обовʼязково містять дані для локальної перевірки (`expectedAnswer` для `number`, `directions` + `expectedAnswer` для `direction`, `options` + `expectedAnswer` для `choice`), а `freehand` їх не має і відхиляє.
- **Уточнення описів і дефолтів:** для опційного `courseId` (у `search_materials`, `read_material`, `get_slide_image`) задокументовано дефолт — поточний курс активного уроку; у `board_add_diagram`/`board_annotate` зазначено, що анотації до Mermaid чіпляються до всього блоку (`QUESTIONS.md` п.13); у всіх `board_add_*` вказано, що `frameId` повертає `board_add_frame`.
- **Тимчасові заглушки CONTRACT-05:** 18 схем `*Placeholder` перенесено у внутрішній модуль `packages/contracts/src/mcp-placeholders.internal.ts` і **не** реекспортуються публічно з `index.ts`. Після виконання CONTRACT-05 їх замінить імпорт із `lesson.ts`/`learning.ts` окремим `contract-change`.
- **Контракт `provider.ts`:**
  - `ProviderId`: `'antigravity' | 'claude-code' | 'codex'`.
  - `ProviderCommandConfig`: `{ command, args, env? }` — структурований обʼєкт; `CommandBinary` відхиляє shell-рядки, пробіли у `command` та inline env-префікси (`KEY=value`).
  - Пресети (типізовані дані/конфіг без рантайм-коду):
    - `antigravityCommand({ command?, profileDir, login? })` формує команду `{ command: 'agy', args: ['acp', ...(login ? ['--login'] : []), '--gemini-dir', profileDir, '--app-data-dir', 'antigravity-cli'], env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true' } }`. `profileDir` обовʼязково абсолютний (POSIX `/…`, Windows `C:\…` або UNC `\\host\share…`), надходить із конфігу, ніколи не хардкодиться.
    - `claudeCodeCommand({ command? })` і `CLAUDE_CODE_SESSION_REQUIREMENTS` описують адаптер `@agentclientprotocol/claude-agent-acp` (ADR 0002) та вимогу клієнту викликати `session/set_mode` у `'default'` і передати ізоляційні `_meta`-опції (уточнюється у SPIKE-03).
  - `McpServerConfig` для `http` обмежує `url` схемою `z.url()` із loopback-хостом (`127.0.0.1`, `::1`, `localhost`) і протоколом `http`/`https` (порт ≤ 65535).
  - `ProviderCapabilities`: `mcp.stdio: true` (гарантовано ACP), `mcp.http` опційно, `quotaStatus: false` для `agy`, `imagePrompts`, `usageReporting`, `thoughtLevel`.
  - `AuthStatus`: `discriminatedUnion` на `ok | required | unavailable`. Англомовний рядок `hint` замінено на структуровані поля `onboarding: 'login' | 'workspace_gcp_disabled' | 'other'` і опційний `loginCommand: ProviderCommandConfig`; UI локалізує текст сам. `mapAcpAuthError` мапить JSON-RPC `-32000` (із `auth` у повідомленні) у `status: 'required'`, `onboarding: 'login'`. Стан `workspace_gcp_disabled` визначається з відмови інтерактивного входу (сторінка Workspace про вимкнений GCP), а не з самого `-32000`.
  - Життєвий цикл сесії: `turnMs` → `session.cancel()` (`session/cancel`) → `cancelGraceMs` → `session.kill()`. `DEFAULT_SESSION_TIMEOUTS` виводиться напряму з дефолтів `SessionTimeouts` (`SessionTimeouts.parse({})`).
  - `StopReason` включає `'end_turn' | 'cancelled' | 'max_tokens' | 'limit_reached' | 'timeout' | 'killed' | 'error'`.
  - `AgentSessionEvent` має zod-схему (`discriminatedUnion` за `type`) разом із виведеним TS-типом.
  - `PermissionRequest` / `decideToolPermission`: рішення виключно за точною ідентичністю (`serverName` + `toolName` з allowlist), ніколи за підрядком `title` чи всього виклику. `parseMcpPermissionIdentity` приймає лише точний формат `mcp(<server>/<tool>)`. Варіанти — лише `'allow' | 'deny'` (без `always`).
  - `TurnUsage`: усі лічильники токенів опційні; `ContextUsage`: `{ used, size }`.
  - `thoughtLevel`: опція конфігу провайдера (дефолт `'low'`).
  - Жодних глобалів Node/DOM (`AbortSignal`, `URL` тощо) у типах контрактів, щоб пакет збирався з `lib: ["ES2023"]` і `types: []`.
- **Згенеровані JSON Schema:** `mcpJsonSchemas()` у `src/json-schema.ts`, перевірка розбіжності — у `src/json-schema.test.ts` (`toMatchFileSnapshot('../schemas/mcp.schema.json')`), оновлюється скриптом `pnpm --filter @tutor/contracts gen:schemas`.

## Наслідки

- `agent-bridge` (AGENT-01..09) реалізує `AgentProvider`/`AgentSession`, використовує `antigravityCommand`/`claudeCodeCommand`, `CLAUDE_CODE_SESSION_REQUIREMENTS`, реєструє інструменти з `mcpTools`, повертає PNG у `get_slide_image` як MCP `ImageContent`, використовує `parseToolInput`/`parseToolOutput`, `mapAcpAuthError`, `parseMcpPermissionIdentity`, `decideToolPermission` і zod-схему `AgentSessionEvent`.
- `packages/testkit` (QA-01) реалізує фейкового ACP-агента проти `AgentProvider`/`AgentSession` і може імпортувати фікстури з `packages/contracts/src/fixtures/mcp.ts`.
- CONTRACT-05 (`lesson.ts`, `learning.ts`) після мерджу замінює внутрішній файл `mcp-placeholders.internal.ts` окремим `contract-change` PR.
- `packages/board` (BOARD-07) враховує, що `VerdictCommentPlaceholder.region` (рішення 18) — це нормалізовані `[0..1]` координати всередині знімка фрейму відповіді, дозволені лише для коментарів вердикту, і ніколи не координати розкладки дошки.
- UI локалізує тексти онбордингу за `AuthStatus.onboarding` (`login`, `workspace_gcp_disabled`, `other`) і показує `AuthStatus.loginCommand`, якщо він присутній.
