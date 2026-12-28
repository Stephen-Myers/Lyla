// Builds the watch program; with --port COMx it also puts it on the watch.
// --no-build puts the last build on the watch without compiling again.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const watch = join(dirname(fileURLToPath(import.meta.url)), '..');
const libraries = join(watch, '.waveshare/examples/arduino/libraries');
const output = join(watch, '.build/firmware');
const sketch = join(watch, 'lyla_watch');
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

if (!existsSync(libraries)) fail('Run "npm run watch:setup" first.');
const portAt = process.argv.indexOf('--port');
const port = portAt > 0 ? process.argv[portAt + 1] : null;
const noBuild = process.argv.includes('--no-build');
if ((portAt > 0 || noBuild) && !port) fail('Usage: npm run watch:flash -- --port COM3 [--no-build]');

const cli =
  process.env.ARDUINO_CLI ??
  join(process.env.LOCALAPPDATA ?? '', 'Programs/Arduino IDE/resources/app/lib/backend/resources/arduino-cli.exe');
const board = 'esp32:esp32:esp32s3:FlashSize=32M,PSRAM=opi,PartitionScheme=custom,CDCOnBoot=cdc,USBMode=hwcdc';
const APP_BYTES = 0x600000; // the "app" row in partitions.csv

function arduino(...args) {
  const result = spawnSync(cli, ['--config-file', join(homedir(), '.arduinoIDE/arduino-cli.yaml'), ...args], {
    stdio: 'inherit',
  });
  if (result.error) fail(result.error.message);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!noBuild) {
  arduino(
    'compile', '--fqbn', board, '--libraries', libraries, '--build-path', output,
    '--build-property', `upload.maximum_size=${APP_BYTES}`, '--warnings', 'default', sketch,
  );
}
if (port) arduino('upload', '--fqbn', board, '--port', port, '--input-dir', output, sketch);
