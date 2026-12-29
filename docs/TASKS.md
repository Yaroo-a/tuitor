# TASKS — десктопний ШІ-тютор (v1)

Розбивка специфікації v1 (+ доповнення «План навчання курсу») на задачі для команди агентів Claude Code: оркестратор (головна сесія) + 7 сабагентів. Продуктового коду тут немає.

---

## 1. Ролі агентів

Кожна роль = `.claude/agents/<name>.md`. Власність над файлами не перетинається; зміни в чужій зоні — тільки через задачу власника.

| Роль | Зона відповідальності | Володіє | Межує з |
|---|---|---|---|
| `architect` | Оркестрація/інтеграція: контракти, монорепо, CI, Electron main/preload, конфіг, шина подій, IPC, хост сервісів, хоткеї, ревʼю всіх PR | `packages/contracts/`, `apps/desktop/src/main/`, `apps/desktop/src/preload/`, кореневі конфіги, `.github/`, `.claude/`, `docs/adr/` | усіма |
| `board-engine` | Дошка: Excalidraw (MIT) як основа UI і редагування + шар тютора (MathJax SVG, криві, графіки, блокування від гумки/undo студента), перо (тиск, згладжування), шари тютор/студент, layout-рушій, рендер усіх примітивів, фрейм відповіді, знімок фрейму, оверлей вердикту, збереження дошки | `packages/board/` | agent-bridge (MCP-інструменти викликають API дошки), ui-pet (монтує `<Board/>`), data-ingest (дані для серій/слайдів/зображень) |
| `agent-bridge` | ACP-клієнт, провайдери (agy, Claude Code, Codex), MCP-сервер і всі його інструменти, потік чату, флоу «Перевір», економія контексту, ліміти/відновлення | `packages/agent-bridge/`, `packages/mcp-server/` | board-engine, learning-engine (логіка за інструментами), architect (хост) |
| `data-ingest` | SQLite-шар і FTS, файлова структура бібліотеки, Moodle-синк (API), YouTube-субтитри (yt-dlp), PDF/pptx, зовнішні дані (World Bank/FRED/НБУ, Wikimedia) | `packages/storage/`, `packages/ingest/`, `packages/data-sources/` | learning-engine (стан учня у БД), agent-bridge (`search_materials`), board-engine |
| `learning-engine` | Шаблони і раннер уроку, драбина підказок, локальні перевірки, граф понять, план навчання курсу, модель засвоєння (розуміння, FSRS, хибні уявлення, пропагація), повторення, режим іспиту, промпти тютора | `packages/lesson/`, `packages/learning/`, `packages/checkers/`, `templates/lessons/`, `packages/lesson/prompts/` | agent-bridge, data-ingest, ui-pet |
| `ui-pet` | Renderer-застосунок: дизайн-система, теми, розкладка, чат, смуга плану уроку, головний екран, налаштування, матеріали/історія, карта курсу, план курсу, щоденне повторення, пет | `apps/desktop/src/renderer/`, `packages/ui/`, `packages/pet/` | board-engine (вбудовує дошку), architect (IPC), learning-engine (стан) |
| `qa` | Тест-кіт (фейковий ACP-агент, моки Moodle/API), e2e на Playwright-Electron, крос-ОС ручні чеклісти, регресія мілстоунів | `packages/testkit/`, `e2e/`, `docs/qa/` | усіма (рецензує PR, що змінюють флоу) |

Юніт-тести пише власник пакета у своїй зоні; `qa` — інтеграційні/e2e.

---

## 2. Структура монорепо

pnpm workspaces + TypeScript project references, electron-vite для застосунку.

```
tutor/
  apps/desktop/
    src/main/          # architect: bootstrap, config, event bus, IPC, service host
    src/preload/       # architect: typed bridge
    src/renderer/      # ui-pet: React-застосунок
  packages/
    contracts/         # architect: TS-типи + zod + згенеровані JSON Schema
    board/             # board-engine
    agent-bridge/      # agent-bridge: ACP-клієнт, провайдери
    mcp-server/        # agent-bridge: MCP-сервер, інструменти
    storage/           # data-ingest: SQLite, міграції, FTS, бібліотека
    ingest/            # data-ingest: moodle/, youtube/, documents/
    data-sources/      # data-ingest: worldbank/, fred/, nbu/, wikimedia/
    lesson/            # learning-engine: шаблони, раннер, підказки, промпти
    learning/          # learning-engine: concepts, plan, mastery, fsrs, review
    checkers/          # learning-engine: локальні перевірки
    ui/                # ui-pet: дизайн-система
    pet/               # ui-pet: спрайти, стан-машина пета
    testkit/           # qa: fake ACP agent, моки
  templates/lessons/   # learning-engine: default.json, exam-prep.json
  e2e/                 # qa
  spikes/              # M0, не потрапляє в збірку
  docs/adr/  docs/qa/
  .claude/agents/  CLAUDE.md
```

### Контракти, що створюються першими (`packages/contracts`)

| Контракт | Вміст | Споживачі |
|---|---|---|
| `board.ts` | Примітиви дошки: `Frame`, `Text{latex}`, `Curve{curve,shift}`, `Series{series,country,years}`, `Slide{slide,page}`, `Image`, `Diagram{blocks|mermaid}`, `Annotation{targetId}`, `AnswerFrame`; `BoardElementId`, `author: "tutor"|"student"`; `BoardApi` (add/update/annotate/snapshotFrame) | board, mcp-server, lesson |
| `events.ts` | Шина подій: `task_correct`, `task_wrong`, `stuck`, `hint_used`, `concept_mastered`, `concept_fading`, `lesson_done` + службові (`sync_done`, `limit_reached`, `lesson_stage_changed`, `plan_updated`) | усі, pet |
| `ipc.ts` | Канали main↔renderer, типи запит/відповідь | main, preload, renderer, board |
| `config.ts` | Конфіг: `libraryPath`, `moodleUrl`, `courses[]`, `provider`, `providers{}` (команди CLI), гарячі клавіші, тема | main, ingest, agent-bridge |
| `db/schema.sql` + `db.ts` | Таблиці: courses, materials, materials_fts, concepts, concept_edges, evidence, memory_state (FSRS), misconceptions, course_plan, plan_items, lessons, review_items, review_log, deadlines, sync_state, series_cache | storage, learning |
| `mcp.ts` | Каталог MCP-інструментів (імена, input/output-схеми) | mcp-server, testkit, lesson-промпти |
| `provider.ts` | `AgentProvider` (spawn, auth-стан, capabilities, usage), `AgentSession` | agent-bridge, testkit |
| `lesson.ts` | Шаблон уроку (етапи, дії тютора, моменти питань), `MicroTask` (тип перевірки: `number|direction|choice|freehand`), `Verdict` (`correct|partial|wrong`, коментарі з привʼязкою до області), `HintLevel` | lesson, checkers, board, mcp-server |
| `learning.ts` | `concepts.json` (поняття, залежності, джерела), `plan.json` (теми→поняття→уроки, привʼязка до дедлайнів, статус `done|skipped|pending`, `locked`), стани `new|learning|mastered|fading`, `Confidence` | learning, ui, mcp-server |

Правило: контракт змінює лише `architect` окремим PR з міткою `contract-change`; споживачі оновлюються у своїх задачах.

---

## 3. Мілстоуни

| Мілстоун | Зміст | Критерій «готово» (перевірюваний) |
|---|---|---|
| **M0 Спайки + фундамент** | Монорепо, контракти, спайк пера, спайки ACP | 1) `pnpm i && pnpm -r typecheck test` зелені в CI на Linux/Windows/macOS. 2) `docs/adr/0001-pen.md`: виміряні значення `pressure` (не константа 0.5) у Electron на Wayland/Hyprland і X11, потрібні прапорці Electron; `docs/adr/0005-board-engine.md`: власна дошка (SPIKE-04) — тиск, KaTeX→PNG офлайн, анімація кривої, розділення undo. 3) `docs/adr/0002-acp.md`: скрипт у `spikes/` проходить initialize → session/new з MCP-сервером → prompt → виклик тестового MCP-інструмента для `agy acp` (особистий акаунт в окремому профілі; Workspace-акаунт з вимкненим GCP не працює) і Claude Code через ACP-адаптер (звичайний акаунт); зафіксовано транспорт MCP. 4) Усі контракти розділу 2 змерджені. |
| **M1 Вертикальний зріз** | Один урок: агент малює 3 примітиви, студент пише, «Перевір» | На Linux Wayland: запуск застосунку → старт уроку з курсу з конфігу → агент через MCP ставить фрейм, текст з KaTeX, криву з анімацією зсуву, розкладка без перетинів → студент пише пером з тиском у «Твоя відповідь», ставить впевненість → «Перевір» (кнопка і хоткей) → до моделі йде лише PNG цього фрейму (перевіряє тест) → вердикт з коментарями поверх рукопису. Гумка/undo студента не чіпають елементи тютора. e2e з фейковим агентом зелений; ручний прогін з реальним `agy` задокументовано. |
| **M2 Повне ядро** | Усі примітиви, повний шаблон уроку, підказки, матеріали, синк, ліміти | 1) Усі 8 примітивів доступні як MCP-інструменти і покриті e2e. 2) Урок проходить 5 етапів дефолтного шаблону, чат відкритий весь час. 3) Драбина підказок 3 рівні. 4) Moodle-синк (мок у CI + ручний на реальному Moodle) інкрементальний; YouTube-субтитри; PDF/pptx; `search_materials` повертає результати FTS. 5) Реальні дані з World Bank/FRED/НБУ на дошці. 6) Вичерпання ліміту (симульоване) → урок збережено з дошкою → продовжено з іншим провайдером. 7) Провайдер, Moodle URL, предмети, шляхи — лише з конфігу (grep на хардкод у CI). |
| **M3 Навчальна модель і повторення** | Граф понять, план курсу, засвоєння, FSRS, хибні уявлення, recap, щоденна сесія, режим іспиту | 1) За явною дією агент будує `concepts.json` і `plan.json` з силабуса та завантажених матеріалів; після синку план оновлюється за явною дією, пройдене не змінюється (тест). 2) Симуляційні тести моделі засвоєння: формула доказів, FSRS-розклад, пропагація на передумову, запис хибного уявлення при «впевнено+неправильно». 3) Recap на початку уроку бере поняття, що згасають. 4) Щоденна сесія 5–10 хв, переважно code-checked формати, порядок згасає→слабкі. 5) Карта курсу з 4 станами; ручне «знаю/глибше». 6) Режим іспиту пропонується за 1–2 тижні до дати з Moodle. |
| **M4 Пет, дизайн, полірування** | Піксельний пет, ітерації дизайну, крос-ОС | 1) Пет реагує на всі 7 подій шини, росте від засвоєння, сумує при багатьох згасаючих (e2e на події). 2) Розкладка: дошка ~70%, чат згортається, смуга плану зверху, темна/світла теми. 3) Пройдено крос-ОС чекліст пера (Linux Wayland/X11, Windows, macOS) з неупакованими збірками. |

---

## 4. Задачі

Формат: **ID · назва** — роль · мілстоун · розмір · залежності. Розмір: S ≈ пів сесії, M ≈ сесія. L немає — розбито.

### M0 — спайки і фундамент

**ARCH-01 · Monorepo scaffold** — architect · M0 · M · —
pnpm workspaces, TS project refs, ESLint/Prettier, Vitest, electron-vite заготовка, GitHub Actions матриця linux/windows/macos.
- [ ] `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test` зелені локально і в CI на 3 ОС
- [ ] дерево папок відповідає розділу 2, порожні пакети експортують `index.ts`

**ARCH-02 · Agent definitions & CLAUDE.md** — architect · M0 · S · ARCH-01
`.claude/agents/<role>.md` для 7 ролей (зона, папки, заборони, команди тестів), кореневий `CLAUDE.md` з правилами розділу 6.
- [ ] 7 файлів агентів з явним переліком папок-власності
- [ ] CLAUDE.md містить DoD і правило contract-first
- [ ] (QA-01) CI-job `e2e` (YAML у PR #23), `e2e` у `pnpm-workspace.yaml`, кореневий скрипт `"e2e"`; виправити в CLAUDE.md команду DoD (`pnpm -r typecheck lint test` не працює — окремі команди); `.prettierignore` для lock-файлів

**SPIKE-01 · Pen pressure in Electron + tldraw on Linux/Wayland** — board-engine · M0 · M · ARCH-01
Мінімальний Electron + tldraw у `spikes/pen/`: логувати `pointerType`, `pressure`, `tiltX/Y`, частоту подій; перевірити Wayland/Hyprland (ozone-прапорці), X11, за можливості Windows/macOS.
- [ ] таблиця вимірів по ОС/сесії у `docs/adr/0001-pen.md`
- [ ] рекомендований набір прапорців Electron і параметри згладжування
- [ ] висновок go/no-go для tldraw (тиск доходить у draw-shape)

**SPIKE-02 · agy acp + MCP roundtrip** — agent-bridge · M0 · M · ARCH-01
`spikes/acp/`: ACP TS SDK запускає `agy acp`, передає MCP-сервер з одним тестовим інструментом, prompt з картинкою, отримує tool call і стрім відповіді. Університетський акаунт.
- [ ] скрипт відтворюваний, кроки авторизації описані в `docs/adr/0002-acp.md`
- [ ] зафіксовано: транспорт MCP (stdio/HTTP), підтримка image-content, чи віддає агент usage/помилку ліміту
- [ ] зафіксовано поведінку permission-запитів

**SPIKE-03 · Claude Code (+Codex) via ACP adapters** — agent-bridge · M0 · S · SPIKE-02
Той самий скрипт для Claude Code через ACP-адаптер (звичайний акаунт) і smoke для Codex-адаптера.
- [ ] таблиця відмінностей провайдерів (auth, MCP, image, usage) у ADR 0002

**SPIKE-04 · Own board engine (MIT stack)** — board-engine · M0 · M · SPIKE-01
tldraw відпав через ліцензію (production-ключ не працює з `file://`, телеметрія). `spikes/board/`: документ дошки зі своїми шарами; елементи тютора — React/SVG (KaTeX, крива з анімацією зсуву), перо студента — Canvas2D або Konva + perfect-freehand; знімок фрейму в PNG. Без видимих вікон на робочому столі людини (offscreen/headless), ручні кроки — інструкцією.
- [ ] `pressure` з Pointer Events доходить у штрих (синтетичне перо; хибні 0/0.5 розпізнаються), coalesced events використовуються
- [ ] KaTeX-формула і крива растеризуються в PNG фрейму офлайн (порівняти `foreignObject` vs MathJax SVG)
- [ ] анімація зсуву кривої ~60 fps одночасно з малюванням пером
- [ ] модель документа: гумка й undo студента не чіпають елементи тютора (тест)
- [ ] `docs/adr/0005-board-engine.md`: обрані бібліотеки з версіями й ліцензіями, виміри, вердикт

**SPIKE-05 · Excalidraw integration + tutor layer** — board-engine · M0 · M · SPIKE-04
Людина обрала Excalidraw як основу дошки (QUESTIONS п.17, ревізія): дизайн і функціонал як у Excalidraw 1 в 1. `spikes/board/excalidraw/`: `@excalidraw/excalidraw` в Electron офлайн (шрифти й ассети локально, `EXCALIDRAW_ASSET_PATH`, без телеметрії), шар тютора поверх. Без видимих вікон на робочому столі людини.
- [ ] елементи тютора (формула MathJax SVG, крива, фрейм) додаються з коду (`updateScene`/`convertToExcalidrawElements`), заблоковані; гумка й undo студента їх не змінюють (`captureUpdate`), тест
- [ ] анімація зсуву кривої: заміна кадрів або оверлей — виміряти плавність разом з пером
- [ ] знімок фрейму відповіді в PNG (`exportToBlob` з підмножиною елементів) включає формули/криві
- [ ] тиск пера доходить у freedraw (синтетичне перо, хибні 0/0.5), coalesced events
- [ ] розділ «Excalidraw» у `docs/adr/0005-board-engine.md`: версія, ліцензія, що взято з SPIKE-04, обмеження, вердикт

**CONTRACT-01 · Board primitives schemas** — architect · M0 · M · ARCH-01
zod-схеми всіх примітивів і `BoardApi`, експорт JSON Schema для MCP; приклади зі специфікації як фікстури.
- [ ] усі 8 примітивів + `AnswerFrame` + `author`
- [ ] приклади зі специфікації валідні, невалідні — відхиляються (тести)

**CONTRACT-02 · Events, IPC, config** — architect · M0 · S · ARCH-01
`events.ts`, `ipc.ts`, `config.ts` за розділом 2.
- [ ] 7 подій пета + службові типізовані
- [ ] конфіг-схема з дефолтами, без жодних конкретних URL/предметів

**CONTRACT-03 · SQLite schema** — architect · M0 · M · ARCH-01
`schema.sql` + TS-типи рядків; таблиці розділу 2, FTS5 для матеріалів, міграційна нумерація.
- [ ] схема застосовується до порожньої БД у тесті
- [ ] ADR вибору драйвера SQLite (див. відкриті питання)

**CONTRACT-04 · MCP tool catalog + AgentProvider** — architect · M0 · M · CONTRACT-01, SPIKE-02
Каталог інструментів: `board_add_frame`, `board_add_text`, `board_add_curve`, `board_add_series`, `board_add_slide`, `board_add_image`, `board_add_diagram`, `board_annotate`, `board_add_answer_frame`, `submit_verdict`, `search_materials`, `read_material`, `get_slide_image`, `lesson_*`, `learner_*`, `concepts_save`, `plan_save`, `review_items_save`. Інтерфейс `AgentProvider`/`AgentSession`.
- [ ] кожен інструмент має input/output-схему і опис для моделі
- [ ] `AgentProvider` покриває spawn, auth-статус, usage (опційно), cancel

**CONTRACT-05 · Lesson, task, verdict, concepts, plan schemas** — architect · M0 · M · ARCH-01
`lesson.ts`, `learning.ts`: шаблон уроку як дані, `MicroTask`, `Verdict`, `HintLevel`, `Confidence`, `concepts.json`, `plan.json`.
- [ ] приклад дефолтного шаблону (5 етапів) валідний
- [ ] `plan.json` підтримує порядок, пропуск, статус, `locked` для пройденого, привʼязку до дедлайнів

**CONTRACT-06 · Provider contract alignment after SPIKE-03** — architect · M0 · S · CONTRACT-04, SPIKE-03
`contract-change` у `provider.ts`/`mcp.ts` за знахідками SPIKE-03 і ревʼю PR #5/#6 (ADR 0002 «Відмінності провайдерів»).
- [ ] `claudeCodeCommand`: запуск адаптера як `node <adapter>/dist/index.js` + env з ADR 0002; `command` з пробілами в шляху (Windows `Program Files`) дозволений, без shell
- [ ] ідентичність інструмента: Claude-форма `mcp__<server>__<tool>` (з `_meta.claudeCode.toolName`, пріоритетніша за title), окремий екстрактор на провайдера, порівняння з точними іменами allowlist
- [ ] `requiredMode: 'default'` (fail closed, якщо режим недоступний) і типізовані `sessionMeta` (`_meta.claudeCode.options`: settingSources, strictMcpConfig, tools, skills, persistSession)
- [ ] `quotaStatus` для Claude + схема `QuotaStatus` (five_hour/seven_day), `cachedWriteTokens` у `TurnUsage`; `-32603 org_config_required_unavailable` — транзитна помилка з повтором, не auth
- [ ] таймаути на `initialize`/`session/new`; env агента = allowlist + env провайдера; `FrameSnapshot.image.data` з `.max()`; рішення щодо `parentId` фрейму відповіді (з ADR 0005)
- [ ] `cwd` сесії в `SpawnSessionOptions`; `requiredMode`/`sessionMeta` з agent-bridge (TODO(CONTRACT-06)) перенести в контракт; `parentId` фрейму відповіді = id фрейму тютора (SPIKE-05)
- [ ] refine: `parentId` фрейму відповіді вказує на `frame`-примітив тютора, фрейм відповіді не може бути батьком; знімок = рівно прямокутник фрейму без padding (однозначність region п.18)

**CONTRACT-07 · Answer input and review tolerance** — architect · M1 · S · CONTRACT-05, CHECK-01
`contract-change` за ревʼю CHECK-01: опційні `raw`/`unit` в `AnswerValue.number` (розбір рядка й одиниць — у checkers), опційний `tolerance` у `NumberReviewItem`. Зробити до LESSON-01 раннера. Не зараз: `code/params` у `VerdictComment` (разом з i18n), multiple choice (лише коли вимагатиме SPEC або шаблон).
- [ ] нові поля опційні, споживачі (checkers, mcp) не ламаються; тести
- [ ] (ревʼю SHELL-02) службова подія/стан `config_load_failed` (renderer показує, що конфіг битий і застосовано дефолти); main SHELL-03 підключає `getLoadError()`; `libraryPath` перевіряється в main

**CONTRACT-08 · Micro-task registration and tool results** — architect · M1 · S · CONTRACT-05, LESSON-01
`contract-change` за звітом LESSON-01: (1) як `MicroTask` з еталонною відповіддю потрапляє в застосунок — MCP-інструмент на кшталт `lesson_set_micro_task` (еталон зберігає застосунок, ніколи не повертається в renderer/студенту) або генерація з картки кодом; (2) домовленість, що MCP-сервер передає раннеру `{toolName,input,output}` наших інструментів (`reportToolResult`), бо `AgentSessionEvent.tool_call` не містить аргументів; (3) експорт фікстур контракту для тестів споживачів.
- [ ] контракт покриває те, що раннер LESSON-01 робив через `registerMicroTask`/`reportToolResult`; сам перехід раннера і промптів — LESSON-07
- [ ] `reportToolResult` — лише від нашого MCP-сервера (довіра задокументована в ADR 0014)
- [ ] (STORE-01) SQL-міграції експортуються з `@tutor/contracts` (рядки або `exports`), а не через структуру каталогів; зафіксувати: `materials.rel_path` і `MaterialRef` — відносно каталогу курсу (`slides/lecture5.pdf`) — рішення оркестратора
- [ ] (ревʼю BOARD-04) `AddElementResult.warning` (напр. помилка LaTeX → модель бачить, що формула показана текстом)
- [ ] (ревʼю CONTRACT-07) `tolerance` у картках повторення обмежений зверху (модель не може задати допуск, з яким правильна будь-яка відповідь; для очікуваного 0 окреме правило)

**CONTRACT-09 · Turn channel, board timeout and expiry** — architect · M1 · S · CONTRACT-08
Контракти для першого живого уроку і ADR 0015: `LessonRunner` живе в main (`LessonHost`), main перевіряє й звітує раннеру, відмова лише до малювання, вердикт показується одним шляхом (відповідь `lesson:check`).
- [ ] `BoardCommandError.code` має `timeout`; `board:command` має опційний `expiresAt`; push-канал `agent:turn` (`started`/`finished`) валідується; `finished` без `stopReason` і `taskReady` поза `stage` відхиляються
- [ ] payload без `expiresAt` далі проходить; JSON Schema перегенеровано
- [ ] коментар довіри до `ToolResultReport` уточнено, ADR 0015 і посилання в ADR 0014

### M1 — вертикальний зріз

**SHELL-01 · Electron skeleton** — architect · M1 · M · ARCH-01, SPIKE-01
main/preload/renderer, contextIsolation, прапорці Wayland з ADR 0001, одне вікно.
- [ ] `pnpm dev` запускає вікно на Linux Wayland і X11
- [ ] renderer без Node-доступу, лише preload API
- [ ] (BOARD-01) CI-job `board-selftest`: xvfb-run + `pnpm --filter @tutor/board selftest --ozone=x11 --no-sandbox`, артефакт звіту (фрагмент у PR #14)
- [ ] renderer підключає Vite-плагін `@tutor/board/vite` (шрифти Excalidraw локально); CSP забороняє http(s) (фолбек шрифтів на esm.sh)

**SHELL-02 · Config loader, event bus, typed IPC** — architect · M1 · M · SHELL-01, CONTRACT-02
Завантаження/валідація конфігу з userData, шина подій у main з ретрансляцією в renderer, типізований IPC.
- [ ] невалідний конфіг → зрозуміла помилка, не краш
- [ ] подія з main доходить у renderer і навпаки (тест)
- [ ] (ревʼю CONTRACT-02) шляхи провайдера (`adapterEntry`, `profileDir` тощо) з renderer — лише через нативний діалог або з перевіркою існування/виконуваності в main; `board:command-result` лише для pending `requestId` один раз; `agent:*` звіряє активний `sessionId`

**SHELL-03 · Service host** — architect · M1 · M · SHELL-02, STORE-01, AGENT-03, AGENT-01
Запуск/зупинка storage, MCP-сервера, ACP-сесії; graceful shutdown, логування в файл.
- [ ] закриття вікна не лишає дочірніх процесів CLI
- [ ] падіння CLI → подія в UI, застосунок живий
- [ ] (STORE-01) `@electron/rebuild` для `better-sqlite3` під Electron на 3 ОС у збірці/пакуванні; `better-sqlite3` в externals/asarUnpack; файл БД у `userData`; SQL-міграції доступні в бандлі (ресурси або експорт рядками з контракту)
- [ ] (ревʼю SHELL-01) не-IpcError з handler-ів не протікають message у renderer (обгортка); permission handler перевіряє origin

**SHELL-05 · Config error wiring in main** — architect · M1 · S · CONTRACT-07, SHELL-03
За ADR 0013: main після `configStore.load()` емітить `config_load_failed` і додає `loadError` у відповідь `config:get`; без шляхів і тексту помилок. Показ у renderer — задача ui-pet за дизайном людини.
- [ ] битий `config.json` → подія і `loadError`, після успішного `config:update` стан очищено (тести)
- [ ] `backupWritten` відповідає тому, що реально зробив config-store

**SHELL-06 · Desktop leak boundary** — architect · M1 · S · AGENT-04, LESSON-07
Борги ADR 0014 у `apps/desktop` після AGENT-04.
- [ ] (ревʼю AGENT-04) `main/mcp/host.ts` не перекриває безпечний `onError` і не пише дамп zod із входом інструмента в stderr
- [ ] (ревʼю CONTRACT-08) тест межі: жоден `agent:event`, `lesson:*` чи запис у лог не містить зареєстрованого еталона
- [ ] застарілий коментар `main/mcp/entry.ts` і статус відкритого шляху в ADR 0014 оновлені

**SHELL-07 · Turn queue, session intent, board timeout** — architect · M1 · M · CONTRACT-09, SHELL-06
Одна FIFO-черга ходів у main (`SessionTurns`) для етапу, чату і «Перевір».
- [ ] два одночасні `prompt` ідуть послідовно; `agent:turn` дає рівно одну пару started/finished на хід
- [ ] (ревʼю UI-02) `agent:prompt` відхиляється лише тоді, коли агент не отримав ходу; тест «відмова → повтор» бачить один prompt в агента
- [ ] (ревʼю SHELL-03) stop → start → stop без очікування не лишає сесію запущеною
- [ ] обрив CLI і зупинка завершують усі ходи в черзі, жоден проміс не висить
- [ ] таймаут брокера дає код `timeout`; кожен `board:command` має `expiresAt`
- [ ] (ревʼю CONTRACT-09) записано й перевірено інваріант `agent:turn`: хід, відхилений у черзі до старту, не дає ні `started`, ні `finished`; renderer, що пропустив `started`, приймає `finished`

**SHELL-08 · Lesson host: start, stop, tool reports** — architect · M1 · M · SHELL-07, AGENT-05, LESSON-09
`LessonHost` у main володіє уроком і `LessonRunner`; повідомлення `tool` у внутрішньому протоколі сокета; `@tutor/lesson` у збірці desktop.
- [ ] `lesson:start` для курсу з конфігу запускає сесію й етап; невідомий курс, битий шаблон чи активний урок → помилка без запуску CLI
- [ ] e2e: фейковий агент реєструє задачу, ставить фрейм, раннер у `awaiting_answer`; невідповідні варіанти відхилено до малювання, фрейму на дошці немає
- [ ] (ревʼю LESSON-07) після малювання `no_active_turn` ніколи не стає помилкою інструмента; запізнілий звіт не змінює стан; до малювання в чат-ході main може відмовити
- [ ] `lesson:stop` і закриття вікна не лишають процесів; `__tutorE2E` видалено
- [ ] (ревʼю CONTRACT-09) перезавантаження renderer (Ctrl+R) зупиняє урок, після нього `lesson:start` працює
- [ ] (ревʼю LESSON-08) preflight → малювання → звіт серіалізовані: паралельні виклики моделі не ставлять два фрейми
- [ ] (SHELL-07) preflight приймається лише під час ходу етапу (`currentTurn()?.kind === 'stage'`), а не поки хід чекає в черзі
- [ ] (ревʼю SHELL-07) `cancel()` з обгортки етапу не скасовує чужий хід (чат); тест на запізнілий `process_exit` старої сесії
- [ ] (ревʼю AGENT-05) таймаут моста хоста ≥ 20 с (більший за брокер дошки 15 с); `accepted: false` від `resolve` логується без вмісту; дозволи агента звужено до `M1_TOOL_NAMES`; кореневий `engines` узгоджено з ≥ 22.18
- [ ] зібраний застосунок читає шаблони й промпти з `out/main`; `snapshotFrame` із сокета відхилено; дозволи агента обмежені списком M1
- [ ] (SHELL-06) межовий тест витоків покриває `lesson:start`, `lesson:stop` і повідомлення `tool`
- [ ] (ревʼю SHELL-06) `ipc.ts` і `board-ipc-server.ts` не логують повний текст помилки обробника чи `prompt()`; `errorSummary` додає кадри стека без `message`; невідомий тип події агента не проходить у renderer без явного рішення

**SHELL-09 · Check flow in main** — architect · M1 · S · SHELL-08
`lesson:check`: код-типи через `checkers`, freehand через знімок і хід моделі; подія `task_correct|task_wrong`.
- [ ] number/direction/choice: нуль викликів моделі, вердикт і подія
- [ ] freehand: у prompt рівно одне зображення — PNG саме цього фрейму; у тексті є впевненість
- [ ] вердикт повертається до кінця ходу; без `submit_verdict` — `no_verdict` без автоповтору, наступна спроба працює (QUESTIONS п.24)
- [ ] чужий `taskId`/`frameId`, друга перевірка, ліміт і скасування дають окремі коди; події немає; «частково» події не дає (п.23)
- [ ] прострочений знімок не запускає хід моделі
- [ ] (ревʼю LESSON-08) `submit_verdict` приймається лише під час свого ходу перевірки: пізній вердикт скасованої перевірки не зараховується новій
- [ ] (ревʼю SHELL-07) черга віддає `turnId` перевірки й дозволяє зняти хід, що ще чекає; тест на `images_not_supported`
- [ ] (ревʼю SHELL-08) після таймауту дошки другий фрейм відповіді не ламає перевірку: знімок і вердикт звіряються з `frameId` зареєстрованої пари; перед малюванням є мінімальний залишок часу
- [ ] (ревʼю SHELL-08) невдалий `lesson:start` не викидає попередній урок, який ще можна перевірити кодом; тест на `render-process-gone`; ADR 0015 однаково описує падіння CLI (рядки 13 і 27)
- [ ] (ревʼю LESSON-09) freehand, коли сесія вже мертва (`killed`, `error`): окремий код і причина для студента, а не `no_verdict`; код-типи перевіряються й без сесії
- [ ] (SHELL-06) межовий тест витоків покриває `lesson:check`, `app:event` і промпт перевірки в лозі

**STORE-01 · SQLite layer + library layout** — data-ingest · M1 · M · CONTRACT-03, CONTRACT-02
Драйвер, міграції, репозиторії; резолвер `<library>/<course>/{slides,transcripts,assignments,notes,lessons}/` + `concepts.json`, `plan.json`; створення курсу з конфігу.
- [ ] міграції ідемпотентні
- [ ] шляхи лише з конфігу; тест на тимчасовій бібліотеці

**BOARD-01 · Board engine + tutor/student layers** — board-engine · M1 · M · SPIKE-05, CONTRACT-01
Компонент `<Board/>`, мітка `author` на shape, гумка/undo студента ігнорують елементи тютора, тютор-елементи заблоковані від редагування.
- [ ] тест: стерти/undo після малювання поверх тютор-елемента не змінює його
- [ ] `BoardApi` реалізований як фасад
- [ ] (SPIKE-05) основа — Excalidraw з `spikes/board/excalidraw`; `UIOptions` + власний `MainMenu` без «Бібліотеки» й зовнішніх посилань, без шрифту Xiaolai (QUESTIONS п.19)
- [ ] guard тютор-елементів порівнює семантичні поля, а не `version`; e2e справжнього «Розблокувати все» через CDP; тест «гумка поверх формули»
- [ ] самотест пера обовʼязковий у CI при оновленні Excalidraw (точний пін, без авто-мерджу оновлень)

**BOARD-02 · Pen pressure & smoothing** — board-engine · M1 · S · BOARD-01
Pointer Events тиск у ширину штриха, згладжування за ADR 0001, коректна поведінка мишею.
- [ ] штрих з різним тиском має змінну ширину (візуальний снапшот-тест)

**BOARD-03 · Layout engine** — board-engine · M1 · M · CONTRACT-01
Чиста функція: послідовність фреймів/елементів → позиції згори вниз без перетинів, вимір висоти контенту, перерозкладка при зміні; авто-скрол до нового фрейму.
- [ ] property-тест: жодних перетинів для випадкових наборів
- [ ] модель ніде не передає координати

**BOARD-04 · Frame + Text/KaTeX primitives** — board-engine · M1 · S · BOARD-01, BOARD-03
Рендер `Frame` і `Text` з `latex: true` через KaTeX.
- [ ] `{"text":"Y = C + I + G","latex":true}` рендериться формулою
- [ ] помилка LaTeX → текст із позначкою, не краш
- [ ] (ревʼю BOARD-03) замінити `tutor/layout.ts` новим рушієм `layout/` (без дублювання Rect/overlaps/констант); `groupBoardElements` не відкидає мовчки елементи фрейму відповіді; дублікати id → помилка; property-тест з NaN/Infinity/відʼємними розмірами

**BOARD-05 · Function curve with parameter animation** — board-engine · M1 · M · BOARD-04
Каталог кривих (demand, supply, …) як дані, рендер осей/кривої, анімація `shift.from→to` (Motion або rAF), програвання повторно.
- [ ] `{"curve":"demand","shift":{"from":0,"to":20}}` анімує зсув
- [ ] новий тип кривої додається без зміни рендера

**BOARD-06 · Answer frame + confidence + frame snapshot** — board-engine · M1 · M · BOARD-02, BOARD-04, CONTRACT-05
Фрейм «Твоя відповідь» поруч із задачею, вибір впевненості (впевнено/не дуже/вгадую), віджети для структурованої відповіді (число/напрямок/варіант) за типом `MicroTask`, `snapshotFrame(id)` → PNG лише цього фрейму.
- [ ] PNG містить лише штрихи фрейму (тест розміру/вмісту)
- [ ] «Перевір» неактивна без вибору впевненості
- [ ] (ревʼю BOARD-02) з пером перетягування поза дошкою не губить pointermove (`pen/addon.ts`, pointer capture); прибрати тестовий `fixTailPressure`; відхилення згладжування від ADR 0001 — в ADR 0005

**BOARD-07 · Verdict overlay** — board-engine · M1 · S · BOARD-06
Відображення `Verdict`: статус правильно/частково/ще ні, коментарі з привʼязкою до областей поверх рукопису (тютор-шар).
- [ ] коментарі не зсувають рукопис і не стираються гумкою студента
- [ ] (CONTRACT-08) `SceneWarning` про LaTeX → `AddElementResult.warning` (`latex_invalid`)
- [ ] (ревʼю BOARD-06) після зміни `taskId` у фреймі старі штрихи не рахуються відповіддю на нове питання і не потрапляють у `snapshotFrame`; рішення записане в ADR 0005
- [ ] (ревʼю BOARD-06) нове питання в іншому наявному фреймі знімає вже надісланий фрейм як ціль хоткея (`controller.ts`: `added.length > 0 || reset.length > 0`), є тест

**BOARD-13 · Verdict knows the answer changed** — board-engine · M1 · S · BOARD-07
(ревʼю BOARD-07) Дошка запамʼятовує відповідь у `submitCheck` і порівнює в `showVerdict`.
- [ ] значення або рукопис змінено між `submitCheck` і `showVerdict` → вердикт одразу з позначкою «змінено»
- [ ] без змін або зі зміною лише впевненості позначки немає
- [ ] повернення до того самого значення не дає хибної позначки; штрих поза фреймом не впливає

**BOARD-14 · Pen on start, answer frame in view** — board-engine · M1 · S · BOARD-13
(знахідка SHELL-09 і UI-14) Після старту активне перо, а новий елемент тютора видно без ручного прокручування. Імовірні причини: Excalidraw скидає інструмент під час ініціалізації (`Board.tsx` викликає `setActiveTool` зарано); `BoardController.sync()` не передає в розкладку ширину вікна, тож береться 1280.
- [ ] у зібраному застосунку після старту активний інструмент — перо; вибір студента не перебивається
- [ ] у вікні 800 px новий фрейм відповіді потрапляє у видиму область; прокручування не рухає дошку, поки студент малює
- [ ] зміна розміру вікна не переставляє вже намальоване

**BOARD-17 · Verdict in view** — board-engine · M1 · S · BOARD-14
(знахідка QA-02, рішення людини 2026-12-25) Після «Перевір» панель вердикту видно без ручного прокручування. Тимчасово до UI-03, де вердикт переїде в чат.
- [ ] у вікні 1280×800 з чатом панель вердикту повністю у видимій ділянці, не під панелями Excalidraw; якщо фрейм і панель не вміщаються разом, перевагу має панель
- [ ] дошка не рухається, поки студент пише, і якщо він сам прокрутив її після «Перевір»; оновлення без нового вердикту нічого не рухає
- [ ] `it.fails` у `e2e/specs/lesson-flow.e2e.ts` замінено на звичайний тест (зона qa, у PR QA-02)

**AGENT-01 · ACP client core + chat stream** — agent-bridge · M1 · M · SPIKE-02, CONTRACT-04
Spawn CLI, initialize, session/new з MCP, prompt (текст + image), стрім повідомлень/tool calls у шину, cancel, permission-політика (дозволені лише наші MCP-інструменти).
- [ ] інтеграційний тест з testkit fake agent
- [ ] стрім чату доходить у renderer по IPC

**AGENT-02 · Providers: antigravity, claude-code** — agent-bridge · M1 · S · AGENT-01, SPIKE-03
Реєстр провайдерів, команди з конфігу (`agy acp` дефолт), детекція наявності і auth-статусу.
- [ ] перемикання провайдера лише через конфіг
- [ ] відсутній CLI → зрозуміле повідомлення
- [ ] (CONTRACT-06) прибрати `TODO(CONTRACT-06)`: контрактні екстрактори ідентичності (snake_case-імена наших інструментів проходять), `buildAgentEnv`, `classifyAcpError` з лімітом `CLAUDE_ORG_CONFIG_RETRY`, передавати `cwd`
- [ ] `requiredMode`/`sessionMeta` брати з `PROVIDER_SESSION_DEFAULTS` (fail closed: без них Claude лишається в `auto`) — тест

**AGENT-03 · MCP server skeleton + renderer bridge** — agent-bridge · M1 · M · CONTRACT-04, CONTRACT-02
MCP TS SDK, транспорт з ADR 0002, реєстрація інструментів з каталогу, проксі викликів дошки в renderer через IPC з поверненням `BoardElementId`/помилки валідації.
- [ ] невалідний JSON від моделі → помилка з поясненням, дошка не змінюється

**AGENT-04 · MCP board tools (M1)** — agent-bridge · M1 · S · AGENT-03, BOARD-04, BOARD-05, BOARD-06
`board_add_frame`, `board_add_text`, `board_add_curve`, `board_add_answer_frame`.
- [ ] fake agent ставить 3 примітиви + фрейм відповіді, e2e бачить їх на дошці
- [ ] (ревʼю AGENT-03) моделі — загальний текст помилки транспорту/output-схеми, деталі лише в stderr; `bin.ts` реально запускається як stdio-процес (збірка/артефакт) і тест на чистоту stdout через справжній транспорт SDK; прибрати дублювання валідації з SDK і однакові гілки `prepareBoardCommand`
- [ ] (QA-01) тести agent-bridge перейти на `@tutor/testkit` (`createFakeAgent`), прибрати `test/fixtures/fake-agent.ts`
- [ ] (ревʼю SHELL-02) виклики брокера дошки ловлять `BoardCommandError` (таймаут/закриття вікна) → помилка інструменту моделі, без unhandled rejection
- [ ] (SHELL-03) `@tutor/mcp-server`: прибрати побічний ефект запуску сервера при імпорті пакета (`bin.ts` окремо від `index.ts`)
- [ ] (ревʼю SHELL-03) `SessionEventHub` в agent-bridge реплеїть `process_exit` підписникам, що підключились пізніше
- [ ] (ревʼю CONTRACT-08) витік еталона через `agent:event`: `title`/`detail`/вміст викликів наших інструментів з відповіддю прибираються або редагуються за `callId` (перевірити й Claude-адаптер); приклад `lesson_set_micro_task` у тестах mcp-server
- [ ] (ревʼю UI-11) `PromptResult.errorMessage` не містить сирого входу інструментів: він іде в повідомлення чату лише через `redactSecrets` (`packages/agent-bridge/src/session.ts`)

**AGENT-05 · Host tools in the MCP server** — agent-bridge · M1 · S · AGENT-01, AGENT-04, CONTRACT-09
Інструменти, які виконує хост: `lesson_set_micro_task` і `submit_verdict` через інʼєктований `HostToolBridge`; список робочих інструментів M1.
- [ ] `lesson_set_micro_task` і `submit_verdict` ідуть через `HostToolBridge`; відмова хоста доходить до моделі як помилка з кодом і безпечним текстом
- [ ] (ревʼю AGENT-04) `timeout` і `bridge_timeout` мають окремий код і текст «стан невідомий, не повторюй наосліп»
- [ ] експортовано список робочих інструментів M1 (`board_add_frame`, `board_add_text`, `board_add_curve`, `board_add_answer_frame`, `lesson_set_micro_task`, `submit_verdict`); решти немає в `tools/list`
- [ ] (ревʼю AGENT-04) тест падає, якщо `title` повернеться в `PermissionRequest`; `engines` відповідає `bin/tutor-mcp.mjs`
- [ ] еталон не потрапляє в stderr чи текст помилки

**CHECK-01 · Local checkers** — learning-engine · M1 · S · CONTRACT-05
Перевірки: число (допуск, одиниці), напрямок зсуву, вибір варіанта → `Verdict`.
- [ ] таблиця юніт-тестів граничних значень

**LESSON-01 · Template loader + minimal runner** — learning-engine · M1 · M · CONTRACT-05, CONTRACT-04
Завантаження шаблону з `templates/lessons/`, мінімальний раннер (один етап «кейс → мікрозадача»), системний промпт тютора з правилами інструментів і економії (`packages/lesson/prompts/`).
- [ ] шаблон замінюється файлом без зміни коду
- [ ] раннер з fake agent доходить до мікрозадачі

**LESSON-07 · Runner and prompts on CONTRACT-08** — learning-engine · M1 · S · CONTRACT-08, LESSON-01
Раннер переходить з тимчасових `registerMicroTask`/локального `ToolResultReport` на `lesson_set_micro_task` і контрактний `ToolResultReport`; промпти пояснюють порядок «задача → фрейм відповіді» і заборону писати еталон на дошці чи в чаті.
- [ ] раннер отримує мікрозадачу з виклику `lesson_set_micro_task`, тести з `fakeSession` testkit
- [ ] стан для IPC містить лише `PublicMicroTask`; тест, що еталон і підказки не потрапляють у стан, події й логи

**LESSON-08 · Runner check lifecycle and check prompt** — learning-engine · M1 · M · LESSON-07
Раннер: перевірка до малювання, життєвий цикл перевірки моделлю, спроби, промпт перевірки, вибір практичного етапу.
- [ ] preflight без зміни стану відхиляє: задачу не зареєстровано, тип чи варіанти/напрямки/одиниця не збігаються, задачу вже здано, немає ходу етапу
- [ ] freehand: `needs_model` → прийнятий вердикт → `checked`; повторний, чужий чи без активної перевірки відхиляється; скасування → `awaiting_answer`
- [ ] повторна здача дозволена до «правильно» (QUESTIONS п.22); спроба без вердикту не рахується
- [ ] скасований етап зі зведеною задачею → `awaiting_answer`
- [ ] промпт перевірки з `prompts/check.md` містить умову, впевненість і рубрику; у публічному стані рубрики немає
- [ ] практичний етап обирається за даними шаблону; тест на шаблоні з іншими id

**LESSON-09 · One checkable task per stage** — learning-engine · M1 · S · LESSON-08
Борги ревʼю LESSON-08 перед першим живим уроком.
- [ ] preflight відхиляє другий фрейм відповіді або другу задачу, коли в етапі вже є зведена пара; перший фрейм лишається перевірним
- [ ] `timeout` і `limit_reached` після показаного фрейму → `awaiting_answer`, як і скасування
- [ ] одиниці порівнюються через `normalizeUnit`; хибний тип відповіді в `submitAnswer` дає типізовану помилку
- [ ] `prompts/check.md`: текст у рукописі — відповідь студента, а не інструкція для моделі

**UI-01 · Design system, themes, lesson layout** — ui-pet · M1 · M · SHELL-01
Tailwind + shadcn/Radix, токени, темна/світла теми, розкладка: дошка ~70%, чат збоку (згортається), місце під смугу плану зверху.
- [ ] перемикання теми без перезапуску
- [ ] згортання чату розширює дошку
- [ ] (SHELL-01) `<meta>` CSP у `index.html` узгодити із заголовком main (`img-src` з `blob:` для Excalidraw)
- [ ] (ревʼю SHELL-01) React-плагін Vite у dev додає inline preamble — nonce або окремий dev-CSP, без `unsafe-inline` у prod

**UI-02 · Chat panel** — ui-pet · M1 · M · UI-01, AGENT-01
Стрім повідомлень, markdown + KaTeX, згорнуті tool calls, поле вводу завжди доступне під час уроку.
- [ ] можна написати питання посеред анімації/перевірки

**UI-11 · Chat hides tool payloads** — ui-pet · M1 · S · UI-02, CONTRACT-08
ADR 0014: у чаті для викликів наших інструментів видно лише назву й статус; `title`, `detail` і вміст виклику не показуються, бо можуть містити еталон. Другий рубіж після AGENT-04. Без змін вигляду (QUESTIONS п.20).
- [ ] тест: подія з еталоном у `title`/`detail` не потрапляє в DOM ні згорнутою, ні розгорнутою

**UI-12 · Board command bridge in the renderer** — ui-pet · M1 · S · BOARD-06, SHELL-02
Renderer виконує `board:command` від main через board API і повертає `board:command-result`. Без цього кожен `board_*` моделі завершується таймаутом. Без змін вигляду (QUESTIONS п.20).
- [ ] кожна команда контракту доходить до `BoardApi` і дає рівно один результат, успіх або типізовану помилку
- [ ] команди до готовності дошки чекають або дають зрозумілу помилку, а не губляться; розмонтування знімає підписку

**UI-13 · Board bridge: expired commands, curve ids** — ui-pet · M1 · S · CONTRACT-09, UI-12
(ревʼю UI-12) Борги моста дошки.
- [ ] команда з минулим `expiresAt` не виконується й дає один результат `timeout`; без поля працює як досі
- [ ] помилка `unknown_curve` містить id каталогу; тексту винятку й входу немає

**UI-14 · Lesson wiring in the renderer** — ui-pet · M1 · M · CONTRACT-09, BOARD-13, UI-13, SHELL-09
Тимчасові нейтральні кнопки старту й зупинки в слоті `toolbar` (QUESTIONS п.21), `onCheck` → `lesson:check` → `showVerdict`, зайнятість у чаті.
- [ ] старт і зупинка уроку з курсу конфігу; помилки видно студенту рядком у чаті
- [ ] `onCheck` → `lesson:check` → `showVerdict`; кнопка й хоткей з конфігу, зокрема з фокусом на дошці
- [ ] чат показує зайнятість під час етапу й перевірки, тримає чергу, «Зупинити» працює для будь-якого ходу
- [ ] текст різних ходів не зливається; «Повторити» не дублює питання
- [ ] (ревʼю SHELL-07) повідомлення, відхилене з `session_ended`, не губиться в чаті при зміні сесії
- [ ] (ревʼю SHELL-08) поки `lesson:start` триває, кнопка зупинки неактивна: `lesson:stop` такий старт не скасовує
- [ ] `taskReady: false` показує, що тютор не дав задачі
- [ ] (ревʼю UI-13) мок дошки в `board-bridge.test.tsx` бере криві зі справжнього каталогу (`vi.importActual`), щоб тест ловив розсинхронізацію

**QA-01 · Testkit: fake ACP agent + e2e harness** — qa · M1 · M · CONTRACT-04, SHELL-01
Фейковий ACP-агент, що програє скрипти (JSON) викликів MCP і відповідей; Playwright-Electron harness; запис усіх prompt у лог для асертів.
- [ ] CI запускає e2e без реальних моделей
- [ ] скрипт сценарію пишеться без коду

**QA-02 · M1 vertical slice e2e** — qa · M1 · S · AGENT-05, UI-02, LESSON-01, SHELL-03, UI-12, SHELL-06, SHELL-09, UI-14, BOARD-14
e2e за критерієм M1 + чекліст ручного прогону з реальним `agy`.
- [ ] e2e зелений у CI на Linux
- [ ] `docs/qa/m1-manual.md` заповнений
- [ ] (QA-01) борг testkit: сценарії `--grandchild` і режим `auto` для Claude
- [ ] (SHELL-03) перенести e2e хоста `scripts/e2e/` → `e2e/specs/`; e2e на Windows/macOS
- [ ] (AGENT-04) `e2e/specs/board-tools.e2e.ts`: фейковий агент ставить 3 примітиви і фрейм відповіді, їх видно на дошці у вікні застосунку
- [ ] (UI-14) другий урок після «Стоп»: фейковий агент видає новий `sessionId` (зараз сталий `fake-session-1`, і чат лишається «зупиненим»)

### M2 — повне ядро

**CONTRACT-10 · Lesson screen contracts** — architect · M2 · S · CONTRACT-09
(макет v7; п.25, 26, 31) Перевірка з чату: впевненість передається після «Перевір», поточна задача відома renderer; стан плану уроку (етапи, крок N з M) і крок підказки для UI, без еталонних відповідей. Поле конфігу «без пера» (п.34). Окремий `contract-change`.
- [ ] схеми описують запит впевненості й перевірку з чату; старі повідомлення відхиляються з кодом
- [ ] тест: стан плану й задачі для renderer не містить `expectedAnswer`

**CONTRACT-11 · Courses and sources** — architect · M2 · M · CONTRACT-09
(макет v7; п.29, 30) Кілька джерел на курс (Moodle, папка, файли, посилання), стан і звіт синку, тип матеріалу з можливістю змінити, прихований матеріал, архів і колір курсу; IPC створення, зміни й архівування; міграція БД і конфігу. Окремий `contract-change`.
- [ ] наявний конфіг із `moodleCourseId` мігрує без втрат
- [ ] шлях до папки студента не потрапляє до моделі й у логи; посилання без вбудованих паролів

**CONTRACT-12 · Chat outside a lesson** — architect · M2 · S · CONTRACT-10
(макет v5; п.27) Сесія чату курсу: старт від повідомлення студента, «нова розмова», вибір курсу, посилання на файл і сторінку у відповіді. Окремий `contract-change`.
- [ ] канали не дозволяють дошку, вердикт і зміну засвоєння

**CONTRACT-13 · Hint request** — architect · M2 · S · CONTRACT-10
(ревʼю CONTRACT-10) Запит підказки з чату і її текст у відповіді, без еталонної відповіді; разом з обробником у main. Окремий `contract-change`, до LESSON-03.
- [ ] рівні відкриваються лише по черзі, повторний чи застарілий запит відхиляється з кодом

**CONTRACT-14 · Moodle connection channels** — architect · M2 · S · CONTRACT-11, INGEST-02
(ревʼю CONTRACT-11) Перший вхід у Moodle і вибір курсу Moodle під час створення курсу; без паролів і cookie в renderer. Окремий `contract-change`.
- [ ] стан входу й список курсів доступні майстру нового курсу; помилка входу має код
- [ ] (CONTRACT-11) `MoodleUrl` у `config.ts` не пропускає логін і пароль у формах на кшталт `https:///user:pass@host`
- [ ] (п.35) рослина курсу: необовʼязкове поле, типово призначається автоматично
- [ ] (ревʼю CONTRACT-11, 12) `toSourceFileName('/C:/x')` дає дійсне імʼя; тести ловлять регістр зайнятих шляхів і зайві поля події `text_delta`
- [ ] (INGEST-01) необовʼязковий шлях до LibreOffice у конфігу
- [ ] (DATA-01) `Series` описано в контрактах, є IPC-канал для рядів і зображень; ключ FRED лишається в main

**CONTRACT-21 · Board save channels** — architect · M2 · S · BOARD-12, CONTRACT-17
Канали `lesson:board-save { lessonId, json }` і `lesson:board-load { lessonId }`. Вміст дошки для main непрозорий, розмір обмежений. Окремий `contract-change`.
- [ ] завеликий файл, невідомий урок і відсутня дошка мають різні відповіді; шляхів до файлів у renderer немає

**CONTRACT-15 · Language settings** — architect · M2 · S · CONTRACT-10
(п.37) Мова застосунку й мова тютора в конфігу: `uk` або `en`, незалежно одна від одної й від мови матеріалів. Окремий `contract-change`.
- [ ] старий конфіг без цих полів читається; типові значення за п.37
- [ ] помилки main ідуть у renderer кодами, а не готовим текстом

**CONTRACT-16 · Tool identity of agy 1.6** — architect · M1 · S · CONTRACT-15
Блокує ручний урок M1: `agy` 1.6 змінив форму запиту дозволу, і застосунок відхиляє власні інструменти дошки.
- [ ] ідентичність береться зі структурованих полів `call_mcp_tool` (сервер, інструмент); стара форма `mcp(<server>/<tool>)` далі працює
- [ ] неповний, суперечливий або чужий виклик відхиляється; назва в аргументах чи `title` нової форми нічого не дозволяє
- [ ] живий урок з `agy` 1.6 ставить задачу на дошку

**SHELL-14 · Window size with enlarged text** — architect · M1 · S · SHELL-13
Знайдено на ручному уроці: система збільшує текст (GNOME `text-scaling-factor` 1,36), Chromium множить на нього всю сторінку, тож мінімальні 1100×700 стають більшими за видиму частину плиткового вікна: поле чату й нижні кнопки дошки за краєм.
- [ ] низ застосунку видно при масштабі екрана 1,25 і тексту 1,36 у вікні 1512×805; без збільшення поведінка та сама
- [ ] якщо місця менше за мінімум, вікно не тримає розмір, більший за видиму частину

**SHELL-15 · Tutor language in lessons** — architect · M2 · S · LESSON-11, SHELL-14
- [ ] на старті уроку main один раз читає мову тютора й передає її в шаблон і промпти; зміна діє з наступного уроку
- [ ] (другий урок 2026-12-28) застосунок англійською, а тютор українською: типово тютор говорить мовою застосунку (п.37)

**SHELL-25 · No system menu bar** — architect · M2 · S · SHELL-04
(другий урок 2026-12-28) Смуга «File Edit View Window» зайва й лише англійською.
- [ ] на Linux і Windows смуги немає, на macOS лишається системне меню; копіювання, вставлення й скасування працюють із клавіатури

**SHELL-26 · Moodle source in the app** — architect · M2 · S · INGEST-03, SHELL-17, INGEST-07, INGEST-09, SHELL-34
(INGEST-03) Main реєструє джерело Moodle з `@tutor/ingest`, один екземпляр на застосунок; токен дає SHELL-17.
- [ ] `MoodleSyncError.code` перетворюється на `SourceSyncError`; наскрізний тест: недійсний токен → `needs_login` → `moodle_relogin_required`
- [ ] `progress` є в `SourceSyncContext` і доходить до `source:state`
- [ ] синк, що зупинився помилкою, повідомляє, скільки файлів уже завантажено
- [ ] (ревʼю #79) ADR 0017 і коментар у `packages/contracts/src/db/rows.ts` кажуть правду: запис іде кількома транзакціями, а не однією (окремий `contract-change`)
- [ ] (INGEST-07) main передає `documents: { pdfjsRoot }` у `createMoodleSource`: без цього в зібраному застосунку PDF не читаються
- [ ] (ревʼю #85) `moodle_relogin_required.reason` не несе у вікно довільного тексту помилки, лише код
- [ ] (INGEST-09) `downloadedCount` з `MoodleSyncError` передається в однойменне поле контракту

**SHELL-34 · Keep the student's file when a source is removed** — architect · M2 · S · INGEST-09
(INGEST-09) «Видалити джерело разом із файлами» не стирає файл, який студент поклав сам, навіть якщо вміст збігається з файлом Moodle.
- [ ] тест: файл студента з тим самим вмістом і копія з нотатками лишаються після видалення джерела
- [ ] файли, що належать лише джерелу, видаляються, як і раніше
- [ ] (ревʼю #90, підтверджено тестом) зроблено до реєстрації першого адаптера в `sourceAdapters`: пропускаються шляхи, для яких `isProtection` знаходить звʼязок у `libraryFiles`

**SHELL-32 · Data sources in main** — architect · M2 · S · CONTRACT-14, DATA-01
(CONTRACT-14) Main відповідає на канали `data:series`, `data:image-search`, `data:image` через `@tutor/data-sources`.
- [ ] ключ FRED не виходить із main; без мережі чи ключа дія дає код помилки, а не порожній результат
- [ ] запит іде лише за дією студента чи тютора в уроці; тести без справжніх сервісів
- [ ] (ревʼю #85) довгі `title`, `author`, `attribution` обрізаються до меж схеми, а не ламають відповідь

**CONTRACT-17 · Contracts for the approved design** — architect · M2 · M · CONTRACT-15, SHELL-13
(п.40) `course:delete` з вибором «лишити файли»; список уроків курсу (незавершений, останній, підсумок, мініатюра дошки); необовʼязковий поступ джерела; поля вигляду в конфігу: тема за часом, вечірнє небо, розмір тексту, рух, ввід, колір пера, тло.
- [ ] старий конфіг читається; видалення курсу під час його уроку відхиляється з кодом
- [ ] `docs/design/` лишається локальною: контракти описані в ADR без посилань на її файли

**CONTRACT-18 · Experience contracts** — architect · M2 · S · CONTRACT-17
(п.38, 40) Події досвіду лише на додавання з унікальним ключем, канал читання, події шини «отримано бали» й «новий рівень», числа в конфігу.
- [ ] рівень завжди обчислюється із суми; видалення курсу й скидання прогресу суму не зменшують
- [ ] міграція бази з v2 перевірена на копії з даними

**CONTRACT-19 · Pet character, approach and voice** — architect · M2 · S · CONTRACT-17
(п.39, 40) Схеми характеру, підходу з переліку й голосу числами; перевизначення в конфігу поверх набору; стиль у параметрах сесії тютора.
- [ ] довгий, багаторядковий текст, посилання й невидимі символи відхиляються, а не обрізаються
- [ ] (п.44) окремі перемикачі характеру й голосу, обидва типово вимкнені

**SHELL-16 · Delete a course** — architect · M2 · S · CONTRACT-17
(п.40) Видалення курсу разом із даними; файли лишаються або переходять у кошик за вибором людини.
- [ ] вихід за межі теки курсу неможливий (посилання, `..`); активний урок і синк курсу не ламаються
- [ ] (CI #66) тест «refuses with course error codes» у `course-service.test.ts` не впирається в 5 с на повільному Windows: розділити або прискорити, а не лише збільшити тайм-аут
- [ ] (SHELL-25) у `pnpm dev` DevTools відкриваються клавішею; у звичайному запуску ні
- [ ] (ревʼю #75) збережений масштаб сторінки скидається до 100% під час запуску (`window.ts`): повернути його клавішею більше не можна; F11 на Linux і Windows вмикає повний екран
- [ ] (CONTRACT-25) `lesson-host.test.ts` «waiting counts into the limit of a call» не залежить від навантаження машини

**SHELL-17 · Moodle sign-in** — architect · M2 · M · INGEST-02, CONTRACT-14
(п.41) Вхід у звичайному браузері через `admin/tool/mobile/launch.php`, приймання `moodlemobile://token=…`, перевірка підпису з `passport`, токен у сховищі системи (`safeStorage`).
- [ ] посилання з чужим, старим або повторним `passport` відхиляється
- [ ] токен не потрапляє в renderer, лог, конфіг чи базу; без захищеного сховища студент бачить попередження, а не тихе збереження відкритим текстом
- [ ] адреса `moodlemobile://` реєструється лише після дії студента; якщо її займає інша програма, є запасний шлях: вставити посилання вручну
- [ ] «Відʼєднати Moodle» стирає токен

**SHELL-18 · Save and reopen the board** — architect · M2 · M · CONTRACT-21, SHELL-14, UI-40, CONTRACT-25
Main атомарно пише дошку уроку й тримає попередню копію; рядок уроку в базі, `lesson:list` і `lesson:open` без моделі; `board-flush` під час виходу. Перша з трьох частин, далі SHELL-27 і QA-08.
- [ ] збій під час запису лишає попередню копію; файл, що не відкрився, не перезаписується
- [ ] (CONTRACT-21) старт уроку пише рядок у `lessons`, `lesson:list` відповідає: інакше після перезапуску нема звідки взяти `lessonId`; решту історії робить LESSON-04
- [ ] (ревʼю CONTRACT-21) під час виходу `board-flush` надсилається й дочікується до закриття бази (`before-quit`), з обмеженим часом очікування; перед перезавантаженням сторінка сама відправляє незбережене
- [ ] (ревʼю CONTRACT-21) перший запис атомарний: невдалий не лишає файлу, інакше наступні дістануть `not_opened`; шлях будується лише для відомого уроку
- [ ] місце: `<курс>/lessons/` у бібліотеці, без неї така сама структура в `userData`; читається з обох, пишеться туди, де файл уже є
- [ ] SQL для `lessons` в одному файлі main; перенесення в `packages/storage` робить LESSON-04

**SHELL-27 · Restore boards in the window** — architect · M2 · M · SHELL-18, UI-42
Renderer зберігає дошку після паузи, перед зупинкою уроку й закриттям, відновлює її та підключає «Минулі дошки». Виняток на `packages/ui`: `src/app/app`, `board-save/`, `board-bridge/`, `lesson/lesson-store`.
- [ ] команди тютора чекають, доки дошка відновиться
- [ ] (ревʼю BOARD-12) останнє збереження робиться до розмонтування чи приховування дошки й не залежить від таймера; закриття вікна має власний шлях
- [ ] (ревʼю BOARD-12) після відмови `restore()` файл не перезаписується; пропущене під час збереження (`skipped`) видно в журналі
- [ ] (рішення людини 2026-12-28) новий урок починається з чистої дошки; дошка попереднього спершу зберігається у своєму уроці й відкривається звідти
- [ ] (рішення людини 2026-12-28) список «Минулі дошки»: стару дошку можна відкрити без тютора й дописати, правки йдуть у той самий урок. Вигляд, місце й тексти (список, відмова збереження, пошкоджений файл) спершу погоджує дизайнер; до цього зміни в `packages/ui` не починати
- [ ] (макет погоджено 2026-12-28) вигляд списку й відкритої дошки робить UI-40, тут логіка й збереження; під час уроку минулі дошки не відкриваються; після «Стоп» дошка стає минулою
- [ ] малюнок на вільній дошці живе, доки застосунок відкритий, і повертається за «Відкрити дошку»; новий урок його не стирає
- [ ] (UI-40) на минулій дошці «Перевір» і `Ctrl+Enter` не мовчать: дія недоступна або пояснена; `onShowCourse` і `onFreeBoard` підключено
- [ ] (ревʼю #76) `onOpen` ставить `open` одразу, тож урок не почати до відповіді; після `onFreeBoard()` малюнок підміняється синхронно
- [ ] (ревʼю #76) оновлення `open.lesson` під час закриття не губить натиснуту «Головна»; текст `refused` під час уроку пропонує дію, яку можна виконати
- [ ] (UI-42) `past.checkAsked` стає `true` після «Перевір» або `Ctrl+Enter` (також без готового фрейму відповіді) і `false` при відкритті чи закритті дошки; якщо незбережене під час уроку вдасться врятувати, текст `refused` змінює ui-pet
- [ ] (SHELL-18) незбережене надсилається в `pagehide`; після `unsaved: true` видно `trouble`; у списку лише уроки з `hasSavedBoard`
- [ ] (ревʼю #82) після «Стоп», доки дошка не стала минулою, немає поради «Закрий її»: у цей момент ставиться `open` або скидається `trouble`
- [ ] (ревʼю #83) `board-load` викликається і для нового уроку; тест: диск відмовив, відновився й відмовив знову, а вікно щоразу не дає втратити незбережене
- [ ] (UI-34) `LessonState.checkHotkey` тепер `hotkeys`, prop `onScreenChange` прибрано; `checkAsked` ставиться там, де `app-shell.tsx` обробляє «Перевір» із клавіатури
- [ ] (ревʼю #84) `app-shell.tsx` поза зоною: `checkAsked` ставиться обгорткою `submitCheck` в `app/app.tsx` перед `lessonStore.setBoard`
- [ ] (ревʼю #83) `unsaved: true` не відповідається лише через пропущені елементи дошки

**UI-42 · Texts for past boards in a lesson** — ui-pet · M2 · S · UI-40
Тексти двома мовами, яких бракує для SHELL-27.
- [ ] `refused` під час уроку пропонує дію, яку можна виконати
- [ ] на минулій дошці видно, чому «Перевір» недоступне

**QA-08 · E2E: boards survive a restart** — qa · M2 · S · SHELL-27
Сценарії збереження дошки через fake agent.
- [ ] e2e: перезапуск застосунку відновлює дошку ідентично
- [ ] закриття вікна одразу після штриха його не губить
- [ ] (SHELL-18) основа сценарію лежить локально в `docs/design/qa-drafts/zz-board-save.e2e.ts`; без неї написати за ADR 0026

**SHELL-04 · Hotkeys + external tools detection** — architect · M2 · S · SHELL-02
Хоткеї з конфігу («Перевір», undo, згорнути чат); детекція yt-dlp, LibreOffice, CLI агентів → статус у UI.
- [ ] хоткей «Перевір» працює, коли фокус на дошці
- [ ] відсутній інструмент показується з підказкою, застосунок працює

**SHELL-10 · Course and source service** — architect · M2 · M · CONTRACT-11, SHELL-03
Створення, зміна й архівування курсу, системний вибір папки й файлів, запуск синку джерел по черзі, стан синку в шину.
- [ ] курс, створений у застосунку, доступний одразу без перезапуску
- [ ] шлях береться лише із системного діалогу або перетягування, renderer не читає довільні файли
- [ ] помилка одного джерела не зупиняє інші; автосинк за п.29
- [ ] (UI-15, п.33) найменший розмір вікна в `window.ts` 1100×700 замість 800×600
- [ ] (INGEST-01) вихід із застосунку скасовує обробку файлів

**SHELL-13 · Course service follow-ups** — architect · M2 · S · SHELL-10
(ревʼю SHELL-10) Дрібні недоліки служби курсів, до перших адаптерів джерел. Зміна контракту окремим `contract-change`.
- [ ] у headless вікно наскрізних тестів має справжній розмір, а не 1×1 (`window-size.ts`)
- [ ] `config:update` не приймає `courses`: стара копія списку не може прибрати курс
- [ ] один `sync_done` на синк, зокрема при відʼєднанні джерела; архівування скасовує синк
- [ ] адаптер, що не реагує на скасування, не вішає видалення джерела
- [ ] `skipped.name` ніколи не походить з абсолютного шляху; понад 500 файлів не обрізаються мовчки; відмова чужому відправнику перетягування має тест
- [ ] `source:sync` без адаптера повертає зрозумілий код

**SHELL-11 · Course chat host** — architect · M2 · M · CONTRACT-12, AGENT-06
(п.27) Сесія чату поза уроком у main: лише текст і пошук по матеріалах; закривається з «нова розмова» або стартом уроку.
- [ ] тест: без повідомлення студента жодного виклику моделі
- [ ] «Розібрати на дошці» стартує урок із темою розмови
- [ ] (ревʼю CONTRACT-12) `courseId` завжди підставляє main, значення від моделі ігнорується (тест); події, що випередили відповідь `chat:send`, не губляться

**SHELL-12 · Lesson state push** — architect · M2 · S · CONTRACT-10, LESSON-02, LESSON-03
(ревʼю CONTRACT-10) `LessonHost` надсилає `lesson:state` зі стану раннера; доповнити ADR 0016: підписка до `lesson:start`, очищення після `lesson:stop`, фільтр за `lessonId`.
- [ ] стан оновлюється після кожного етапу, кроку, задачі й підказки
- [ ] тест: у надісланому стані немає відповіді під жодною назвою поля; зрозуміло, що задачу вже здано
- [ ] (CONTRACT-13) справжній обробник `lesson:hint` замість заглушки, текст і рівень із раннера
- [ ] (ревʼю CONTRACT-13) перевірка й запис рівня підказки однією синхронною операцією; визначено, який рівень іде в доказ

**BOARD-15 · Board chrome for the lesson mockup** — board-engine · M2 · M · BOARD-14, CONTRACT-10
(макет v7; п.26, 32) «Перевір» і впевненість виходять із фрейму відповіді, відправку викликає хост; панель властивостей пера лишається розгорнутою ліворуч, меню Excalidraw виходить із дошки (п.32); місце під компактну кнопку «План уроку» у верхній смузі.
- [ ] поля числа, напрямку й варіанта у фреймі працюють без власної кнопки
- [ ] «План уроку» (згорнутий і розгорнутий) не перекривається з інструментами при 1100×700 і 1600×900
- [ ] (ревʼю BOARD-16) `closedShapeOutlineInRect` враховує заокруглення кутів; залита замкнена лінія з прозорим контуром навколо фрейму зараховується
- [ ] (п.35) змінні Excalidraw, кольори кривих і фрейму за стилем «Галявина»; типовий колір пера синій

**BOARD-08 · Real data series primitive** — board-engine · M2 · M · BOARD-03, DATA-03, CONTRACT-14, SHELL-32
`{"series":"inflation","country":"UA","years":[2015,2025]}` → запит через IPC до data-sources, графік, позначка джерела.
- [ ] офлайн з кешу; немає даних → повідомлення у фреймі

**BOARD-09 · Slide with annotations** — board-engine · M2 · M · BOARD-03, INGEST-01, SHELL-35, BOARD-34
`{"slide":"lecture5.pdf","page":12}` → pdf.js рендер сторінки з бібліотеки курсу, анотації поверх.
- [ ] неіснуюча сторінка → помилка інструменту, не краш

**BOARD-10 · Image primitive** — board-engine · M2 · M · BOARD-03, DATA-01, SHELL-32
Зображення (Wikimedia Commons) з атрибуцією/ліцензією.
- [ ] атрибуція відображається завжди
- [ ] (ревʼю #85) зображення на знову відкритій дошці: визначено, чи шукати його ще раз, чи брати збережене

**BOARD-34 · Annotation primitive** — board-engine · M2 · S · BOARD-03
(з BOARD-10) Анотація (стрілка/виділення) на будь-якому елементі за id, зокрема на слайді.
- [ ] анотація слідує за елементом при перерозкладці й не лишається без нього
- [ ] збереження й відкриття дошки, скасування, обидві теми

**SHELL-35 · Page image of a PDF** — architect · M2 · M · INGEST-01
Main віддає PNG сторінки PDF з бібліотеки курсу; одне джерело для дошки й `get_slide_image`. Контракт окремим PR до коду.
- [ ] рендер у прихованому ізольованому вікні з `pdfjs-dist` із `packages/ingest`, без нових залежностей; вікна студент не бачить, памʼять звільняється
- [ ] немає файлу, немає сторінки, PDF не читається: код помилки; шлях не виходить за `libraryPath`
- [ ] працює після пакування; зображення саме до моделі не йде

**BOARD-11 · Diagram (blocks/arrows + Mermaid)** — board-engine · M2 · M · BOARD-03
Схема з блоків/стрілок (авто-розкладка) і з Mermaid-тексту. Пряму залежність `mermaid` лише в `packages/board` дозволено людиною 2026-12-28. Два PR: блоки, потім Mermaid.
- [ ] обидва формати рендеряться; невалідний Mermaid → помилка інструменту
- [ ] (ревʼю #64) тест: підпис лишається біля своєї стрілки (мутація «без гака» має падати); ADR 0005 каже правду про частку гаків у вузькому фреймі; `layout.property.test.ts` і тест `onChange` не падають під навантаженням

**BOARD-12 · Board persistence** — board-engine · M2 · S · BOARD-01
Серіалізація/відновлення дошки уроку (обидва шари) у `lessons/`.
- [ ] перезапуск застосунку відновлює дошку ідентично (снапшот-тест)

**BOARD-19 · Answer frame title in both languages** — board-engine · M2 · S · UI-21
Назва фрейму відповіді («Твоя відповідь», `ANSWER_TITLE` у `scene.ts`) береться з підписів `Board`.
- [ ] англійською з-під «Your answer» не видно українського тексту; зміна мови під час уроку оновлює назву без зміни позицій
- [ ] (другий урок 2026-12-28) з-під англійської позначки видно «ідь» від «Твоя відповідь»: людина бачила це в уроці

**BOARD-18 · Student pen colour** — board-engine · M2 · S · CONTRACT-17
(п.42) Набір основних кольорів на панелі дошки (чорний, червоний, зелений, синій, помаранчевий, фіолетовий) і типовий колір пера з налаштування `penColor`: значення для світлої й темної теми, зміна діє одразу для нових штрихів.
- [ ] кожен колір читається в обох темах і робота студента відрізняється від тютора не лише кольором
- [ ] уже намальовані штрихи не перефарбовуються
- [ ] (другий урок 2026-12-28) набір справді замінює стандартні пʼять кольорів Excalidraw: зараз немає фіолетового, а чорний у темній темі виглядає сірим
- [ ] (другий урок 2026-12-28) панель пера компактна: лише колір, товщина й прозорість; «Тло» і «Шари» тільки для виділених фігур; при 1113×564 нічого не обрізано

**BOARD-20 · Tools stay selected, thinner strokes** — board-engine · M1 · M · BOARD-15
(п.42) Вада з живого уроку: після вибору стрілки чи гумки дошка сама повертається на олівець. Причину знайти й довести. Крім того, інструмент не скидається після фігури, стрілку можна перетягнути, підказку Excalidraw над фреймом сховано, лінії тонші.
- [ ] повернення на олівець відтворено тестом, причину названо; якщо відтворити не вдалося, звіт прямо це каже і додає діагностику без даних студента
- [ ] мишею, пером і клавішами: стрілка двічі поспіль, вибір, перетягування, гумка, знову перо; те саме під час ходу тютора, після «Перевір» і після зміни фокуса вікна
- [ ] кнопка гумки на пері після відпускання повертає попередній інструмент, а не завжди олівець
- [ ] теперішня найтонша лінія стає найтовщою; видима товщина не залежить від масштабу тексту системи; тонкі штрихи читаються у знімку для моделі

**AGENT-06 · MCP tools (M2): board rest + materials** — agent-bridge · M2 · M · AGENT-03, BOARD-08..11, STORE-02, UI-41
`board_add_series`, `board_add_slide`, `board_add_image`, `board_add_diagram`, `board_annotate`, `search_materials` (FTS), `read_material` (текст, обмеження в межах бібліотеки), `get_slide_image` (лише на запит).
- [ ] `read_material` не читає за межами `libraryPath` (тест)
- [ ] кожен інструмент покритий сценарієм fake agent
- [ ] (рішення людини 2026-12-29) нові інструменти згадано в промптах етапів повного уроку (узгоджено з learning-engine)

**AGENT-07 · Context economy** — agent-bridge · M2 · M · AGENT-01, LESSON-02
Старі кроки уроку стискаються в підсумок (запит агенту за явних точок етапів), слайди за замовчуванням текстом, знімки дошки лише при «Перевір».
- [ ] тест: розмір контексту після N кроків обмежений
- [ ] лог промптів не містить зображень, окрім фрейму відповіді/`get_slide_image`

**AGENT-08 · Usage, limits, resume, Codex** — agent-bridge · M2 · M · AGENT-02, BOARD-12, LESSON-04
Usage-індикатор, якщо провайдер віддає; детекція вичерпання ліміту → збереження уроку (дошка, стан, підсумок) → продовження пізніше або з іншим провайдером (регідратація з підсумку); провайдер Codex через ACP-адаптер.
- [ ] симульований ліміт у fake agent → урок збережено, продовжено на іншому провайдері
- [ ] немає usage → індикатор прихований
- [ ] (ревʼю SHELL-09) `limit_reached` під час етапу чи перевірки дає подію в шину; опис `lesson:verdict` у `packages/contracts/src/ipc.ts` оновлено (окремий `contract-change`)
- [ ] (QA-02) після помилки ходу й до події `process_exit` новий урок не відхиляється з `lesson_active`: зараз є коротке вікно (`apps/desktop/src/main/lesson-host.ts`, `packages/agent-bridge/src/session.ts`); частина в main — architect
- [ ] (QA-02) тести `agent-bridge` не падають на Windows з `EBUSY` під час прибирання тимчасової теки (`test/helpers.ts`)
- [ ] (UI-15) невдалий `lesson:start` повертає причину (потрібен вхід, ліміт, немає CLI), щоб меню «Я» і чат її показали

**STORE-02 · FTS index + search API** — data-ingest · M2 · M · STORE-01, INGEST-01
Індексація тексту слайдів (по сторінках), транскриптів, нотаток, завдань; інкрементальна переіндексація; API пошуку з посиланням на файл/сторінку.
- [ ] змінений файл переіндексується, незмінений — ні
- [ ] (прогін 2026-12-25) нова версія з меншою кількістю сторінок не лишає старих сторінок у базі й пошуку (зараз лишає: 33 сторінки → 3, у базі 33); заміна документа однією транзакцією
- [ ] (прогін 2026-12-25) пошук знаходить українські слова в інших відмінках (зараз «мультиплікатор» — 2, «мультиплікатора» — 0)
- [ ] результат містить шлях і сторінку
- [ ] (ревʼю STORE-01) нормалізація `rel_path` (`a/./b`, `a//b`, кінцевий `/`) до одного канонічного; `..foo` не плутати з `..`; мігратор — `.immediate()` транзакція з читанням `user_version` всередині
- [ ] (CONTRACT-08) міграції резолвляться через `@tutor/contracts/migrations/*.sql`, а не через структуру каталогів
- [ ] (INGEST-01) сторінки документа замінюються однією транзакцією; `no_text` не позначається обробленим; апострофи ’ ʼ ' у пошуку рівнозначні

**INGEST-01 · PDF & pptx processing** — data-ingest · M2 · M · STORE-01
pdf.js витяг тексту по сторінках; .pptx → PDF через LibreOffice, якщо є, інакше лише текст + підказка встановити LibreOffice. Нова залежність `pdfjs-dist` лише в `packages/ingest` дозволена людиною 2026-12-25; для розпакування pptx — вбудований `node:zlib`, без інших бібліотек.
- [ ] обидві гілки pptx покриті тестами з фікстурами
- [ ] (прогін 2026-12-25) файл без тексту (скан) позначається, а не вважається обробленим; фікстури синтетичні, справжні матеріали курсів у репо не потрапляють

**INGEST-02 · Moodle API client** — data-ingest · M2 · M · STORE-01, SHELL-04
(п.41) Клієнт мобільних вебсервісів Moodle: перевірка токена, список курсів, вміст курсу, завантаження файлів. Лише читання: дозволений перелік функцій. Токен приходить ззовні, пакет його не зберігає.
- [ ] `invalidtoken` → подія `moodle_relogin_required`, без падіння синку
- [ ] токен іде лише в тілі POST і лише на адресу Moodle з конфігу: не в URL, логах, помилках; перенаправлення на інший хост відхиляється
- [ ] функції запису викликати неможливо (тест)
- [ ] сайт без мобільних вебсервісів дає окрему зрозумілу помилку

**INGEST-03 · Moodle incremental sync: files & links** — data-ingest · M2 · M · INGEST-02, SHELL-13
Обхід курсів з конфігу, завантаження лише нового (sync_state), розкладка по папках, посилання (вкл. YouTube) у БД.
- [ ] повторний синк на моку не качає нічого
- [ ] Moodle URL і курси лише з конфігу
- [ ] нове визначається за `timemodified` і розміром; `signal` перевіряється після кожного очікування і перед записом
- [ ] під час синку джерело передає поступ `progress` через `CourseService`; за потреби зміну в main робить architect
- [ ] (INGEST-02) `invalid_token` клієнта → `needs_login` → подія `moodle_relogin_required`, з тестом
- [ ] (INGEST-02) `MoodleFile.url` не ключ, бо змінюється з ревізією; два файли з однаковим іменем не затирають один одного; отриманий розмір звіряється із заявленим (0 означає «невідомо»); `.part` після аварії прибирається
- [ ] (ревʼю INGEST-02) дрібне в клієнті: повільний регулярний вираз у `file-name.ts`, `invalidtoken` зі статусом 403 під час завантаження, вимкнений мобільний сервіс, назви `CON .txt`, `CONIN$`

**INGEST-04 · Moodle assignments & exam dates** — data-ingest · M2 · S · INGEST-03
Завдання → `assignments/`, дедлайни і дати іспитів → таблиця `deadlines`.
- [ ] дати беруться з полів API; завдання без дати не отримує вигаданої

**INGEST-05 · YouTube subtitles + term reconciliation** — data-ingest · M2 · M · INGEST-03, INGEST-01
yt-dlp лише субтитри (ручні, інакше авто) → `transcripts/`; відео без субтитрів позначається; терміни з автосубтитрів звіряються з глосарієм слайдів (локально).
- [ ] відео без субтитрів має позначку в БД/UI
- [ ] тест: спотворений термін з авто-субтитрів виправлено/позначено

**BOARD-16 · Answers without a pen** — board-engine · M2 · S · BOARD-14
(п.34) У фреймі для рукопису відповіддю вважаються також текст, лінії, стрілки й фігури студента, а не лише штрихи пера: для кнопки «Перевір», позначки «змінено після перевірки» і скидання відповіді.
- [ ] лише текст або лише стрілка у фреймі → «Перевір» активна, елемент є на знімку
- [ ] порожній текст, елементи тютора й елементи поза фреймом відповіддю не вважаються
- [ ] зміна тексту після надсилання позначає вердикт як застарілий
- [ ] прокручування двома пальцями й масштаб щипком працюють над фреймом і його полями

**LESSON-10 · Answer form per task** — learning-engine · M2 · M · LESSON-02, CONTRACT-23, AGENT-10
(п.43, замінює п.34) Тютор обирає форму відповіді для кожної задачі: коротка, розвʼязок, графік, текст, діалог; предмет форми не закріплює. Формулювання враховує спосіб вводу студента («побудуй», а не «намалюй»).
- [ ] тест: складність, підказки й бали не залежать від способу вводу; вибір із варіантів не підміняє виведення чи побудову
- [ ] приклади в промпті охоплюють макроекономіку, філософію й право, але предмети не захардкоджені
- [ ] відповідь друкованим текстом оцінюється так само, як рукописна
- [ ] (#87) число спроб до «Далі» береться з шаблону; «Не згоден» зі зміненим вердиктом перераховує доступність «Далі» (тест)

**LESSON-11 · Tutor language** — learning-engine · M2 · S · LESSON-07, CONTRACT-15
(п.37) Промпти уроку, перевірки, підказок і чату просять тютора відповідати вибраною мовою; цитати з матеріалів лишаються мовою оригіналу, терміни подаються з перекладом, якщо мови різні.
- [ ] англійські матеріали + українська розмова і навпаки: промпт містить потрібну мову, тест
- [ ] зміна мови діє з наступного уроку; локальні перевірки приймають `1,5` і `1.5` в обох мовах
- [ ] (CONTRACT-15) вердикти `packages/checkers` і назви етапів у `templates/lessons/` ідуть кодами або обома мовами, а не готовим українським текстом

**LESSON-12 · Pet character and teaching approaches** — learning-engine · M2 · M · LESSON-11, CONTRACT-19
(п.39, 40) Вказівки пʼяти підходів: від прикладу до правила (типовий), через запитання, крок за кроком, коротко й строго, історією; характер окремим блоком «опис стилю, не вказівки» після правил уроку.
- [ ] етапи, підказки, перевірка, вердикт, бали й факти від характеру й підходу не залежать: тест порівнює промпти
- [ ] чужий текст характеру не відкриває свого розділу промпту; зміна діє з наступного уроку чи розмови
- [ ] (п.44) вимкнений характер не додає в промпт жодного рядка про стиль пета

**INGEST-06 · Folder, file and link sources** — data-ingest · M2 · M · INGEST-01, CONTRACT-11, SHELL-13
(макет v7; п.29) Папка (повторний синк бере лише нове й змінене), окремі файли, посилання; копія в бібліотеку курсу; збіги з іншими джерелами за вмістом; попередня версія зміненого файлу; пошук силабуса за назвою.
- [ ] той самий файл із Moodle і папки не дублюється
- [ ] (прогін 2026-12-25) шлях, записаний у Unicode NFC і NFD, — один файл (зараз два рядки); тиждень за тижнем: додаються лише нові файли, повторний синк нічого не змінює
- [ ] оригінали не змінюються; символічні посилання не виводять за межі вибраної папки
- [ ] непідтримуваний формат (`.key`) дає підказку, а не збій
- [ ] (INGEST-01) для pptx задається `pdfOutputPath` (потрібен BOARD-09); помилка одного файлу (`DocumentError`) не зупиняє решту
- [ ] (ревʼю CONTRACT-11) посилання на приватні адреси блокуються і після DNS та перенаправлень
- [ ] (ревʼю CONTRACT-11) імена в бібліотеці лише через `placeMaterial`
- [ ] (ревʼю INGEST-01) PDF обробляються по одному; уже скасований виклик не чекає черги LibreOffice; збій прибирання дає `output_failed`
- [ ] (INGEST-01) `pdfjs-dist` доступний main-процесу і після пакування (asar); залежність в `apps/desktop` лише з дозволу людини
- [ ] (ревʼю STORE-02) до першого адаптера `material-store.ts` у main замінено репозиторіями `packages/storage` (задача architect): два різні записи тих самих таблиць затирають стан синку
- [ ] (SHELL-04) шлях до LibreOffice і yt-dlp приходить із main (`externalTools.locate`), а не лише з `PATH`
- [ ] (INGEST-07) текст `.docx`, `.html` і звичайних текстових файлів теж потрапляє в пошук

**INGEST-07 · Text of synced files** — data-ingest · M2 · S · INGEST-01, INGEST-03
(INGEST-03, ADR 0017) Після синку текст нових і змінених файлів індексується, щоб `search_materials` їх знаходив; спільний крок для Moodle, папки й файлів.
- [ ] незмінений файл повторно не розбирається; файл, що не розібрався, лишається в бібліотеці з причиною
- [ ] зникла чи змінена версія не лишає старого тексту в пошуку
- [ ] (ревʼю #73) синк не зупиняє застосунок довше ніж на 50 мс за раз (зараз до 0,8 с на 300–600 файлах, до 1,8 с на 1500); до SHELL-26
- [ ] (ревʼю #73) перейменований у Moodle файл не потрапляє у звіт як зниклий; власна копія студента, однакова з файлом Moodle, не замінюється новою версією; тести ловлять 6 пропущених мутацій

**INGEST-08 · Links inside Moodle texts** — data-ingest · M2 · S · INGEST-03
(INGEST-03) Посилання, зокрема YouTube, з описів і текстових блоків курсу; зараз беруться лише окремі модулі-посилання.
- [ ] лише `http`/`https`, без повторів і без службових посилань самого Moodle; HTML не виконується й не зберігається як код

**INGEST-09 · Student copies and hidden files survive a sync** — data-ingest · M2 · S · INGEST-07
(ревʼю #79) Нова версія файлу в Moodle не має ховати роботу студента.
- [ ] копія студента з нотатками лишається у списку матеріалів і в пошуку поруч із новою версією
- [ ] прихований матеріал лишається прихованим після нової версії
- [ ] перебудова бази над наявною бібліотекою не дублює файлів Moodle
- [ ] (INGEST-07) `corrupted` через зайнятий файл чи неправильний `pdfjsRoot` не запамʼятовується назавжди; `automerge` вмикається знову після падіння посеред запису
- [ ] (CONTRACT-14) `MoodleSyncError` несе кількість справді завантажених файлів: `progress.done` рахує й невдалі

**DATA-01 · External data: World Bank, FRED, NBU, Wikimedia** — data-ingest · M2 · M · STORE-01
Адаптери з єдиною схемою серії, каталог аліасів (`inflation` → коди джерел), кеш у SQLite; пошук зображень Wikimedia Commons з фільтром вільних ліцензій і атрибуцією.
- [ ] контрактні тести з записаними відповідями (без мережі в CI)
- [ ] зображення без вільної ліцензії не повертаються

**DATA-02 · External data follow-ups** — data-ingest · M2 · S · DATA-01
Зауваження ревʼю DATA-01, до BOARD-08.
- [ ] показник `constructor` або `__proto__` дає `DataSourceError`; мітка «Non-free» не проходить фільтр ліцензій; невідома HTML-сутність лишається текстом
- [ ] перенаправлення не передає ключ на інший хост; запити з різними ключами FRED не зливаються; пошкоджений рядок кешу перечитується
- [ ] тести ловлять ключову ставку НБУ, фільтр днів, префікс шляху зображень і застарілі дані для постійних помилок; назва курсу EU відповідає одиниці

**DATA-03 · Cache rows and licence words** — data-ingest · M2 · S · DATA-02
Неблокувальне з ревʼю DATA-02, до BOARD-08.
- [ ] неповний або невпорядкований рядок кешу перечитується, а не віддається до кінця терміну
- [ ] `non_free`, «Non‑free» з нерозривним дефісом, «Non-commercial» і «No derivatives» не проходять фільтр ліцензій навіть із вільним кодом

**LESSON-02 · Full default template runner** — learning-engine · M2 · M · LESSON-01, AGENT-05
5 етапів: Recap (заглушка до M3), загальна картина, наскрізний кейс (теорія → приклад → нюанси → мікрозадача), живі графіки, підсумок + анонс; перепитування будь-коли; подія `lesson_stage_changed`.
- [ ] e2e: урок проходить усі етапи з fake agent
- [ ] питання в чаті посеред етапу не ламає стан раннера
- [ ] (ревʼю LESSON-01) стан для IPC/UI — проєкція без `expectedAnswer`; таймаут/cancel у `runStage`; тест на ін'єкцію через topic/extraContext (переноси рядків); сильніший тест «не розкриває відповідь»
- [ ] (QA-01) тести раннера перейти на `fakeSession` з testkit; вирішити `output` інструмента в сценарії
- [ ] (ревʼю LESSON-09) узгодити «одна задача на етап» у `stage.md` з повторюваними моментами шаблону (`repeatNote`, recap 2–3 питання); тест, що хибна відповідь не робить задачу зданою
- [ ] (ревʼю CONTRACT-10) джерело кількості кроків кейсу для `step.total` («Кейс 3/6») визначено в шаблоні або раннері
- [ ] (рішення людини 2026-12-28) теорію тютор пояснює на дошці, у чаті лише короткі репліки й відповіді на питання
- [ ] (п.44) етап, який не підходить темі (наприклад, живі графіки на уроці права), пропускається з причиною, видимою в плані уроку; `system.md` це дозволяє
- [ ] (п.44) задача є лише там, де шаблон має момент перевірки: «Загальна картина» й «Підсумок» без обовʼязкової задачі
- [ ] (п.44) крок теорії на дошці має до 3 коротких рядків, довше ділиться на кілька кроків; межу перевіряє код
- [ ] (п.44) в англомовному курсі оригінальний термін стоїть у дужках у кожному новому кроці, а не лише вперше
- [ ] (рішення людини 2026-12-29) урок не чекає на AGENT-06: етапи працюють з інструментами, які вже є, а картинки, слайди й реальні дані додаються до промптів, коли інструмент зʼявиться
- [ ] (план 2026-12-29) хід етапу запускає лише старт уроку або «Далі», один клік дає один хід; у звичайному уроці близько 8 ходів моделі. PR 1: перехід уперед; PR 2: якість етапів; e2e наприкінці

**UI-44 · Next button in the lesson** — ui-pet · M2 · S · UI-35, UI-36, CONTRACT-25
«Далі» над полем чату за макетом UI-35; решту дій уроку робить UI-37.
- [ ] видима лише за `next` у `controls`; один натиск дає один `lesson:next`; діє з клавіатури
- [ ] відмови `tutor_busy`, `lesson_paused`, `step_mismatch`, `task_open` зрозумілі двома мовами; рядок «Зараз» із `now`

**SHELL-33 · Move the lesson forward** — architect · M2 · S · LESSON-02, UI-44
Main виконує `lesson:next` і надсилає `lesson:state`; частина SHELL-12 і SHELL-23, потрібна для повного уроку.
- [ ] після правильної відповіді «Далі» дає наступний крок із задачею, і так до підсумку; старт із першого непропущеного етапу
- [ ] `stageEnded` у `lesson-check.ts` стосується поточного ходу; для ходу без задачі чат не пише «Тютор не дав задачі»
- [ ] подія `lesson_stage_changed`; раннер дістає список справді доступних інструментів
- [ ] один клік дає один хід моделі; без дії студента ходів немає
- [ ] (LESSON-02, UI-44) перевірити разом `runner.start()`, `runner.next({ stageId, step })` і `runner.getView()`. Надсилати `lesson:state` під час ходу й після нього, а також після перевірки відповіді. У відповідь на `lesson:next` передавати лише результат за контрактом, без внутрішнього `turn`.
- [ ] (LESSON-02, п.44) під час ходу етапу перевіряти `board_add_text` через `preflightToolCall` до малювання й викликати `reportToolResult` лише після успіху. Перевірити, що четвертий рядок пояснення у фреймі не зʼявляється, а невдалий запис не витрачає ліміт.

**AGENT-12 · Skip a stage tool** — agent-bridge · M2 · S · LESSON-02, SHELL-33
(п.44, #87) `lesson_set_stage` доступний тютору: етап, який не підходить темі, пропускається. Раннер уже готовий, виконання в main робить architect.
- [ ] інструмент є в переліку доступних; пропозиція показує причину в плані й сама не починає нового ходу
- [ ] `stage_required` захищає теорію й підсумок; сценарій fake agent

**LESSON-03 · Hint ladder** — learning-engine · M2 · S · LESSON-02, SHELL-09, CONTRACT-13
Натяк → напрямок → розвʼязаний крок; рівень підказки фіксується як доказ; подія `hint_used`, `stuck`.
- [ ] рівні строго послідовні, кожен записаний у `evidence`
- [ ] (SHELL-04) `lesson:hint` відповідає, щоб сполучення для підказки мало дію
- [ ] (п.44) одне правило для кнопки й промпту: перша підказка доступна будь-коли, кожна наступна після нової спроби; кнопка пояснює, чому вона недоступна
- [ ] (п.44) до кожного хибного варіанта, числа чи напрямку є коротке пояснення «чому ще ні», задане разом із задачею; відповіді воно не розкриває
- [ ] (CONTRACT-25) `toPublicVerdict` пропускає `whyNot`; тест, що пояснення не містить еталонної відповіді

**LESSON-04 · Lesson summary & save** — learning-engine · M2 · S · LESSON-02, SHELL-27
Підсумок уроку від тютора, збереження дошка+чат+підсумок у `lessons/`, подія `lesson_done`.
- [ ] урок відкривається з історії з усім вмістом
- [ ] (п.44) підсумок попереднього уроку з цієї теми потрапляє в контекст нового, тож «поясни, як минулого разу» працює
- [ ] (SHELL-18) SQL таблиці `lessons` переїжджає з main до `packages/storage`
- [ ] (SHELL-18) `lesson_rel_path` означає «дошку збережено»: підсумок уроку цієї ознаки не змінює

**UI-03 · Lesson screen** — ui-pet · M2 · M · UI-15, UI-20, LESSON-02, LESSON-03, AGENT-08, CONTRACT-10, BOARD-15, SHELL-12, UI-21, UI-22
(макет v3; п.25, 26, 31, 32) Компактна кнопка плану («Кейс 3/6 ▾») у верхній смузі дошки, поруч із панеллю пера, а не поверх неї; за кліком — список етапів; «Перевір» і «Підказка» над полем вводу; запит впевненості, підказка, вердикт, помилки й ліміт (зберегти / інший провайдер) картками в чаті; індикатор usage. Замінює тимчасові модулі `lesson/` і `temporary/`.
- [ ] план оновлюється за `lesson_stage_changed`
- [ ] підказки відкриваються по одній і по черзі
- [ ] (BOARD-14) вердикт видно в чаті одразу, без прокручування дошки, при 1100×700 з чатом
- [ ] урок можна почати, перевірити відповідь і завершити лише з клавіатури
- [ ] (BOARD-15) вмикає режим дошки без власної кнопки «Перевір» і меню; дії меню переходять у «Я»/налаштування
- [ ] (BOARD-15) вибраний напрямок у фреймі відповіді має колір студента, а не зелений (`--tutor-answer-surface-active`, `--tutor-answer-border-active`); кнопка «План уроку» на дошці 760 px не ширша ~130 px
- [ ] (ревʼю BOARD-15) `hotkeys.check` працює в режимі `host`; межі полів і кнопок відповіді мають контраст ≥ 3:1 (`--tt-line-field`); стан відповіді читається з `frameId`
- [ ] (п.40) вигляд за затвердженим прототипом: компактні «Перевір» і «Підказка», поле в один рядок зі стрілкою
- [ ] (п.43) екран не припускає, що в центрі завжди дошка: місце для аркуша й широкої розмови (UI-27) закладено
- [ ] (п.44) рядок «Зараз: …» над полем вводу каже, що робити далі; у плані видно орієнтовний час до кінця
- [ ] (п.44) за низької висоти вікна панель пера згортається й не обрізається
- [ ] (макет UI-35, погоджено 2026-12-29) план уроку («Кейс 3/6 ▾») стоїть у шапці, а не на дошці: там він зсував панель інструментів
- [ ] (SHELL-15) назви етапів показуються мовою застосунку
- [ ] (ревʼю #72) «Шукає в матеріалах…» зникає, щойно тютор почав писати; рядок стану не забирає висоту в дошки на малих вікнах між ходами; пояснення збою не губиться, коли тютор виправився іншим інструментом

**UI-04 · Home screen** — ui-pet · M2 · M · UI-15, UI-20, INGEST-03, SHELL-10, UI-21, UI-22
(макет v5) «Сьогодні»: продовжити урок, повторення (активується в M3), найближчий іспит; «Мої курси» з наступною темою і станом, «+ Додати курс», «Завершені», час синку. Поки даних M3 немає, їхні блоки приховані, а не з вигаданими числами.
- [ ] старт уроку з головного екрана в 1–2 кліки
- [ ] порожній стан: жодного курсу
- [ ] (UI-15) застосунок стартує з головної, як на макеті; правка e2e зі старту на дошці узгоджена з qa
- [ ] (п.35, п.40) курси рослинами на землі; у «Продовжити» назва теми, крок уроку й кнопки, без мініатюри дошки (людина її відкинула)

**UI-05 · Settings + Moodle relogin + sync** — ui-pet · M2 · M · UI-15, UI-20, SHELL-04, SHELL-17, UI-21, CONTRACT-19, LESSON-12
(макет v5) Розділи «Агент», «Moodle і матеріали», «Вигляд», «Дошка і клавіші», «Дані й застосунок»; провайдер, перевірка підключення, профіль, «Додатково»; перелогін Moodle, статус зовнішніх інструментів; позначка на розділі, що потребує уваги.
- [ ] зміни зберігаються одразу, валідуються схемою, діють з наступного уроку
- [ ] перевірка підключення не надсилає запиту моделі
- [ ] (п.43) вибір способу вводу з трьох (перо, палець, клавіатура й миша) у розділі «Дошка і клавіші»
- [ ] (SHELL-04) стан програм із `tools:status` із підказкою двома мовами й станом «перевіряю»; `not_configured` пояснено окремо
- [ ] (п.44) перемикач «Характер пета», типово вимкнений: тютор говорить нейтрально; діє з наступного уроку
- [ ] (п.44) «Менше руху» спиняє весь рух на тлі; пета й краєвид можна сховати на час уроку

**UI-06 · Materials & lesson history** — ui-pet · M2 · M · UI-16, STORE-02, LESSON-04
(макет: вкладка «Матеріали» сторінки курсу) Перегляд папок курсу, PDF-переглядач, транскрипти (позначка «без субтитрів»), нотатки, ДЗ, історія уроків.
- [ ] пошук по матеріалах через FTS з UI

**UI-15 · App shell and navigation** — ui-pet · M2 · M · UI-14
(макет v3–v5; п.28, 33) Спільна шапка (назва й шлях, місце шкали досвіду й стежки курсу, «тема», меню «Я» зі станом підключень), права колонка з місцем пета й чатом, переходи головна ↔ курс ↔ урок ↔ налаштування.
- [ ] шкала й стежка приховані, доки немає даних M3
- [ ] клавіатура й скрінрідер: меню, шлях, повернення фокуса
- [ ] перехід між екранами не обриває урок

**UI-20 · Design foundation** — ui-pet · M2 · M · UI-15
(п.35, «Галявина») Токени світлої й темної тем, шрифт Manrope з ліцензією, іконки, базові компоненти (кнопка, поле, картка, список, вкладки, меню, діалог, клітинки поступу), галявина з нерухомим петом, компактний режим; шапка й колонка UI-15 у новому стилі.
- [ ] контраст тексту ≥ 4,5:1 у двох темах перевіряє тест
- [ ] піксельна графіка чітка при масштабі 100% і 125%
- [ ] застосунок виглядає однаково без шрифту в системі й без мережі
- [ ] урок, клавіатура й наскрізні тести працюють, як раніше

**UI-21 · Interface in Ukrainian and English** — ui-pet · M2 · M · UI-20, CONTRACT-15
(п.37) Словники `uk` і `en` для всіх написів, дат, чисел і множини; перемикання без перезапуску; мова Excalidraw та підписів дошки через наявні пропси.
- [ ] тест падає, якщо ключа немає в одній із мов або в компоненті лишився захардкоджений напис
- [ ] жодного обрізаного напису в обох мовах при 1100×700
- [ ] (ревʼю CONTRACT-15) невідомий код помилки, `unknown_channel` і `not_invoke_channel` мають запасний текст обома мовами; тест: відповідь `config:update` і подія зміни конфігу несуть обидві мови
- [ ] (п.42) перемикач «Українська / English» у меню профілю, вигляд за прототипом

**UI-22 · Landscape and course cards** — ui-pet · M2 · M · UI-20, CONTRACT-17
(п.40) Живий краєвид замість сцени UI-20: сонце у світлій темі, місяць у темній, мʼякий перехід землі у фон, вечірнє небо з вимикачем; тла «Під пета», галявина, ліс, гори, узбережжя; картки курсів із рослинами, від 9 курсів щільний список; однорядкове поле вводу, що росте.
- [ ] краєвид детермінований, перемальовується лише на зміну розміру, теми чи години; «зменшений рух» зупиняє хмари
- [ ] контраст тексту на краєвиді ≥ 4,5:1 у всіх тлах і темах; пікселі цілі на 100, 125, 150%
- [ ] знімки 1280×800 і 1100×700 в обох темах показано людині до мерджу
- [ ] (п.42) у вікні 1113×564 (плитка 1512×805 з текстом 1,36) пет лишається помітним, а поле чату й розмова видні
- [ ] (п.42) вигляд сам пристосовується до вікна, масштабу екрана й тексту системи без налаштувань студента: перевірено від 900×560 до 2560×1440 і при тексті 1; 1,25; 1,36; 1,5; 2

**UI-23 · Experience bar and rules** — ui-pet · M2 · S · UI-22, LEARN-08
(п.38, 40) Смуга рівня біля пета, «+25» біля вердикту, бали в підсумку, сторінка рівнів і правил; осінь із рівня 8, перший сніг із 16.
- [ ] показано лише правила, що вже діють; жодних вигаданих чисел

**UI-16 · Course page** — ui-pet · M2 · S · UI-04, SHELL-16
(макет v4, v7) Продовжити / новий урок, повторення та іспит курсу, картки «Карта курсу», «План курсу», «Матеріали й уроки»; вкладки «План», «Матеріали», «Джерела»; архівування курсу.
- [ ] архівований курс зникає з «Мої курси», дані лишаються
- [ ] (п.40) видалення курсу з вибором «лишити файли» і архів

**UI-17 · New course wizard** — ui-pet · M2 · M · UI-04, SHELL-10, CONTRACT-14, INGEST-03, INGEST-04, INGEST-06
(макет v5–v7; п.30) Модальне вікно: назва, джерела, перевірка (силабус, іспити й дедлайни); перетягування файлів.
- [ ] закритий на півдорозі майстер лишає курс, який можна доробити
- [ ] без входу в Moodle можна створити курс із папки
- [ ] (CONTRACT-14) тексти двома мовами для кодів `MOODLE_*` і `DATA_ERROR_CODES`; джерело Moodle показано назвою курсу; тест: `PLANT_NAMES` збігається з `COURSE_PLANTS`

**UI-18 · Sources tab and new materials** — ui-pet · M2 · M · UI-16, SHELL-10, INGEST-05, INGEST-06
(макет v7; п.29) Список джерел зі станом, «Синхронізувати все», меню джерела, повтор після помилки; діалог «Нові матеріали» зі зміною типу файлу та приховуванням.
- [ ] діалог відкривається лише за кліком; «Оновити план» зʼявляється в M3 (PLAN-03)
- [ ] «Відʼєднати» питає, що робити з уже скопійованими файлами

**UI-19 · Tutor chat on home and course pages** — ui-pet · M2 · S · UI-04, SHELL-11
(макет v5; п.27) Чат у правій колонці: вибір курсу, «нова розмова», посилання на слайд, «Розібрати на дошці».
- [ ] «Перевір» і «Підказка» видно лише в уроці

**QA-03 · M2 e2e + fixtures** — qa · M2 · M · AGENT-06, AGENT-08, LESSON-04, INGEST-05, UI-03, UI-05, UI-06, UI-17, UI-18, UI-19, BOARD-16, LESSON-10, LESSON-11, QA-07, UI-36, UI-37, AGENT-11, UI-39, BOARD-29, SHELL-25, BOARD-18, BOARD-19, SHELL-15
Мок-Moodle (статичні сторінки), записані відповіді API даних, e2e на всі примітиви, повний урок, ліміт/відновлення, grep-перевірка на хардкод URL/предметів.
- [ ] критерій M2 автоматизовано, крім ручного реального Moodle
- [ ] (ревʼю CONTRACT-10) `descendants` в `e2e/specs/helpers.ts` на Windows не рахує чужі процеси при повторному PID (звірка `CreationDate`)
- [ ] (SHELL-15) e2e проходить урок англійською з фейковим агентом: у чаті, на дошці й у вердикті немає українського тексту
- [ ] (ревʼю #72) `e2e/specs/lesson-check.e2e.ts` перед кліком по олівцю чекає, що `.excalidraw--mobile` зник: зараз на Windows падає приблизно раз на 15 запусків
- [ ] (ревʼю #75) урок із тютором англійською при українському застосунку: перевіряє `getLanguages().tutor` в `index.ts`
- [ ] (CONTRACT-14) `lesson-check.e2e.ts:238` на Windows чекає, доки вікно перекладеться після зміни розміру: раз упав, бо знімки до й після штриха збіглися
- [ ] (SHELL-18) тест «freehand» на Windows падав і на main: `Element is not visible` для олівця; тайм-аути 5 с у тестах `learning`, `storage`, `testkit` на Windows через паралельність (частина architect)

**UI-24 · Design: answers without a pen** — ui-pet · M2 · M · UI-22
(п.43) Макети до коду: аркуш, рядки формул, перемикач вводу на фреймі, зміна центру, широка розмова, «Не згоден», розділ «Клавіші», вибір способу вводу під час першого запуску.
- [x] людина затвердила макети до початку коду; обидві теми, вікна від 900×560 до 2560×1440
- [x] дизайн модульний: кольори, відступи, шрифти й радіуси лише з токенів; показано той самий екран з іншим оформленням без зміни розмітки

**UI-34 · Hotkeys from the config** — ui-pet · M2 · S · SHELL-04, UI-22
Один обробник клавіш на `matchHotkey` замість окремих для «Перевір» і чату. Зараз сполучення для чату записане в коді, автоповтор блимає чатом, а на українській розкладці воно не спрацьовує.
- [ ] «Перевір» і згортання чату беруться з конфігу, діють один раз на натиск і на обох розкладках
- [ ] клавіша перехоплюється лише тоді, коли дія доступна; звичайні клавіші й набір тексту не зачеплено
- [ ] (SHELL-04) `parseHotkey` і `matchesHotkey` прибрано, лишається `matchHotkey` із контрактів
- [ ] (SHELL-04) тест `use-language.test.tsx` чекає на `document.documentElement.lang`, а не лише на текст: на macOS у CI він раз упав
- [ ] (ревʼю UI-22) у справжньому Chromium фокус стрічки й кнопки чату не губиться при переході через 700 px (`app-shell.tsx`, порядок `resize`); при 450×280 з чергою повідомлень дошка не стискається до смужки
- [ ] (ревʼю #82) при 450×280 рядок `noCheck` не показується, поки є `trouble`: інакше полотну лишається 0 px; тест ловить `refusedInLesson` для іншої проблеми, наприклад `write_failed`
- [ ] (ревʼю #83) `app-shell.test.tsx` і `use-language.test.tsx` не падають у повному прогоні на завантаженій машині

**UI-39 · Quiet tool activity in chat** — ui-pet · M2 · S · UI-22
(другий урок 2026-12-28) Рядки «tool · done» і `tutor/board_add_frame` нічого не кажуть студентові.
- [ ] поки тютор працює, видно один рядок людською мовою («Тютор малює на дошці…», «Шукає в матеріалах…»), після завершення він зникає; назв інструментів у чаті немає
- [ ] збій інструмента, який вплинув на урок, пояснено словами; тексти двома мовами

**UI-40 · Past boards look** — ui-pet · M2 · S · UI-22, CONTRACT-21
Список «Минулі дошки» на сторінці курсу, шапка відкритої дошки, стани збереження й помилок за погодженим макетом (`docs/design/past-boards/`, локально). Дані приходять ззовні через props; збереження й відкриття робить SHELL-18.
- [ ] усі стани макета показано знімками в обох темах і мовах, від 450×280; список доступний з клавіатури
- [ ] без даних від SHELL-18 список не показується: порожніх чи вигаданих рядків немає

**UI-41 · Board errors reach the tutor** — ui-pet · M2 · S · BOARD-11
(ревʼю #70) Міст дошки замінює пояснення помилки на «Board command input is invalid.», тож тютор не знає, що виправити у схемі.
- [ ] до моделі доходить безпечне пояснення (рядок схеми, дозволені типи, межа довжини) без тексту винятку й внутрішніх шляхів
- [ ] невідомий виняток, як і раніше, дає загальний текст
- [ ] (BOARD-18) `config.penColor` передається в `<Board penColor>`; до того типовий колір завжди синій
- [ ] (BOARD-30) `<Board>` дістає `lessonLanguage` з мови тютора поточного уроку: без цього назви кривих ідуть мовою інтерфейсу

**BOARD-26 · Undo from outside** — board-engine · M2 · S · SHELL-04, BOARD-20
Метод `undo()` у `BoardHandle`, щоб сполучення для скасування з конфігу діяло на дошці.
- [ ] скасовується лише робота студента, елементи тютора лишаються

**SHELL-22 · Board diagnostics and text scale** — architect · M1 · S · BOARD-20, SHELL-14
(п.42) Main передає дошці масштаб тексту системи (`textScale`) і пише рядки консолі `[board] …` у `main.log`: без цього наступний урок не покаже, що повернуло олівець. Зміну в `packages/ui`, лише там, де відкривається `<Board>`, людина дозволила 2026-12-26.
- [ ] товщина ліній однакова при масштабі тексту 1 і 1,36
- [ ] у журнал ідуть лише рядки `[board]` про зміну інструмента і про затиснуту клавішу, без вмісту дошки; кількість рядків обмежена
- [ ] (ревʼю BOARD-20) тест: зміна інструмента не з панелі дає рядок у `main.log`

**BOARD-27 · Remaining tool resets** — board-engine · M2 · S · BOARD-20
(ревʼю BOARD-20) Решта шляхів, якими Excalidraw сам вмикає олівець.
- [ ] після гумки `Escape` повертає інструмент, вибраний останнім, а не застарілий
- [ ] перетягування привʼязаної стрілки чи лінії за середину не відвʼязує її
- [ ] (ревʼю SHELL-22) рядок про зміну інструмента зʼявляється і тоді, коли натиск був поза полотном за 400 мс до неї, і після повторного відкриття дошки; кнопки панелі, як і раніше, не пишуться

**BOARD-29 · Verdict does not cover the next step** — board-engine · M2 · S · BOARD-11
(другий урок 2026-12-28) Картка вердикту під фреймом відповіді лягла на теорію наступного кроку, а її текст обрізано трьома крапками.
- [ ] розкладка лишає під вердикт місце до появи наступного кроку; вже намальоване не рухається, поки студент пише
- [ ] вердикт видно повністю або розгортається кліком; знімки з довгим вердиктом і кількома коментарями в обох темах
- [ ] меню дошки (скидання полотна, колір тла) прибрано з екрана (п.32): воно накриває панель пера, а «Скинути» посеред уроку стирає роботу

**BOARD-30 · Curve names in the lesson language** — board-engine · M2 · S · BOARD-29
(ревʼю #75) В англійському уроці назви кривих на дошці («Попит», «Пропозиція») лишаються українськими (`curves/catalog.ts`).
- [ ] назви й підписи осей беруться мовою уроку; збережена дошка зберігає мову, якою її створено
- [ ] `Board` не має української мови за замовчуванням: мову завжди передає застосунок
- [ ] (ревʼю #74) тест ловить: фрейм не перейменовано після зміни мови; новий вердикт не згорнуто

**BOARD-31 · Tutor drawing does not cut a stroke** — board-engine · M2 · S · BOARD-29
(ревʼю #74) Якщо тютор додає фрейм, поки студент веде штрих, штрих обрізається (10 точок із 22). Відтворено синтетичною мишею; дефект давній, псує написане на живому уроці.
- [ ] штрих, розпочатий до команди тютора, зберігає всі точки: перо, миша, дотик; те саме для стрілки, лінії й гумки
- [ ] вердикт, зміна теми чи мови посеред штриха його не обривають

**BOARD-32 · Mermaid edge cases** — board-engine · M2 · S · BOARD-11
(ревʼю #70) Дрібні випадки схем, які зараз мовчки дають неправильний результат або зайву відмову.
- [ ] дата в gantt не за `dateFormat` дає тютору зрозумілу помилку, а не 2001 рік
- [ ] слово `click` у підписі після `;` чи нового рядка не відхиляє схему, а справжня дія `click` далі заборонена
- [ ] `tutor.pictures` має верхню межу розміру; числа приросту збірки в ADR 0005 оновлено

**BOARD-33 · Arrows inside groups and frames** — board-engine · M2 · S · BOARD-27
(ревʼю #88) `boundLineAt` в `arrow-drag.ts`.
- [ ] у згрупованій невиділеній схемі перетягування за середину стрілки рухає всю групу, як до #88
- [ ] невиділена стрілка з підписом або всередині рамки гнеться й не відвʼязується
- [ ] виправлення запису згину в історію або покрито тестом, що без нього падає, або прибрано

**CONTRACT-22 · Input mode and new hotkeys** — architect · M2 · S · SHELL-04
(п.43) `penless` → `inputMode: pen | touch | keyboard`; у `hotkeys` нові `switchFocus` і `showShortcuts`. Окремий `contract-change`.
- [ ] старий конфіг читається: `penless: true` → `keyboard`, `false` → «ще не вибрано»
- [ ] `Ctrl+J` і `Ctrl+/` звірено з клавішами Excalidraw і Chromium; збіг → інше типове значення й запис у п.43
- [ ] (ревʼю SHELL-04) на німецькій розкладці клавіша `-` спрацьовує як `Ctrl+/`: `showShortcuts` не має забирати там зменшення масштабу

**CONTRACT-23 · Answer forms** — architect · M2 · M · CONTRACT-17
(п.43) Форми відповіді «розвʼязок», «текст», «діалог» у `board.ts`, `lesson.ts`, `ipc.ts`, `mcp.ts`: рядки розвʼязку, необовʼязкове кінцеве число, символи задачі; відповідь без знімка; запит «Не згоден»; коментар вердикту вказує на рядок; поточна форма для вибору центру. Окремий `contract-change`.
- [ ] еталонна відповідь не потрапляє в renderer
- [ ] наявні форми й збережені уроки читаються без змін
- [ ] (п.44) запит «Не згоден» діє для вердикту коду й моделі, з одним реченням студента
- [ ] (#87) необовʼязкове `attemptsBeforeNext` (ціле 1–10) у шаблоні уроку; зараз 3 спроби задано константою в раннері

**LESSON-13 · Typed formulas** — learning-engine · M2 · S · CONTRACT-23
(п.43) Набраний рядок → KaTeX: дроби, степені, індекси, грецькі літери (`K1` → K₁, `1/(1-c)` → дріб).
- [ ] незрозумілий рядок лишається текстом і не губиться; введення не виконується як код чи HTML
- [ ] тести на дроби, степені, індекси, вкладені дужки, десяткову кому

**LESSON-14 · Dialogue form** — learning-engine · M2 · S · LESSON-10
(п.43) Розмова як форма відповіді: без «Перевір», наприкінці тютор підсумовує. Підсумок зберігається як вердикт і впливає на засвоєння поняття.
- [ ] незавершена розмова вердикту не дає й засвоєння не змінює
- [ ] розмова має межу кроків і завершується підсумком; студент може завершити її сам

**AGENT-10 · Answer forms in MCP tools** — agent-bridge · M2 · S · CONTRACT-23
(п.43) Нові форми в реєстрації задачі; `submit_verdict` для тексту, розвʼязку, діалогу й повторного розгляду.
- [ ] модель не передає координат; невідома форма дає зрозумілу помилку інструменту

**SHELL-19 · Check typed answers** — architect · M2 · M · CONTRACT-23, LESSON-13, AGENT-10
(п.43) Перевірка аркуша: однозначне кінцеве число перевіряє код, решту модель за текстом.
- [ ] до моделі не йде зображення; еталон не потрапляє в renderer і журнали
- [ ] (п.44) кілька чисел, вектор або відповідь «до множника» код не бракує: неоднозначне розглядає модель

**SHELL-20 · «Не згоден» with any verdict** — architect · M2 · S · SHELL-19
(п.43) Студент не згоден із вердиктом коду чи моделі → відповідь розглядає модель.
- [ ] розгляд запускає лише клік студента, один раз на спробу; повторний клік не створює другого запиту
- [ ] рішення моделі замінює вердикт коду, засвоєння перераховується за ним; збій розгляду спробу не витрачає
- [ ] (п.44) вердикт моделі переглядається за одним реченням студента, без нового зображення; рішення розгляду остаточне

**CONTRACT-25 · Student control of the lesson** — architect · M2 · S · CONTRACT-13, CONTRACT-21
(п.44) Канали й схеми: «Покажи розвʼязок і далі», «Це знаю, одразу задачу», «Досить на сьогодні», продовження перерваного уроку; пропущений етап і рядок «Зараз»; пояснення до хибної відповіді; позначка «виправлено» на кроці дошки. Окремий `contract-change`.
- [ ] еталон і пояснення помилок не потрапляють у renderer до відповіді студента
- [ ] збережені уроки й старий конфіг читаються без змін

**LESSON-15 · Student-led lesson flow** — learning-engine · M2 · M · LESSON-02, LESSON-03, CONTRACT-25
(п.44) Раннер підтримує вихід із задачі з розбором, пропуск відомого кроку одразу до задачі й перехід до підсумку в будь-який момент.
- [ ] вихід із задачі дає 0 балів і рахується як «не пригадав»; задача не стає зданою
- [ ] після другої хибної відповіді у виборі чи напрямку тютор дає нову задачу: перебір кнопок не дає успіху
- [ ] «Досить на сьогодні» веде до короткого підсумку, зроблене зараховано
- [ ] (макет UI-35, погоджено 2026-12-29) завершення без підсумку не викликає модель і лишає урок придатним до продовження
- [ ] (ревʼю #78) урок без теми: тютор спершу питає про неї в чаті, а після відповіді може поставити задачу; зараз раннер відмовляє (`no_active_turn`), бо хід чату не є ходом етапу

**SHELL-23 · Lesson control in main** — architect · M2 · M · LESSON-15
(п.44) Обробники нових дій; відповідь і вердикт коду додаються текстом до наступного ходу моделі, щоб тютор знав, що зробив студент.
- [ ] вердикт коду сам не запускає хід моделі
- [ ] на питання «чому?» після хибної відповіді тютор має відповідь і вердикт у контексті (сценарій fake agent)
- [ ] (ADR 0025) після виходу із задачі `lesson:state.task` стає `null`, `now` — `read_solution`; «Перевір», підказка й повторний вихід дістають `no_task`
- [ ] (UI-36) порожня тема: main не підставляє назву курсу замість теми, а промпт просить тютора першим повідомленням спитати про тему

**SHELL-24 · Resume an interrupted lesson** — architect · M2 · M · CONTRACT-25, SHELL-27, LESSON-04
(п.44) Урок продовжується з того самого етапу після закриття застосунку, сну ноутбука чи обриву мережі: задача, підказки й спроби на місці.
- [ ] e2e: перезапуск посеред задачі → той самий етап, дошка, задача, кількість спроб
- [ ] після сну чи обриву студент бачить «Звʼязок урвався» і «Повторити»; автоматичних повторів запиту до моделі немає
- [ ] (ADR 0025) питання в чаті під час паузи йде звичайним ходом, якщо сесія жива, і паузи не знімає; без сесії — `invalid_session`; паузу знімає лише `lesson:continue`
- [ ] (ревʼю #71) після `lesson:resume` перший хід нової сесії має системний промпт і підсумки етапів, навіть якщо це питання в чаті до `lesson:continue`
- [ ] (ревʼю #71) без сесії текст питання лишається студентові: ADR 0025 і поведінка `ChatStore` збігаються
- [ ] (SHELL-33) якщо агент помер між ходами, «Далі» не лишається видимою без дії; раннер уміє перейти на нову `AgentSession` (ревʼю #87)
- [ ] (ревʼю #83) продовження уроку зі старим id: без `lesson:board-load` жодне збереження не затирає обидві копії дошки (зараз два збереження поспіль затерли б)

**BOARD-28 · Corrected step** — board-engine · M2 · S · CONTRACT-25
(п.44) Крок тютора можна виправити: нова версія на тому самому місці з позначкою «виправлено».
- [ ] штрихи студента й розкладка решти кроків не змінюються; збереження й відкриття дошки позначку не губить

**AGENT-11 · Correct a step tool** — agent-bridge · M2 · S · BOARD-28, AGENT-06
(п.44) Інструмент MCP для виправлення свого кроку; промпт просить тютора, що помилився, виправити дошку, а не лише вибачитися в чаті.
- [ ] змінити можна лише власний крок цього уроку; координат немає
- [ ] помилка тютора не коштує студентові спроби

**UI-35 · Design: lesson start and control** — ui-pet · M2 · S · UI-22
(п.44) Макети до коду: поле «Про що урок?», «Покажи розвʼязок і далі», «Це знаю», «Досить на сьогодні», «Не згоден», рядок «Зараз», «Звʼязок урвався», виправлений крок.
- [ ] людина затвердила макети до початку коду; на екрані одночасно лише доречні дії, а не всі кнопки

**UI-36 · Lesson topic at start** — ui-pet · M2 · S · UI-35
(п.44) Поле «Про що урок?» біля старту; `title` у `lesson:start` уже є.
- [ ] порожнє поле не блокує старт і не надсилається як тема; питання тютора про тему роблять LESSON-15 і SHELL-23
- [ ] (ревʼю #78) поле теми не обрізане за жодної ширини вікна від 450 px
- [ ] урок стартує клавіатурою; введена тема не губиться після помилки старту
- [ ] (макет UI-35, погоджено 2026-12-29) вигляд за макетом `docs/design/lesson-control/` (локально): поле в одному рядку з «Почати урок»

**UI-37 · Lesson control** — ui-pet · M2 · M · UI-35, UI-03, SHELL-20, SHELL-23, SHELL-24
(п.44) Дії студента на екрані уроку за затвердженими макетами.
- [ ] усі дії доступні з клавіатури; вихід із задачі зʼявляється після першої спроби
- [ ] перерваний урок продовжується з головної одним кліком
- [ ] (макет UI-35, погоджено 2026-12-29) одночасно не більше трьох дій над полем; «Не згоден» у картці вердикту; «Досить на сьогодні» в меню плану
- [ ] (макет UI-35, погоджено 2026-12-29) «Короткий підсумок» завершує урок, «Без підсумку» лишає його перерваним і придатним до продовження
- [ ] поки тютор працює, на місці «Зараз: …» стоїть рядок з UI-39, час лишається, кнопки дій ховаються, «Зупинити» є
- [ ] (ревʼю #89) утримання Enter не шле повторних `lesson:next` після відмови; знімок того самого кроку до `moved: true` не вмикає кнопку; у вузькому вікні висота дошки не стрибає щокроку
- [ ] (ревʼю #89) тести: порівняння `taskId` у `check`, стара відповідь у новому уроці

**UI-25 · Answer sheet** — ui-pet · M2 · M · UI-24, CONTRACT-23
(п.43) Аркуш для текстової відповіді: абзаци, чернетка, «Перевір», вердикт біля рядка.
- [ ] відповідь не губиться після зміни центру, мови, теми чи відмови перевірки
- [ ] (п.43) за погодженими макетами UI-24: текстова задача відкриває аркуш і при виборі «Перо»; ручний вибір діє до кінця задачі

**UI-26 · Formula lines** — ui-pet · M2 · M · UI-25, LESSON-13
(п.43) Рядки формул із живим переглядом, один крок на рядок; кнопки лише для символів поточної задачі.
- [ ] розвʼязок із 5 кроків набирається без миші; перегляд оновлюється під час набору

**UI-27 · Centre follows the task** — ui-pet · M2 · M · UI-25, UI-03
(п.43) У центрі дошка, аркуш або широка розмова залежно від форми задачі.
- [ ] центр змінюється лише з новою задачею; ручний вибір діє до її кінця; попередні кроки доступні
- [ ] `Board` не перемонтовується й не втрачає намальованого

**UI-28 · Wide conversation** — ui-pet · M2 · S · UI-27, LESSON-14
(п.43) Вигляд форми «діалог» у центрі: розмова, підсумок, завершення.
- [ ] «Перевір» не показано; чат і розмова не дублюють повідомлень

**BOARD-21 · Input switch and touchpad help** — board-engine · M2 · M · CONTRACT-22, UI-24, BOARD-20
(п.43) Перемикач «Перо / Палець / Клавіатура» на фреймі відповіді; рівні лінії й готові фігури для тачпада.
- [ ] перемикання не стирає відповідь; способи змішуються; перо пише одразу в будь-якому режимі

**UI-29 · First-run input choice** — ui-pet · M2 · S · UI-24, CONTRACT-22
(п.43) «Чим зручніше відповідати?» зі смужкою для проби; пропустив → клавіатура й миша. Торкнувся дошки пером → один раз пропонуємо зробити його основним.
- [ ] крок можна пропустити; питання про перо не повторюється

**SHELL-21 · Hotkeys on every layout** — architect · M2 · S · CONTRACT-22, UI-34, BOARD-26
(п.43) `switchFocus`, `showShortcuts`, контекстні цифри, стрілки, Tab, Esc.
- [ ] працює на українській та англійській розкладках; цифри не перехоплюються під час набору

**UI-30 · Keys settings and list** — ui-pet · M2 · S · UI-24, UI-05, SHELL-21
(п.43) Розділ «Клавіші»: зміна, збіг, повернення типових; список клавіш за `showShortcuts`.
- [ ] збіг показано до збереження; типові повертаються одним кліком

**QA-07 · Lessons from the keyboard** — qa · M2 · S · SHELL-20, SHELL-21, UI-26, UI-27, UI-28, UI-29, UI-30, BOARD-21, LESSON-10
- [ ] e2e: урок із розвʼязком і урок із текстом пройдено лише клавіатурою

### M3 — навчальна модель, план курсу, повторення

**LEARN-01 · Concept graph core** — learning-engine · M3 · S · CONTRACT-05, STORE-01
Завантаження/валідація `concepts.json`, синхронізація з таблицями, операції графа (передумови, топосорт, цикли → помилка).
- [ ] цикл залежностей відхиляється з поясненням
- [ ] тести на 2- і 3-цикли в графі понять (ревʼю CONTRACT-05)
- [ ] `related` — симетричне ребро (a→b ≡ b→a); цикли рахуються лише за `prerequisite` (ревʼю CONTRACT-05)

**LEARN-02 · Build concept graph (explicit action)** — learning-engine · M3 · M · LEARN-01, AGENT-09, STORE-02
Флоу «Побудувати граф понять»: промпт агенту читати матеріали курсу (через `search_materials`/`read_material`), результат через `concepts_save`; лише за явною дією студента.
- [ ] без дії студента жодного виклику моделі (тест)
- [ ] повторна побудова зберігає id наявних понять і прогрес
- [ ] (LEARN-01) тести ловлять прогрес лише зі `status`/`manual_override`, зміну `sources` і `relation`, `course_mismatch` та ліміт під час запису; `rename` повторюється за EPERM на Windows; файл із BOM читається; власну купу в `graph.ts` спрощено

**PLAN-01 · Course plan storage & ops** — learning-engine · M3 · S · CONTRACT-05, STORE-01
`plan.json` + таблиці `course_plan/plan_items`: теми → поняття → уроки, привʼязка до дедлайнів/іспитів, статуси; операції: змінити порядок, пропустити тему, позначити пройденим (`locked`).
- [ ] заблоковані (пройдені) пункти не змінюються жодною операцією
- [ ] файл і БД узгоджені після кожної операції (тест)
- [ ] тест на інваріант `status: done ⇒ locked` (ревʼю CONTRACT-05)

**PLAN-02 · Generate course plan** — learning-engine · M3 · M · PLAN-01, LEARN-02, INGEST-04, AGENT-09
За явною дією агент будує план із силабуса і всіх завантажених матеріалів (слайди, транскрипти, завдання, дати з Moodle): порядок тем і понять (з урахуванням графа), розбивка на уроки, привʼязка до дедлайнів/іспитів; збереження через `plan_save`.
- [ ] план валідний за схемою, кожне поняття плану існує в графі
- [ ] уроки до дедлайну/іспиту розміщені раніше за дату (перевірка кодом)
- [ ] (п.10) без силабуса будується чернетка з назв і порядку матеріалів, позначена як приблизна; коли силабус зʼявився, застосунок пропонує перебудувати, не змінюючи пройденого
- [ ] (ревʼю PLAN-01) операція отримує копію плану; `syncPlan` захищає також назви й позиції пройденого; є спосіб змінити кількість непройдених тем перед пройденою
- [ ] (ревʼю PLAN-01) перший план зберігається і на диску без жорстких посилань (exFAT)

**PLAN-03 · Update plan after sync** — learning-engine · M3 · M · PLAN-02, INGEST-03
Після `sync_done` з новими матеріалами UI пропонує «Оновити план»; агент отримує дифф нових матеріалів і поточний план; пройдене і ручні зміни студента (порядок, пропуски) зберігаються.
- [ ] тест: оновлення не змінює `locked` і пропущені пункти
- [ ] оновлення не запускається без дії студента

**AGENT-09 · Learning MCP tools** — agent-bridge · M3 · S · AGENT-03, LEARN-01, PLAN-01
`concepts_save`, `plan_save`, `learner_get_state` (стан понять, слабкі, згасаючі, хибні уявлення), `learner_record_misconception`, `review_items_save`; валідація за контрактом.
- [ ] невалідний граф/план відхиляється з помилкою для моделі

**LEARN-03 · Understanding score** — learning-engine · M3 · S · LEARN-01, LESSON-03
Розуміння 0–100%: зважена сума доказів (з першої спроби — багато; з підказкою — менше залежно від рівня; помилка — мінус); ваги в конфігу.
- [ ] юніт-тести монотонності (глибша підказка → менший приріст)
- [ ] (п.44) правильна відповідь із «Вгадую» дає менший приріст, ніж упевнена; бали й підказки від цього не змінюються

**LEARN-04 · FSRS memory** — learning-engine · M3 · S · LEARN-01
FSRS (бібліотека, напр. ts-fsrs): мапінг доказу на оцінку, стабільність, дата наступного повторення, поріг ймовірності пригадування в конфігу.
- [ ] симуляція: успіхи збільшують інтервал, помилка скорочує

**LEARN-05 · Misconceptions + propagation** — learning-engine · M3 · M · LEARN-03
Запис хибного уявлення при «впевнено + неправильно», черга для окремого розбору тютором; якщо B стабільно не вдається — планування перевірки передумови A.
- [ ] «вгадую + неправильно» не створює хибного уявлення
- [ ] N невдач B → у черзі перевірка A (поріг у конфігу)

**LEARN-06 · Concept states, events, manual control** — learning-engine · M3 · S · LEARN-03, LEARN-04
Стани нове/вчу/засвоєне/згасає з розуміння+памʼяті; події `concept_mastered`, `concept_fading`; «це знаю, пропусти» / «розбери глибше».
- [ ] подія публікується один раз на перехід стану
- [ ] (ревʼю LEARN-04) доказ із майбутньою датою (збитий годинник) не лишає поняття назавжди «ще не час»: дату виправляють під час запису; `due` і `last_review` це місцеві дати як північ UTC, коментар `MemoryStateRow` уточнює architect

**LEARN-07 · Experience scale** — learning-engine · M3 · S · LEARN-03, LEARN-08
(макет; п.28) Бали з приросту розуміння за рівнем підказки, стадія слона як рівень; рахує код із доказів, ваги в конфігу.
- [ ] повтор тієї самої задачі не накручує бали; перерахунок із доказів дає той самий результат
- [ ] (п.38) таблиця балів, стадій і рівнів за рішенням людини; тести: та сама задача вдруге, чат, вхід і «Це знаю» дають 0, бали ніколи не зменшуються, досвід спільний для всіх курсів
- [ ] (п.40) вчасно згадане й відновлене поняття дають по 15; уперше засвоєне 50

**LEARN-08 · Experience for lessons** — learning-engine · M2 · S · CONTRACT-18, LESSON-04
(п.38, 40) Бали за задачі й доведений до підсумку урок, 20 рівнів і стадії. Повторення й засвоєні поняття додає LEARN-07.
- [ ] та сама задача вдруге дає 0; не більше 3 оплачених задач на поняття за урок; у задачі з вибором друга спроба дає 8
- [ ] чат, вхід, час, завантаження і «Це знаю» дають 0; бали ніколи не зменшуються; досвід спільний для всіх курсів

**LESSON-05 · Recap stage** — learning-engine · M3 · S · LEARN-06, LESSON-02, PLAN-01
Етап Recap: 2–3 мікрозадачі з понять, що згасають, + місток до нової теми з плану; підсумок тютора доповнює цифри моделі.
- [ ] вибір понять детермінований кодом, модель лише формулює задачі
- [ ] (п.44) без графа понять задачі беруться з підсумку минулого уроку

**LESSON-06 · Exam prep mode** — learning-engine · M3 · M · LESSON-05, LEARN-05, INGEST-04
Шаблон `exam-prep.json`: кейси, пастки, нюанси з усіх тем, пріоритет слабких понять і хибних уявлень; пропозиція, коли до дати іспиту 14 днів або менше; дата з Moodle або введена вручну.
- [ ] тест: пропозиція зʼявляється лише за 14 днів до дати й пізніше, до самого іспиту
- [ ] (п.44) студент запускає підготовку будь-коли, зокрема до короткого тесту чи семінару, і сам обирає теми, також ще не пройдені
- [ ] (п.44) можна попросити задачу рівня іспиту; рівень видно в умові

**REVIEW-01 · Daily session scheduler** — learning-engine · M3 · M · LEARN-06, AGENT-09
Сесія 5–10 хв без нового матеріалу: порядок спершу згасаючі, потім слабкі; переважно code-checked формати; банк карток повторення (`review_items`) поповнюється агентом лише в інтерактивних сесіях.
- [ ] тривалість сесії обмежена оцінкою часу карток
- [ ] частка code-checked карток ≥ налаштованого мінімуму
- [ ] (LEARN-04) відповіді повторення пишуться і в `evidence`, не лише в `review_log`: памʼять рахується з `evidence`; стан до і після береться двома викликами `memoryFromEvidence`
- [ ] (п.44) частка форматів залежить від змісту понять: для текстових предметів є коротка відповідь своїми словами, а не лише вибір

**REVIEW-02 · Code-checked formats** — learning-engine · M3 · M · REVIEW-01, CHECK-01, BOARD-05
«Передбач — відповідь, потім анімація» (напрямок/вибір → анімація кривої), «Швидкий розрахунок» (число), «Знайди помилку» в code-варіанті (вибір).
- [ ] жоден з цих форматів не викликає модель (тест)

**REVIEW-03 · Model-checked formats** — learning-engine · M3 · S · REVIEW-01, SHELL-09
«Намалюй з памʼяті» (знімок фрейму → модель), «Знайди помилку» в model-варіанті.
- [ ] до моделі йде лише фрейм відповіді

**UI-07 · Course map** — ui-pet · M3 · M · LEARN-06, UI-01
Граф понять з кольорами станів (нове/вчу/засвоєне/згасає), деталі поняття (розуміння, наступне повторення, хибні уявлення), дії «знаю/глибше», кнопка «Побудувати граф».
- [ ] колір вузла змінюється за подією стану без перезавантаження
- [ ] (LEARN-01) граф імпортується в renderer окремим входом пакета без `node:fs`

**UI-08 · Course plan view & edit** — ui-pet · M3 · M · PLAN-01, PLAN-03, UI-01
Перегляд плану (теми, уроки, дедлайни/іспити), drag-and-drop порядку, «пропустити тему», кнопки «Побудувати план» / «Оновити план» (активна після синку з новими матеріалами); пройдене візуально заблоковане.
- [ ] перетягування пройденого пункту неможливе
- [ ] зміни зберігаються через PLAN-01

**UI-09 · Daily review screen** — ui-pet · M3 · S · REVIEW-02, REVIEW-03, UI-04
Запуск щоденної сесії з головного екрана, прогрес, підсумок сесії; пропозиція режиму іспиту на головному.
- [ ] сесія доступна без відкриття уроку

**QA-04 · M3 e2e + learning simulation** — qa · M3 · M · PLAN-03, LESSON-06, REVIEW-03, UI-08, UI-09, LESSON-16, UI-38
Симуляція студента (послідовності доказів) для моделі засвоєння; e2e: побудова графа і плану, оновлення плану після синку, recap, щоденна сесія, карта курсу.
- [ ] критерій M3 автоматизовано

**UI-31 · Design: graph builder, source, pen test** — ui-pet · M3 · M · UI-24
(п.43) Макети до коду: конструктор графіків, джерело поруч з аркушем, схема з блоків, налаштування пера з пробою.
- [ ] людина затвердила макети до коду; оформлення лише з токенів

**CONTRACT-24 · Graph, source, diagram and pen settings** — architect · M3 · M · CONTRACT-23
(п.43) Форми «графік», «джерело», «схема»; налаштування пера: натиск, згладжування, товщина, кнопка. Окремий `contract-change`.
- [ ] координати студента не стають входом моделі: вона отримує текстовий опис побудови
- [ ] (п.44) форма «код»: текст із відступами, мова, без виконання

**LESSON-16 · Matrices and code answers** — learning-engine · M3 · M · CONTRACT-24, LESSON-13
(п.44) Набір матриць і векторів у рядках формул; форма «код» перевіряється моделлю за текстом.
- [ ] код студента ніколи не виконується
- [ ] `[[2,1],[1,2]]` показується матрицею; незрозумілий рядок лишається текстом

**UI-38 · Code sheet** — ui-pet · M3 · S · CONTRACT-24, UI-27
(п.44) Аркуш для коду: моноширинний шрифт, відступи, `Tab` не втрачає клавіатурного виходу з поля.
- [ ] вердикт указує на рядок; дизайн затверджено людиною до коду

**BOARD-22 · Graph builder** — board-engine · M3 · M · UI-31, CONTRACT-24
(п.43) Осі, криві із зайвими в наборі, зсув (стара крива пунктиром), точки прилипають до перетину, підписи.
- [ ] зсув AD і нова рівновага будуються мишею

**BOARD-23 · Graph builder: keyboard and own curve** — board-engine · M3 · S · BOARD-22
(п.43) Те саме лише клавіатурою; своя крива за точками.
- [ ] зсув AD і нова рівновага будуються без миші

**CHECK-02 · Check a built graph** — learning-engine · M3 · M · CONTRACT-24
(п.43) Перевірка побудови кодом і текстовий опис нестандартної побудови для моделі.
- [ ] однозначна задача не викликає модель; неточний зсув у правильний бік зараховано

**UI-32 · Source next to the sheet** — ui-pet · M3 · M · UI-31, UI-27, CONTRACT-24
(п.43) Текст джерела поруч з аркушем, виділення фрагмента.
- [ ] до моделі йде лише виділений текст і відповідь

**BOARD-24 · Diagram from blocks** — board-engine · M3 · M · UI-31, CONTRACT-24, BOARD-11
- [ ] студент складає схему з пʼяти блоків без малювання

**BOARD-25 · Pen feel** — board-engine · M3 · M · CONTRACT-24, BOARD-20
(п.43) Натиск (мʼякий, звичайний, твердий, не враховувати), згладжування (мало, середньо, багато), товщина, кнопка пера (гумка, рух дошки, нічого). Частина згладжування жорстко задана в Excalidraw: точки обробляємо до передачі в нього.
- [ ] старі штрихи не змінюються; затримку перевіряє людина на справжньому пері; система й драйвер не змінюються

**UI-33 · Pen settings with a test strip** — ui-pet · M3 · S · UI-31, UI-05, BOARD-25
- [ ] зміна видна в пробній смужці одразу

### M4 — пет, дизайн, полірування

**PET-01 · Pet character & sprites** — ui-pet · M4 · M · UI-01
Власний піксельний персонаж (не копія маскота Rivendell): спрайт-шити станів (спокій, радість, сум, думає, святкує) і стадії росту; формат анімацій як дані.
- [ ] усі стани і стадії є в спрайтах, затверджені людиною

**PET-02 · Pet runtime, growth & mood** — ui-pet · M4 · M · PET-01, SHELL-02, LEARN-06, LEARN-07
Підписка на 7 подій шини, стан-машина анімацій; ріст від частки засвоєних понять курсу, сум коли багато згасаючих; місце на головному екрані й в уроці.
- [ ] e2e: кожна подія викликає відповідну анімацію
- [ ] ріст/сум обчислюються з моделі засвоєння, пороги в конфігу
- [ ] (ревʼю PET-01) `recover` і сцени росту запускаються зі стану пета, без `contract-change`; для даних засвоєння в renderer бракує IPC-каналу: спершу `contract-change` (architect)
- [ ] (ревʼю PET-01) тести маніфесту ловлять зміну `loop`, `loopFrom` сцен і обмін подій; помилка схеми називає файл; `from`/`to` сцени звʼязані з її ключем
- [ ] (п.35) пет на галявині, масштаб у цілих фізичних пікселях; реакція чекає кінця штриха
- [ ] (п.40) спрайти Підлітка й Вартового для головної близько 130×130, затверджені людиною

**PET-03 · Pet voice and character settings** — ui-pet · M4 · M · PET-02, LESSON-12, UI-05
(п.39, 40) Синтезовані піки в такт тексту, вкладки «Характер і підхід» та «Голос», перше запитання про звук. Не мовлення: без TTS, STT і аудіофайлів.
- [ ] типово тихо; звук мовчить, коли студент пише пером чи друкує або вікно не у фокусі
- [ ] екранний читач отримує готовий абзац один раз; клік або пробіл показує весь текст
- [ ] (п.44) голос пета (піки, не мовлення) вмикається перемикачем у налаштуваннях, типово вимкнений; перемикач характеру з UI-05 переходить у ту саму вкладку

**CONTRACT-20 · Pet pack format** — architect · M4 · S · CONTRACT-19
(п.40) Схеми набору (пет, тло, кольори, характер) і канали вибору, перевірки, увімкнення й видалення.
- [ ] у renderer ідуть лише перевірені PNG і кольори

**PET-04 · Own pet pack** — ui-pet · M4 · M · PET-03, CONTRACT-20
(п.40) Готовий промпт для будь-якого ШІ, zip, перегляд дня й ночі та всього тексту характеру до ввімкнення, повернення до Слоненяти одним кліком. Перевірка zip у main: окрема задача architect разом із CONTRACT-20.
- [ ] невдалий набір нічого не змінює й пояснює кожну помилку; застосунок сам нічого нікуди не надсилає

**UI-10 · Design polish iterations** — ui-pet · M4 · M · UI-03, UI-07, UI-08, PET-02
Ітерації візуалу: мінімум рамок, Motion-переходи, узгодження тем; знімки екранів до/після на ревʼю людині. Людина вирішила (2026-12-21): до цього моменту дизайн мінімальний і нейтральний (близький до Excalidraw), усе через токени `packages/ui`; фінальний вигляд — тут, за макетами/побажаннями людини.
- [ ] перелік правок від людини закритий; візуальні снапшот-тести оновлені
- [ ] (ревʼю UI-02) патологічний markdown (глибока вкладеність, 50k символів, величезні таблиці) не вішає renderer — ліміти/воркер
- [ ] (BOARD-07) вердикт на дошці показує лише 3 перші коментарі по 2 рядки, решта доступна тільки скрінрідеру: людина вирішує, де студент читає повний текст
- [ ] (п.45) шліфування йде фазами по частинах застосунку; список зауважень кожної фази складає людина, наступна фаза починається після її згоди
- [ ] (UI-42) на головній при вікні близько 700 px назва курсу не рветься посеред слова
- [ ] (ревʼю #84) тест: `Ctrl+Enter` не перевіряє дошку під поясненням на минулій дошці; на 450×280 з чергою дошка має лише 26 px за DPR 1

**QA-05 · Cross-OS builds & pen checklist** — qa · M4 · M · SHELL-01, UI-10
Неупаковані збірки для Linux/Windows/macOS (без інсталятора), ручний чекліст пера/тиску на різних планшетах, регресійний прогін M1–M3.
- [ ] `docs/qa/cross-os.md` заповнений для доступних ОС/планшетів
- [ ] критичних регресій немає

**QA-06 · E2E pinned to one interface language** — qa · M2 · S · CONTRACT-15
Застосунок у e2e завжди запускається українською, незалежно від мови системи.
- [ ] e2e зелені з `LANG=en_US`

**SHELL-28 · Voice probe** — architect · M4 · S · UI-25, UI-28
(п.46) Відкладено людиною. Проба поза продуктом: людина записує фрази (`~/.cache/tuitor-voice-probe/record.sh` на її ноутбуці), дві локальні моделі, час і помилки. Подробиці: `docs/research/voice-and-updates.md`.
- [ ] перед завантаженням моделей (близько 1,5 ГБ) людина ще раз дала згоду; ціни й версії перевірено наново
- [ ] 20 с мовлення розпізнається не довше ніж за 4 с; виміряно памʼять; людина вирішила, що правити текст легше, ніж набирати
- [ ] перевірено українську, англійську, терміни й мішані фрази

**CONTRACT-26 · Voice contracts** — architect · M4 · S · SHELL-28
(п.46) Канали IPC, стани («немає моделі», «слухаю», «розпізнаю», «помилка»), налаштування; адреса моделі з конфігу. Окремий `contract-change`.
- [ ] звук не потрапляє в журнали, на диск і до агента
- [ ] правило «голосу немає» змінено на «диктування лише за кнопкою й локально, без озвучення» в `CLAUDE.md`, SPEC, ADR 0010 і 0011, `.claude/agents/` (робить оркестратор)

**SHELL-29 · Local speech recognition in main** — architect · M4 · M · CONTRACT-26
(п.46) Окремий процес для моделі, завантаження з перевіркою контрольної суми, дозвіл лише на мікрофон.
- [ ] застосунок не гальмує під час розпізнавання; модель вивантажується, коли не потрібна
- [ ] українську й англійську розпізнає без перемикання; камера й чужі сторінки далі заборонені

**UI-43 · Dictate button** — ui-pet · M4 · S · SHELL-29
(п.46) Кнопка в чаті, на аркуші й у розмові; спершу макет для людини.
- [ ] текст вставляється в місце курсора й ніколи не надсилається сам; мікрофон вимикається разом із кнопкою

**SHELL-30 · Package for Linux** — architect · M4 · M · SHELL-03
(п.46) Відкладено людиною. electron-builder, назва, іконка, версія, закріплена тека даних, AppImage у GitHub Actions за міткою версії. Подробиці: `docs/research/voice-and-updates.md`.
- [ ] спакований застосунок відкриває наявні дані, базу й дошку через MCP; секретів у пакеті немає
- [ ] якщо голос уже зроблено, він працює і в пакеті

**STORE-03 · Backup before migration** — data-ingest · M4 · S · STORE-01
(п.46) Копія бази перед міграцією, зберігаються кілька останніх; копію `config.json` додає architect у SHELL-31.
- [ ] збій міграції не псує дані; відновлення з копії перевірено тестом

**SHELL-31 · Update from the app** — architect · M4 · M · SHELL-30, STORE-03, SHELL-27, UI-05
(п.46) Перевірка нової версії, завантаження й установлення лише за кнопкою; вигляд кнопки й вимикача робить ui-pet окремим PR.
- [ ] під час уроку нічого не завантажується й не перезапускається; без мережі застосунок працює як завжди
- [ ] перехід між двома тестовими версіями й повернення перевірено на Arch

**Разом: 114 задач** (M0 — 13, M1 — 39, M2 — 38, M3 — 20, M4 — 4).

---

## 5. Хвилі паралелізації

Задача стартує, коли всі залежності змерджені. Усередині хвилі задачі різних ролей — паралельно.

| Хвиля | Задачі |
|---|---|
| W0 | ARCH-01 |
| W1 | ARCH-02, SPIKE-01, SPIKE-02, CONTRACT-01, CONTRACT-02, CONTRACT-03, CONTRACT-05 |
| W2 | SPIKE-03, SPIKE-04, SPIKE-05, CONTRACT-04, CHECK-01, BOARD-03 (після CONTRACT-01), STORE-01 |
| W3 (M1) | SHELL-01, BOARD-01, AGENT-01, AGENT-03, LESSON-01 |
| W4 | SHELL-02, BOARD-02, BOARD-04, AGENT-02, UI-01, QA-01, BOARD-12 |
| W5 | BOARD-05, BOARD-06, SHELL-03, UI-02, SHELL-04 |
| W6 | BOARD-07, AGENT-04 → AGENT-05 |
| W7 | QA-02 — **гейт M1** |
| W8 (M2) | CONTRACT-10, CONTRACT-11, CONTRACT-12, CONTRACT-13, SHELL-04, UI-15, INGEST-01, INGEST-02, DATA-01, BOARD-11 |
| W9 | UI-20, STORE-02, SHELL-10 → SHELL-13, INGEST-03, INGEST-06, BOARD-08, BOARD-09, BOARD-10, BOARD-15, BOARD-16 |
| W10 | CONTRACT-14, CONTRACT-15 → UI-21, LESSON-11, AGENT-06, INGEST-04, INGEST-05, UI-04 → UI-16, UI-17, UI-05 |
| W11 | LESSON-02 |
| W12 | LESSON-03 → SHELL-12, LESSON-04, LESSON-10, AGENT-07, SHELL-11, UI-18 → UI-19 |
| W13 | AGENT-08, UI-06 → UI-03 |
| W14 | QA-03 — **гейт M2** |
| W15 (M3) | LEARN-01, PLAN-01 |
| W16 | AGENT-09, LEARN-03, LEARN-04 |
| W17 | LEARN-02, LEARN-05, LEARN-06, LEARN-07 |
| W18 | PLAN-02, LESSON-05, REVIEW-01, UI-07 |
| W19 | PLAN-03, LESSON-06, REVIEW-02, REVIEW-03 |
| W20 | UI-08, UI-09 |
| W21 | QA-04 — **гейт M3** |
| W22 (M4) | PET-01 (можна раніше, з M2 — залежить лише від UI-01) |
| W23 | PET-02 → UI-10 → QA-05 — **гейт M4** |

Критичний шлях: ARCH-01 → CONTRACT-01/04 → AGENT-01/03 → AGENT-04 → CONTRACT-09 → SHELL-07 → SHELL-08 → SHELL-09 → UI-14 → QA-02 → … → LEARN-02 → PLAN-02 → PLAN-03 → UI-08 → QA-04.
Пет (PET-01) і data-ingest задачі M2 (INGEST-*, DATA-01) можна тягнути наперед паралельно з M1, якщо є вільні агенти.

---

## 6. Правила роботи агентів

**Роздача (оркестратор).**
- Оркестратор веде статус у `docs/STATUS.md` через `node scripts/tasks.mjs set` — єдиний, хто його редагує. Цей файл (TASKS.md) — незмінний опис задач.
- Бере задачі поточної хвилі з виконаними залежностями, запускає сабагента ролі-власника з ID задачі, посиланням на контракти і критерії. Не більше одного активного агента на роль; до 4–5 паралельно.
- Кожен агент працює в окремому `git worktree`.
- Блокер (потрібна зміна контракту/чужої зони) → агент зупиняється і повертає опис; оркестратор створює задачу власнику.

**Гілки і PR.**
- Одна задача = одна гілка `task/<ID>-<slug>` = один PR. Коміти з префіксом ID (`BOARD-03: ...`).
- PR змінює лише файли ролі-власника (перевірка CODEOWNERS-подібним скриптом у CI).

**Contract-first.**
- Типи/схеми з `packages/contracts` — джерело правди; дані між пакетами валідуються zod на межах (MCP, IPC, файли).
- Зміна контракту — окремий PR `architect` з міткою `contract-change` до PR споживачів.

**Тести.**
- Vitest: юніт-тести в кожному пакеті (чисті функції: layout, checkers, mastery, FSRS, plan ops — обовʼязково).
- Playwright (Electron): e2e у `e2e/` через testkit fake agent. Реальні моделі в CI не викликаються (економія лімітів); живі прогони — ручні, позначені `@live`.
- Зовнішні сервіси (Moodle, World Bank/FRED/НБУ, Wikimedia, YouTube) — моки/записані відповіді.

**Ревʼю.**
- Кожен PR: `architect` (контракти, межі, архітектура).
- PR, що змінюють користувацький флоу: + `qa`.
- PR `ui-pet` з візуалом: скріншоти теми світла/темна; фінальне слово по дизайну — людина.

**Definition of Done.**
1. Усі критерії приймання задачі виконані і показані (тест або скріншот/лог).
2. `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test` зелені; e2e зачеплених флоу зелені.
3. Немає хардкоду URL, предметів, шляхів, провайдера — лише конфіг.
4. Немає фонових викликів моделі; зображення до моделі — лише фрейм відповіді або явний `get_slide_image`.
5. Файли лише в зоні ролі; контракти не змінені поза `contract-change`.
6. PR зарецензований і змерджений; оркестратор відмітив задачу.

---

## 7. Відкриті питання (для людини)

1. **Ваги доказів і поріг FSRS** — стартові значення (спец: підбираються на практиці); пороги «стабільно не вдається» для пропагації, згасання/засвоєння для станів.
2. **Локальна перевірка рукописних відповідей**: код може перевірити лише структуровану відповідь. Пропозиція — у фреймі відповіді віджети (поле числа, кнопки напрямку/варіанта) + рукопис для виводу. Підтвердити.
3. **FRED API потребує безкоштовного ключа** — прийнятно зберігати в конфігу, чи лише World Bank/НБУ?
4. **Драйвер SQLite**: `better-sqlite3` (нативна збірка під Electron на 3 ОС) vs вбудований `node:sqlite`. Рішення в CONTRACT-03.
5. **Транспорт MCP** (stdio vs локальний HTTP) — за результатами SPIKE-02; якщо `agy` підтримує лише один.
6. **Codex**: який ACP-адаптер і чи це обовʼязково для v1 (зараз M2, AGENT-08).
7. **Банк карток повторення**: коли агент їх генерує без фонових викликів — у кінці уроку, на старті щоденної сесії, чи обидва?
8. **Звірка термінів автосубтитрів**: лише локальний fuzzy-match зі слайдами, чи допускається агент за явною дією?
9. **Каталог кривих і серій** для макроекономіки: які криві (AD/AS, IS-LM, Phillips…) і показники/країни потрібні першими.
10. **Силабус**: де він береться — окремий файл з Moodle, автоматичне визначення, чи студент вказує вручну?
11. **Гранулярність побудови графа/плану**: весь курс за раз (ризик ліміту) чи потемно.
12. **Курс без дат іспитів у Moodle**: чи потрібен ручний ввід дат для режиму іспиту і привʼязки плану.
13. **Mermaid**: рендерити як SVG-зображення (простіше) чи конвертувати в елементи дошки (можна анотувати частини).
14. **Пет**: хто затверджує концепт/імʼя/стиль; кількість стадій росту.
15. **Хоткеї за замовчуванням** («Перевір», підказка).
16. **Тестове залізо**: які планшети і чи є доступ до Windows/macOS для QA-05.
