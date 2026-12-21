---
description: Ревʼю PR задачі архітектором (і qa, якщо змінено флоу) за DoD
argument-hint: <ID>
---
Ти — оркестратор. Задача: $ARGUMENTS

1. Знайди PR: `gh pr list --head "task/$ARGUMENTS" --json number,title,url` (або з примітки в `docs/STATUS.md`).
2. Запусти сабагента `tutor-architect` (роль `architect`) у режимі ревʼю: номер PR, ID задачі, критерії з `node scripts/tasks.mjs show <ID>`, чекліст DoD з `CLAUDE.md`. Він не змінює код, а пише `gh pr review` з APPROVE або REQUEST_CHANGES.
3. Якщо PR змінює користувацький флоу (UI, урок, перевірка, синк) — паралельно запусти `qa` у режимі ревʼю.
4. Перевір CI: `gh pr checks <N>`.
5. Підсумок людині: вердикти, червоні перевірки, список правок. Якщо є правки — запропонуй повторний `/run` того ж ID у тій самій гілці. Якщо все зелене — спитай людину, чи мерджити (`gh pr merge <N> --squash --delete-branch`), і після мерджу виконай `node scripts/tasks.mjs set <ID> done "PR #N"`.
Гейти мілстоунів (QA-02, QA-03, QA-04, QA-05) мерджить лише людина.
