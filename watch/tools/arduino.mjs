// Runs arduino-cli with this project's own ESP32 package, in watch/.arduino. The Arduino IDE keeps
// its packages elsewhere, so updating one there never changes how the watch is built.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const home = join(dirname(fileURLToPath(import.meta.url)), '..', '.arduino');
const config = join(home, 'arduino-cli.yaml');
const cli =
  process.env.ARDUINO_CLI ??
  join(process.env.LOCALAPPDATA ?? '', 'Programs/Arduino IDE/resources/app/lib/backend/resources/arduino-cli.exe');

/** Ends the program with arduino-cli's exit code when it fails. Returns its output with `capture`. */
export function arduino(args, { capture = false } = {}) {
  mkdirSync(home, { recursive: true });
  const folder = (name) => JSON.stringify(join(home, name));
  writeFileSync(
    config,
    `board_manager:
  additional_urls:
    - https://espressif.github.io/arduino-esp32/package_esp32_index.json
directories:
  data: ${folder('data')}
  downloads: ${folder('downloads')}
  user: ${folder('user')}
`,
  );
  const result = spawnSync(cli, ['--config-file', config, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
  });
  if (result.error) console.error(result.error.message);
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout ?? '';
}
