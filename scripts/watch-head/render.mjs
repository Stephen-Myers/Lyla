// Turns a .vrm model into the watch's pictures of her head, and copies them to the watch with --port.
//   npm run watch:head -- --model <file.vrm> [--zoom 100] [--up 0] [--port COM3]
// --zoom above 100 brings her closer; --up moves her up by that many centimetres.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const watch = join(here, '../../watch');
const work = join(watch, '.build/head-render');
const HEAD_AT = '0xA10000'; // the "head" row in partitions.csv
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

let args;
try {
  const options = { model: { type: 'string' }, zoom: { type: 'string' }, up: { type: 'string' }, port: { type: 'string' } };
  args = parseArgs({ options }).values;
} catch (error) {
  fail(error.message);
}
const { model, port } = args;
const zoom = Number(args.zoom ?? 100);
const up = Number(args.up ?? 0);
if (!model) fail('Usage: npm run watch:head -- --model <file.vrm> [--zoom 100] [--up 0] [--port COM3]');
if (!existsSync(model)) fail(`There is no file at ${model}`);
if (!(zoom >= 30 && zoom <= 250)) fail('--zoom goes from 30 to 250');
if (!(up >= -50 && up <= 50)) fail('--up goes from -50 to 50');

const began = Date.now();
mkdirSync(work, { recursive: true });
await build({
  entryPoints: [join(here, 'page.ts')],
  bundle: true,
  platform: 'node',
  mainFields: ['module', 'main'],
  format: 'iife',
  external: ['electron'],
  outfile: join(work, 'page.js'),
  logLevel: 'warning',
});
writeFileSync(join(work, 'page.html'), '<!doctype html><script src="page.js"></script>');

const pack = join(watch, '.build/head.lyh');
const job = { model: resolve(model), zoom, up, pack, preview: join(watch, '.build/head-preview.png') };
const env = { ...process.env, WATCH_HEAD_JOB: JSON.stringify(job), ELECTRON_DISABLE_SECURITY_WARNINGS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const electron = createRequire(import.meta.url)('electron');
const drawn = spawnSync(electron, [join(here, 'main.cjs')], { env, stdio: ['ignore', 'inherit', 'inherit'] });
if (drawn.status !== 0) process.exit(1);
console.log(`Preview: ${job.preview}\nTook ${Math.round((Date.now() - began) / 1000)} s`);

if (port) {
  const tools = join(watch, '.arduino/data/packages/esp32/tools/esptool_py');
  if (!existsSync(tools)) fail('Run "npm run watch:setup" first.');
  const esptool = join(tools, readdirSync(tools)[0], 'esptool.exe');
  const flags = ['--chip', 'esp32s3', '--port', port, '--baud', '921600', 'write-flash', HEAD_AT, pack];
  process.exit(spawnSync(esptool, flags, { stdio: 'inherit' }).status ?? 1);
}
