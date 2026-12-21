# spikes/acp — SPIKE-02

ACP-клієнт (`@agentclientprotocol/sdk`) запускає `agy acp`, передає в `session/new` наш
MCP-сервер з одним інструментом `report_image`, надсилає prompt з картинкою і пише весь
JSON-RPC-трафік на диск. Висновки — `docs/adr/0002-acp.md`.

Не входить у pnpm workspace; залежності лише тут.

```bash
cd spikes/acp
pnpm install --ignore-workspace
node mcp-selftest.ts                    # офлайн: MCP stdio + HTTP, без агента і моделі
node roundtrip.ts --init-only           # initialize + session/new, БЕЗ виклику моделі
node roundtrip.ts                       # @live: 1 короткий prompt з PNG 32x32, MCP по stdio
node roundtrip.ts --transport http      # @live: те саме, MCP по HTTP 127.0.0.1:<random> + Bearer
node roundtrip.ts --deny                # @live: відмова в permission на наш інструмент
../../node_modules/.bin/tsc -p .        # typecheck (після `pnpm i` у корені)
```

Опції: `--command "agy acp ..."` або `SPIKE_ACP_COMMAND` (команда агента не захардкоджена),
`--thought low|medium|high|xhigh|""` (рівень міркувань, типово `low`), `--no-image`,
`--timeout <s>` (після нього — `session/cancel`).

Артефакти прогону — `out/<run>/` (у `.gitignore`):
`wire.jsonl` (усі повідомлення ACP в обидва боки; base64 картинки і токен HTTP вирізані),
`calls.jsonl` (що реально отримав наш MCP-процес), `summary.json`.

Вимога: `agy` уже авторизований (див. ADR, розділи «Авторизація» і «Окремий профіль тютора»).

## Окремий профіль тютора (особистий акаунт)

Профіль `~/.gemini/tutor-profile`: без глобальних MCP/скілів/правил користувача, токен у файлі
профілю, а не в спільному keyring — типовий акаунт `agy`/Antigravity IDE не змінюється.

Університетський (Workspace) акаунт не підходить: в організації вимкнено Google Cloud Platform,
вхід у `agy` обривається сторінкою «Ви не маєте доступу до сервісу Google Cloud Platform».
У профіль входимо особистим Google-акаунтом (Google AI Pro). Деталі — ADR 0002.

Вхід (один раз, інтерактивно, у своєму терміналі):

```bash
AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true agy acp --login \
  --gemini-dir "$HOME/.gemini/tutor-profile" --app-data-dir antigravity-cli
```

Прогін під цим профілем:

```bash
export SPIKE_ACP_COMMAND="env AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true agy acp --gemini-dir $HOME/.gemini/tutor-profile --app-data-dir antigravity-cli"
node roundtrip.ts --init-only   # без входу: session/new -> -32000 Authentication required
node roundtrip.ts               # @live, 1 prompt
```
