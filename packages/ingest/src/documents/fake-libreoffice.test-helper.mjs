// Stands in for `soffice` in tests: `node <this> <mode> <pdf to "convert" to> <log> ...soffice args`.
import { spawn } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [mode, pdf, log, ...args] = process.argv.slice(2);
const input = args.at(-1);
const profile = args.find((a) => a.startsWith('-env:UserInstallation=')).split('=')[1];

writeFileSync(
  log,
  JSON.stringify({
    args,
    input: readFileSync(input).toString('base64'),
    settings: readFileSync(
      join(fileURLToPath(profile), 'user', 'registrymodifications.xcu'),
      'utf8',
    ),
    hasSecret: 'TUTOR_TEST_SECRET' in process.env,
  }),
);

if (mode === 'ok') copyFileSync(pdf, join(args[args.indexOf('--outdir') + 1], 'input.pdf'));
if (mode === 'error') process.exit(1);
if (mode === 'hang') {
  // `soffice` forks: the grandchild must die with the timeout too.
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
  });
  writeFileSync(`${log}.pid`, String(child.pid));
  setInterval(() => {}, 1000);
}
