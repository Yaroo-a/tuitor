#!/usr/bin/env node
// Трекер задач без залежностей: читає docs/TASKS.md, веде docs/STATUS.md.
//   node scripts/tasks.mjs init            — створити STATUS.md (не перезаписує наявні статуси)
//   node scripts/tasks.mjs ready [--role r] — задачі, у яких усі залежності done
//   node scripts/tasks.mjs show <ID>        — повний опис задачі з TASKS.md
//   node scripts/tasks.mjs set <ID> <status> [note] — todo|in-progress|review|done|blocked
//   node scripts/tasks.mjs summary          — прогрес по мілстоунах і ролях
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TASKS = join(root, 'docs/TASKS.md');
const STATUS = join(root, 'docs/STATUS.md');
const STATUSES = ['todo', 'in-progress', 'review', 'done', 'blocked'];

function expandDeps(raw) {
  if (!raw || raw.trim() === '—' || raw.trim() === '-') return [];
  const out = [];
  for (const part of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    const range = part.match(/^([A-Z]+)-(\d+)\.\.(\d+)$/);
    if (range) {
      const [, p, a, b] = range;
      for (let i = Number(a); i <= Number(b); i++) out.push(`${p}-${String(i).padStart(a.length, '0')}`);
    } else if (/^[A-Z]+-\d+$/.test(part)) out.push(part);
  }
  return out;
}

export function parseTasks(text = readFileSync(TASKS, 'utf8')) {
  const lines = text.split('\n');
  const tasks = [];
  const re = /^\*\*([A-Z]+-\d+) · (.+?)\*\* — ([a-z-]+) · (M\d) · ([SML]) · (.*)$/;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (!m) continue;
    const [, id, title, role, milestone, size, deps] = m;
    const body = [];
    for (let j = i + 1; j < lines.length && !re.test(lines[j]) && !/^#{2,3} /.test(lines[j]) && !/^\*\*Разом/.test(lines[j]); j++) body.push(lines[j]);
    tasks.push({ id, title, role, milestone, size, deps: expandDeps(deps), body: body.join('\n').trim() });
  }
  return tasks;
}

function readStatus() {
  const map = new Map();
  if (!existsSync(STATUS)) return map;
  for (const line of readFileSync(STATUS, 'utf8').split('\n')) {
    const c = line.split('|').map((s) => s.trim());
    if (c.length > 8 && /^[A-Z]+-\d+$/.test(c[1])) map.set(c[1], { status: c[7], note: c[8] });
  }
  return map;
}

function writeStatus(tasks, st) {
  const rows = tasks.map((t) => {
    const s = st.get(t.id) ?? { status: 'todo', note: '' };
    return `| ${t.id} | ${t.title} | ${t.role} | ${t.milestone} | ${t.size} | ${t.deps.join(', ') || '—'} | ${s.status} | ${s.note || ''} |`;
  });
  const done = tasks.filter((t) => st.get(t.id)?.status === 'done').length;
  writeFileSync(
    STATUS,
    `# STATUS\n\nГенерується \`node scripts/tasks.mjs\`. Редагує лише оркестратор (головна сесія). Статуси: ${STATUSES.join(' · ')}.\n\nГотово: **${done} / ${tasks.length}**\n\n| ID | Назва | Роль | M | Розмір | Залежності | Статус | Примітка (гілка, PR, блокер) |\n|---|---|---|---|---|---|---|---|\n${rows.join('\n')}\n`,
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();

function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const tasks = parseTasks();
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const st = readStatus();
  const statusOf = (id) => st.get(id)?.status ?? 'todo';

  switch (cmd) {
    case 'init': {
      writeStatus(tasks, st);
      console.log(`STATUS.md: ${tasks.length} задач`);
      break;
    }
    case 'ready': {
      const roleIdx = args.indexOf('--role');
      const role = roleIdx >= 0 ? args[roleIdx + 1] : null;
      const busyRoles = new Set(tasks.filter((t) => statusOf(t.id) === 'in-progress').map((t) => t.role));
      const ready = tasks.filter(
        (t) => statusOf(t.id) === 'todo' && t.deps.every((d) => statusOf(d) === 'done') && (!role || t.role === role),
      );
      if (!ready.length) console.log('Немає готових задач.');
      for (const t of ready) console.log(`${t.id}\t${t.role}${busyRoles.has(t.role) ? ' (роль зайнята)' : ''}\t${t.milestone}\t${t.size}\t${t.title}`);
      const unknown = tasks.flatMap((t) => t.deps.filter((d) => !byId.has(d)).map((d) => `${t.id}→${d}`));
      if (unknown.length) console.error(`Увага, невідомі залежності: ${unknown.join(', ')}`);
      break;
    }
    case 'show': {
      const t = byId.get(args[0]);
      if (!t) { console.error(`Немає задачі ${args[0]}`); process.exit(1); }
      console.log(`${t.id} · ${t.title}\nРоль: ${t.role} · ${t.milestone} · ${t.size}\nЗалежності: ${t.deps.map((d) => `${d} [${statusOf(d)}]`).join(', ') || '—'}\nСтатус: ${statusOf(t.id)}\n\n${t.body}`);
      break;
    }
    case 'set': {
      const [id, status, ...note] = args;
      if (!byId.has(id) || !STATUSES.includes(status)) { console.error(`Використання: set <ID> <${STATUSES.join('|')}> [примітка]`); process.exit(1); }
      st.set(id, { status, note: note.join(' ').replaceAll('|', '/') || st.get(id)?.note || '' });
      writeStatus(tasks, st);
      console.log(`${id} → ${status}`);
      break;
    }
    case 'summary': {
      const group = (key) => {
        const g = {};
        for (const t of tasks) { g[t[key]] ??= { done: 0, all: 0 }; g[t[key]].all++; if (statusOf(t.id) === 'done') g[t[key]].done++; }
        return Object.entries(g).map(([k, v]) => `  ${k}: ${v.done}/${v.all}`).join('\n');
      };
      console.log(`Мілстоуни:\n${group('milestone')}\nРолі:\n${group('role')}`);
      const blocked = tasks.filter((t) => statusOf(t.id) === 'blocked');
      if (blocked.length) console.log(`Заблоковані: ${blocked.map((t) => `${t.id} (${st.get(t.id)?.note})`).join('; ')}`);
      break;
    }
    default:
      console.log('Команди: init | ready [--role r] | show <ID> | set <ID> <status> [note] | summary');
  }
}
