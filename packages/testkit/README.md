# @tutor/testkit

Тест-кіт ШІ-тютора (роль `qa`): фейковий ACP-агент, що програє **JSON-сценарій**; лог усіх prompt для асертів;
in-memory `AgentSession` для юніт-тестів; мок MCP-сервера; запуск Electron-застосунку для e2e.
Жодної моделі й мережі: усе детерміноване.

## Сценарій пишеться як дані

Файл `*.json`, валідується zod-схемою (`src/scenario.ts`, експорт `Scenario`). Приклад
(`scenarios/lesson-basic.json`):

```json
{
  "identity": "agy",
  "turns": [
    {
      "when": { "contains": ["Поясни"], "image": false },
      "steps": [
        { "do": "think", "text": "Plan the explanation." },
        { "do": "say", "text": "Спершу малюю крок 1. ", "chunks": 2 },
        {
          "do": "tool",
          "server": "tutor",
          "name": "board_add_text",
          "input": { "frameId": "f1", "element": { "text": "Попит зростає" } }
        },
        { "do": "usage", "used": 3700, "size": 1000000 },
        { "do": "say", "text": "Готово." }
      ]
    }
  ]
}
```

`turns` споживаються по одному на кожен `session/prompt` (перший prompt — `turns[0]` і так далі). Якщо prompt не
збігається з `when`, відповідь — помилка `-32099`, а запис потрапляє в лог (`turn_mismatch`). Якщо ходи скінчились,
агент відповідає `end_turn` і пише `no_turn`.

### Кроки (`do`)

| `do`    | Поля                                                                            | Що робить                                                                                                               |
| ------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `say`   | `text`, `chunks`                                                                | `agent_message_chunk` (одним або кількома шматками)                                                                     |
| `think` | `text`                                                                          | `agent_thought_chunk`                                                                                                   |
| `wait`  | `ms`                                                                            | затримка (переривається `session/cancel`)                                                                               |
| `tool`  | `server` (=`tutor`), `name`, `input`, `permission`, `call`, `output`, `foreign` | виклик інструмента: `tool_call` → запит дозволу → **реальний** виклик MCP-сервера із `session/new` → `tool_call_update` |
| `usage` | `used`, `size`                                                                  | `usage_update`                                                                                                          |
| `title` | `title`                                                                         | `session_info_update`                                                                                                   |
| `quota` | `pools`                                                                         | `quota/status_update` (Claude надсилає без запиту)                                                                      |
| `end`   | `stopReason`                                                                    | закінчує хід (`end_turn` за замовчуванням у кінці)                                                                      |
| `fail`  | `code`, `message`, `data`                                                       | `session/prompt` завершується JSON-RPC помилкою (`-32000` авторизація, `-32603` ліміт)                                  |
| `hang`  | `ignoreCancel`, `ignoreSigterm`                                                 | ніколи не відповідає; `session/cancel` за замовчуванням завершує хід                                                    |
| `crash` | `exitCode`                                                                      | процес агента вмирає                                                                                                    |

`tool`: `permission: false` — без запиту дозволу; `call: "emulate"` — лише події, без MCP (потрібен `output`);
Значення `{ "$from": "board_add_frame.id" }` в `input` замінюється на поле останнього результату цього інструмента
(id елементів дошки видає застосунок); невідоме посилання — невдалий виклик.
`foreign: true` — чужий інструмент, чия назва в заголовку підробляє нашу (дозвіл має бути відхилений).
Відхилений дозвіл дає `tool_call_update` зі статусом `failed`, MCP не викликається.

### Сесія (`session`)

`hangOnInitialize`, `imagePrompts` (=true), `newError { code, message, data, times }` (збій `session/new`, `times` разів
або завжди), `startMode` (`default` | `auto` | `plan` | `null` — без режимів), `modes` (які режими агент пропонує;
`["auto"]` — переключити на `default` неможливо), `grandchild` (помічник, що ігнорує SIGTERM; його pid у лозі
`grandchild`), `quotaOnStart`. Кожен успішний `session/new` отримує новий `sessionId` (`fake-session-1`, `-2`, …), також
у новому процесі того самого сценарію; ходи (`turns`) у новому процесі починаються спочатку. `identity`: `agy` або `claude`
(формат ідентичності інструмента: `mcp(server/tool)` у заголовку чи `_meta.claudeCode.toolName`).

Готові приклади: `scenarios/` (`lesson-basic`, `rate-limit`, `auth-required`, `hang-then-cancel`, `crash`,
`foreign-tool`, `claude-auto`, `grandchild`).

## Використання

### Агент як процес (інтеграційні тести, e2e)

```ts
import { createFakeAgent, loggedPrompts, loggedImageCount } from '@tutor/testkit';

const agent = createFakeAgent({ turns: [{ steps: [{ do: 'say', text: 'Привіт' }] }] });
// agent.command = { command, args } — кладеться в providers.<id>.command конфігу застосунку
// ... запустити провайдера/застосунок ...
loggedPrompts(agent.log()); // [{ turn, text, images, blocks }]
loggedImageCount(agent.log()); // правило продукту: до моделі лише фрейм відповіді
agent.cleanup();
```

Лог (`agent.log()`) містить: `initialize`, `session/new` (імена MCP-серверів), кожен `prompt` (текст, кількість
зображень; самі зображення не пишуться), `permission`, `mcp_call`, `cancel`, `set_mode`, `turn_mismatch`, `no_turn`.
Шлях до файлу логу передається аргументом (`--record`), бо застосунок фільтрує оточення агента.

Агент — звичайний Node-процес: `node src/fake-agent.ts --scenario <file.json> [--record <log.jsonl>]`
(Node >= 22.18 виконує TypeScript без прапорців; у файлах агента лише стирані типи і імпорти з `.ts`).

### MCP-мок

`mockMcpServerConfig({ tools: ['board_add_text'], recordFile })` — stdio-сервер, що відповідає `{ ok: true, echo }` на
будь-який вхід і дописує виклики у файл (`readMockMcpCalls`). Подається агенту як звичайний `mcpServers[]`.

### In-memory сесія (юніт-тести інших пакетів)

```ts
import { fakeSession } from '@tutor/testkit';

const session = fakeSession(scenario, { onTool: (call) => report(call) });
await session.prompt([{ type: 'text', text: 'Поясни' }]);
session.promptTexts; // що отримала модель
session.imageCount; // зображень у prompt
session.events; // емітовані AgentSessionEvent (валідні за контрактом)
```

Той самий JSON-сценарій, що й для процесу. Prompt поза сценарієм (`when`) або понад ходи → `FakeSessionError`.

### e2e (Playwright-Electron)

`@tutor/testkit/electron` → `launchTutorApp({ scenario, config })`: збирає (за потреби) і запускає `apps/desktop` з
тимчасовим `userData`, у `config.json` підставляє фейк-агента як `providers.antigravity`, повертає
`{ app, page, agent, close }`. Specs: `e2e/specs/*.e2e.ts`. Запуск: `pnpm --filter @tutor/testkit e2e`
(або `pnpm e2e` після додавання скрипта в корінь, див. PR).

Без видимих вікон: Linux — `--ozone-platform=headless --disable-gpu`; у CI під xvfb `TUTOR_E2E_OZONE=x11`
`TUTOR_E2E_NO_SANDBOX=1`. Змінні: `TUTOR_E2E_NO_BUILD=1` (пропустити збірку, якщо `out/` вже є).
Playwright-браузери не потрібні: використовується Electron із репо (`node apps/desktop/node_modules/electron/install.js`
один раз, бо pnpm не запускає postinstall).
