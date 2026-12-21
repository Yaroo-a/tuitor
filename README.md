# ШІ-тютор

Десктопний ШІ-тютор: дошка з пером, чат, конспекти й повторення в одному місці; «мозок» — твоя підписка через офіційний CLI агента. Що будуємо — `docs/SPEC.md`. Як будуємо — `docs/TASKS.md` і `CLAUDE.md`.

Продуктовий код пишуть агенти Claude Code. Каркас монорепо (ARCH-01): pnpm workspaces, TypeScript project references, ESLint + Prettier, Vitest, electron-vite. Рішення щодо інструментів — `docs/adr/0003-monorepo-tooling.md`.

## Команди

Потрібні Node ≥ 22.12 і pnpm (версія з поля `packageManager`; зручно через `corepack` або `mise`).

```bash
pnpm install          # залежності всіх пакетів
pnpm -r typecheck     # tsc -b у кожному пакеті
pnpm -r lint          # ESLint (спільний eslint.config.mjs)
pnpm -r test          # Vitest
pnpm dev              # Electron-застосунок у dev-режимі (apps/desktop)
pnpm format           # Prettier
```

Пакети: `apps/desktop` (Electron: main / preload / renderer) і `packages/*` (`@tutor/<name>`), розкладка — розділ 2 `docs/TASKS.md`.

## Що де лежить

| Шлях | Що це |
|---|---|
| `CLAUDE.md` | Правила для всіх агентів: ролі, цикл задачі, правила продукту, DoD |
| `.claude/agents/` | 7 сабагентів: tutor-architect (роль architect), board-engine, agent-bridge, data-ingest, learning-engine, ui-pet, qa |
| `.claude/commands/` | Команди оркестратора: `/next`, `/run`, `/review`, `/status`, `/ask` |
| `.claude/settings.json` | Дозволи (git, pnpm, gh) і хук, що не пускає секрети в репо |
| `.claude/ownership.json` | Які папки належать якій ролі |
| `docs/SPEC.md` | Специфікація v1 |
| `docs/TASKS.md` | 79 задач: ролі, мілстоуни M0–M4, залежності, критерії |
| `docs/STATUS.md` | Поточний стан задач (генерується скриптом) |
| `docs/QUESTIONS.md` | 16 відкритих питань з рекомендаціями — твої рішення |
| `scripts/tasks.mjs` | Трекер: `ready`, `show`, `set`, `summary` |
| `scripts/check-ownership.mjs` | Перевірка, що гілка задачі змінює лише файли своєї ролі |
| `.github/` | CI (власність, хардкод, збірка на 3 ОС після ARCH-01) і шаблон PR |

## Перший запуск

Потрібні Node 22+, git, [gh](https://cli.github.com/) (залогінений), pnpm і Claude Code.

```bash
cd tutor
git init -b main && git add -A && git commit -m "Agent workflow bootstrap"
gh repo create tutor --private --source . --push   # або свій remote
claude
```

У Claude Code:

1. `/status` — переконайся, що все читається.
2. Пройдись по `docs/QUESTIONS.md` і заповни **Рішення** хоча б для 2, 4 і 16. Решту можна пізніше: агенти візьмуть рекомендації як тимчасові дефолти.
3. `/next` → `/run ARCH-01`. Після мерджу ARCH-01 — `/next` покаже першу паралельну хвилю (спайки й контракти).

## Цикл роботи

```
/next              → що можна запускати паралельно
/run ID [ID ...]   → сабагенти працюють в окремих worktree і відкривають PR
/review ID         → architect (+ qa) ревʼюють PR за DoD
мердж (ти)         → оркестратор ставить done → /next
```

Мерджиш ти. Гейти мілстоунів (QA-02, QA-03, QA-04, QA-05) — завжди ти після ручної перевірки.

## Дві речі, які варто перевірити найпершими

- **SPIKE-02:** чи пускає `agy acp` твій університетський акаунт.
- **SPIKE-01:** чи доходить тиск пера в Electron на Hyprland/Wayland.

Обидва спайки йдуть у першій хвилі після ARCH-01. Якщо хоч один червоний, оркестратор зупиниться і запропонує варіанти.
