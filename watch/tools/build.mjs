// Builds the watch program; with --port COMx it also puts it on the watch.
// --no-build puts the last build on the watch without compiling again.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arduino } from './arduino.mjs';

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

const board = 'esp32:esp32:esp32s3:FlashSize=32M,PSRAM=opi,PartitionScheme=custom,CDCOnBoot=cdc,USBMode=hwcdc';
const APP_BYTES = 0x600000; // the "app" row in partitions.csv

if (!noBuild) {
  arduino([
    'compile', '--fqbn', board, '--libraries', libraries, '--build-path', output,
    '--build-property', `upload.maximum_size=${APP_BYTES}`,
    // For speed rather than size: drawing her head needs it.
    '--build-property', 'compiler.optimization_flags=-O2', '--build-property', 'compiler.optimization_flags.release=-O2',
    '--warnings', 'default', sketch,
  ]);
}
if (port) arduino(['upload', '--fqbn', board, '--port', port, '--input-dir', output, sketch]);
