// Compiles and runs the watch's PC tests: one program per tests/*_test.cpp.
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const watch = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = join(watch, 'lyla_watch/src/core');
const out = join(watch, '.build/tests');
mkdirSync(out, { recursive: true });

const files = (dir, end) => readdirSync(dir).filter((f) => f.endsWith(end)).map((f) => join(dir, f));
const sources = files(core, '.cpp');
const tests = files(join(watch, 'tests'), '_test.cpp');

const run = (cmd, args) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args);
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.stderr.on('data', (d) => (text += d));
    child.on('error', (e) => resolve({ ok: false, text: e.message }));
    child.on('close', (code) => resolve({ ok: code === 0, text }));
  });

let failed = tests.length === 0;
async function runTest(test) {
  const name = test.split(/[\\/]/).pop().replace('.cpp', '');
  const exe = join(out, `${name}.exe`);
  const zig = ['run', '--no-project', '--with', 'ziglang==0.17.1', 'python', '-m', 'ziglang', 'c++'];
  const flags = ['-std=c++17', '-Wall', '-Wextra', '-Werror', `-I${core}`, `-I${join(watch, 'tests')}`, `-DFIXTURES="${join(watch, 'tests/fixtures').replaceAll('\\', '/')}"`];
  let result = await run('uv', [...zig, ...flags, test, ...sources, '-o', exe]);
  if (result.ok) result = await run(exe, []);
  console.log(`${result.ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!result.ok) {
    failed = true;
    console.log(result.text.trim());
  }
}

const queue = [...tests];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let test; (test = queue.shift()); ) await runTest(test);
  }),
);
process.exit(failed ? 1 : 0);
