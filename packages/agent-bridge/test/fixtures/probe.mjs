// Preload for the testkit fake agent (`NODE_OPTIONS=--import`), for the few things a scenario
// cannot express. Reports to the file named by TUTOR_PROBE_FILE.
//  - TUTOR_PROBE_GRANDCHILD: start a helper that ignores SIGTERM (like a CLI helper of a real
//    agent), so a test can check that the whole process tree is gone.
//  - TUTOR_PROBE_NO_DEFAULT_MODE: offer no `default` session mode.
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';

// Children (the grandchild, MCP servers) must not load this file again.
delete process.env.NODE_OPTIONS;

const record = (entry) =>
  appendFileSync(process.env.TUTOR_PROBE_FILE, `${JSON.stringify(entry)}\n`);

record({ event: 'probe', argv0: process.argv0 });

if (process.env.TUTOR_PROBE_GRANDCHILD) {
  const helper = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
    { stdio: 'ignore' },
  );
  record({ event: 'pids', agent: process.pid, grandchild: helper.pid });
}

if (process.env.TUTOR_PROBE_NO_DEFAULT_MODE) {
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => {
    const text = Buffer.from(chunk).toString('utf8');
    if (!text.includes('"availableModes"')) return write(chunk, ...rest);
    const message = JSON.parse(text);
    const modes = message.result.modes;
    modes.currentModeId = 'auto';
    modes.availableModes = modes.availableModes.filter((mode) => mode.id === 'auto');
    return write(`${JSON.stringify(message)}\n`, ...rest);
  };
}
