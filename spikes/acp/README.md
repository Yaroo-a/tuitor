# spikes/acp — SPIKE-02, SPIKE-03

ACP-клієнт (`@agentclientprotocol/sdk`) запускає агента (`agy acp`, Claude Code через
`@agentclientprotocol/claude-agent-acp`, Codex через `@agentclientprotocol/codex-acp`), передає в
`session/new` наш MCP-сервер з одним інструментом `report_image`, надсилає prompt з картинкою і
пише весь JSON-RPC-трафік на диск. Висновки — `docs/adr/0002-acp.md`.

Не входить у pnpm workspace; залежності лише тут (адаптери — точні версії).

```bash
cd spikes/acp
pnpm install --ignore-workspace
node mcp-selftest.ts                    # офлайн: MCP stdio + HTTP, без агента і моделі
node policy-selftest.ts                 # офлайн: permission за ідентичністю, структура провайдера, env
node roundtrip.ts --provider claude --init-only            # initialize + session/new, БЕЗ моделі
node roundtrip.ts --provider claude --isolate              # @live: 1 prompt з PNG 32x32
node roundtrip.ts --provider codex --init-only             # smoke Codex без моделі
node roundtrip.ts --provider agy --isolate                 # @live: agy у профілі тютора
node roundtrip.ts --transport http                         # @live: MCP по HTTP 127.0.0.1:<random> + Bearer
node roundtrip.ts --deny                                   # @live: відмова в permission на наш інструмент
node roundtrip.ts --agent-json "{\"command\":\"$(which node)\",\"args\":[\"$PWD/hang-agent.ts\"]}" \
  --timeout 2 --cancel-grace 1                             # ланцюжок таймауту на фейковому агенті
../../node_modules/.bin/tsc -p .        # typecheck (після `pnpm i` у корені)
```

## Опції

- Агент — **структура** `{command, args, env}`, не рядок: `--agent-json '<JSON>'` або
  `SPIKE_ACP_AGENT='<JSON>'`, інакше пресет `--provider agy|claude|codex` (`providers.ts`).
  Пресети `claude`/`codex` запускають адаптер із `node_modules` поточним Node.
- `--isolate` — без глобальних налаштувань користувача: `agy` → профіль `--gemini-dir`
  (`SPIKE_AGY_PROFILE`, типово `~/.gemini/tutor-profile`); `claude` →
  `_meta.claudeCode.options` (`settingSources: []`, `strictMcpConfig`, `tools: []`, `skills: []`,
  `persistSession: false`); для `codex` не реалізовано (окремий `CODEX_HOME`, див. ADR).
- `--effort low|""` — найдешевший рівень міркувань провайдера (`thought_level` / `effort` /
  `reasoning_effort`), лише якщо агент має таку config option; `""` — не чіпати.
- `--timeout <s>` (типово 180) → `session/cancel` → `--cancel-grace <s>` (типово 10) → SIGTERM →
  3 с → SIGKILL.
- `--no-image`, `--init-only`, `--deny`, `--transport stdio|http`.

Агент отримує лише allowlist змінних середовища (`PATH`, `HOME`, `LANG`, `XDG_*`, …) плюс `env`
провайдера — не все наше оточення (усередині іншого агента воно містить `ANTHROPIC_BASE_URL`,
`CLAUDE_CODE_*` тощо).

Режим сесії: якщо агент стартує не в `default` (Claude — в `auto`), скрипт перемикає на `default`
через `session/set_mode`, інакше permission-політика клієнта не спрацює.

Артефакти прогону — `out/<run>/` (у `.gitignore`):
`wire.jsonl` (усі повідомлення ACP в обидва боки; base64 картинки, токен HTTP, e-mail і домашній
шлях вирізані), `calls.jsonl` (що реально отримав наш MCP-процес), `summary.json`.

## Авторизація (робить людина, один раз, у своєму терміналі)

- `agy`, профіль тютора — див. ADR 0002, «Окремий профіль тютора»:
  `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true agy acp --login --gemini-dir "$HOME/.gemini/tutor-profile" --app-data-dir antigravity-cli`
- Claude Code — звичайний вхід `claude` (`/login`); адаптер бере облікові дані з `~/.claude`
  (або `CLAUDE_CONFIG_DIR`).
- Codex — `codex login` (ChatGPT); адаптер бере облікові дані з `~/.codex` (або `CODEX_HOME`).
