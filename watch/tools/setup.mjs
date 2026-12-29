// Fetches Waveshare's Arduino libraries at one pinned commit, and the ESP32 package.
// Safe to run again.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arduino } from './arduino.mjs';

const COMMIT = 'b69801e9f059a4ee1a7b7871e56bd6b99ebfe4fe';
const REPO = 'https://github.com/waveshareteam/ESP32-S3-Touch-AMOLED-2.06.git';
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '.waveshare');
const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

if (!existsSync(join(dir, '.git'))) {
  execFileSync('git', ['clone', '--filter=blob:none', '--no-checkout', '--sparse', REPO, dir], { stdio: 'inherit' });
}
const conf = join(dir, 'examples/arduino/libraries/lv_conf.h');
if (!existsSync(conf) || git('rev-parse', 'HEAD') !== COMMIT) {
  git('sparse-checkout', 'set', 'examples/arduino/libraries', 'examples/arduino/examples/08_ES8311');
  git('checkout', '--force', '--detach', COMMIT);
}

// LVGL's own examples and demos only slow the build down. The chip's own memory copying is much faster
// than LVGL's.
const before = readFileSync(conf, 'utf8');
if (!/#define LV_BUILD_EXAMPLES\s+\d/.test(before)) throw new Error('lv_conf.h has no LV_BUILD_EXAMPLES; did the libraries change?');
const after = before
  .replace(/(#define LV_BUILD_EXAMPLES\s+)\d/, '$10')
  .replace(/(#define LV_USE_DEMO_\w+\s+)\d/g, '$10')
  .replace(/(#define LV_USE_STDLIB_STRING\s+)\w+/, '$1LV_STDLIB_CLIB');
if (after !== before) writeFileSync(conf, after);
// Arduino scans every library source again whenever the program gains a file, which takes minutes.
// These are drivers and decoders for other hardware, or switched off in lv_conf.h. To get one back,
// take it off this list, delete watch/.waveshare and run setup again.
const UNUSED = [
  ['Arduino_GFX/src/display', 'Arduino_CO5300.cpp'],
  ['Arduino_GFX/src/databus', 'Arduino_ESP32QSPI.cpp'],
  ...['bosch', 'touch'].map((d) => [`SensorLib/src/${d}`]),
  ...['demos', 'drivers', 'draw/sw/arm2d'].map((d) => [`lvgl/src/${d}`]),
  ...['dma2d', 'nema_gfx', 'nxp', 'opengles', 'renesas', 'sdl', 'vg_lite'].map((d) => [`lvgl/src/draw/${d}`]),
  ...readdirSync(join(dir, 'examples/arduino/libraries/lvgl/src/libs'))
    .filter((d) => d !== 'bin_decoder')
    .map((d) => [`lvgl/src/libs/${d}`]),
];
let removed = 0;
for (const [folder, keep] of UNUSED) {
  const path = join(dir, 'examples/arduino/libraries', folder);
  if (!existsSync(path)) continue;
  for (const file of readdirSync(path, { recursive: true })) {
    if (!/\.(c|cpp)$/.test(file) || file === keep) continue;
    rmSync(join(path, file));
    removed++;
  }
}
if (removed) console.log(`Removed ${removed} unused library sources`);
console.log(`Waveshare libraries ready at ${COMMIT.slice(0, 7)}`);

const CORE = 'esp32:esp32@3.3.11';
const installed = JSON.parse(arduino(['core', 'list', '--json'], { capture: true })).platforms ?? [];
if (!installed.some((p) => `${p.id}@${p.installed_version}` === CORE)) {
  arduino(['core', 'update-index']);
  arduino(['core', 'install', CORE]);
  // About 4 GB of installers that are no longer needed.
  rmSync(join(dir, '../.arduino/downloads'), { recursive: true, force: true });
}
console.log(`${CORE} ready`);
