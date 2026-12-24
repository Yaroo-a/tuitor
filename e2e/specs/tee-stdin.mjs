// Runs an agent command and writes everything the app sends to it into a file. The log of the fake
// agent keeps only the size of an image; this file has the image itself.
//
//   node tee-stdin.mjs <file> <command> [args...]
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const [file, command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
process.stdin.on('data', (chunk) => {
  appendFileSync(file, chunk);
  child.stdin.write(chunk);
});
process.stdin.on('end', () => child.stdin.end());
child.stdin.on('error', () => undefined);
child.on('exit', (code) => process.exit(code ?? 1));
