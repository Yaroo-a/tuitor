#!/usr/bin/env node
// PreToolUse-хук: не дає записати секрети (сесії Moodle, cookies, .env) і реальні облікові дані в репозиторій.
// Exit 2 = заблокувати дію, stderr бачить агент.
let raw = '';
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('end', () => {
  let input = {};
  try { input = JSON.parse(raw); } catch { process.exit(0); }
  const ti = input.tool_input ?? {};
  const path = String(ti.file_path ?? '');
  const content = String(ti.content ?? ti.new_string ?? '') + (ti.edits ?? []).map((e) => e.new_string ?? '').join('\n');
  if (/(^|\/)\.env(\.|$)|storageState[^/]*\.json$|cookies[^/]*\.json$/i.test(path)) {
    console.error(`Заблоковано: ${path} схожий на файл із секретами (сесія Moodle, cookies, .env). Такі файли живуть у userData застосунку, не в репозиторії.`);
    process.exit(2);
  }
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|"password"\s*:\s*"[^"]+"|MoodleSession=[A-Za-z0-9]{10,}/.test(content)) {
    console.error('Заблоковано: у вмісті схоже на секрет (пароль, ключ або cookie Moodle). Використай конфіг/фікстуру без реальних даних.');
    process.exit(2);
  }
  process.exit(0);
});
