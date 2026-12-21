#!/usr/bin/env node
// Перевіряє, що гілка task/<ID>-<slug> змінює лише файли ролі-власника задачі.
//   node scripts/check-ownership.mjs [base]      (base за замовчуванням origin/main)
// Гілки не task/* (наприклад, orchestrator/*) не перевіряються, крім orchestratorOnly-файлів.
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseTasks } from './tasks.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const own = JSON.parse(readFileSync(join(root, '.claude/ownership.json'), 'utf8'));
const base = process.argv[2] ?? 'origin/main';
const sh = (c) => execSync(c, { cwd: root, encoding: 'utf8' }).trim();

const branch = process.env.GITHUB_HEAD_REF || sh('git rev-parse --abbrev-ref HEAD');
const files = sh(`git diff --name-only ${base}...HEAD`).split('\n').filter(Boolean);
const m = branch.match(/^task\/([A-Z]+-\d+)/);

if (!m) {
  const touched = files.filter((f) => own.orchestratorOnly.includes(f));
  console.log(`Гілка ${branch}: не задача, перевірку власності пропущено.${touched.length ? ` Змінено файли оркестратора: ${touched.join(', ')}` : ''}`);
  process.exit(0);
}

const task = parseTasks().find((t) => t.id === m[1]);
if (!task) { console.error(`Задачу ${m[1]} не знайдено в docs/TASKS.md`); process.exit(1); }

const scope = own.taskScopes?.[task.id] ?? [];
const allowed = [...(own.roles[task.role] ?? []), ...own.shared, ...scope];
const bad = files.filter((f) => own.orchestratorOnly.includes(f) || !allowed.some((p) => f.startsWith(p)));
if (bad.length) {
  console.error(`✗ ${task.id} (роль ${task.role}) змінює файли поза своєю зоною:\n  ${bad.join('\n  ')}\nЗміни в чужій зоні — окремою задачею власника; контракти — PR architect з міткою contract-change.`);
  process.exit(1);
}
console.log(`✓ ${task.id} (роль ${task.role}): ${files.length} файлів, усі в зоні.`);
