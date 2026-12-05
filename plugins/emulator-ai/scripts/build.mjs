// Builds the Emulator AI plugin into plugins/emulator-ai/dist and packs
// release/plugins/emulator-ai-plugin-<version>.zip for GitHub Releases.
//   node plugins/emulator-ai/scripts/build.mjs [--no-zip]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { zipSync } from 'fflate';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(pluginDir, '../..');
const src = path.join(pluginDir, 'src');
const outDir = path.join(pluginDir, 'dist');
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));

fs.rmSync(outDir, { recursive: true, force: true });

const common = { root: pluginDir, configFile: false, logLevel: 'warn', publicDir: false };

// main.js: runs in LYLA's main process (Node). Libraries are bundled; Node built-ins stay external.
await build({
  ...common,
  ssr: { noExternal: true },
  build: {
    ssr: path.join(src, 'main.ts'),
    outDir,
    emptyOutDir: false,
    target: 'node20',
    minify: false,
    rollupOptions: { output: { format: 'es', entryFileNames: 'main.js' } },
  },
});

// renderer.js: runs in LYLA's window. React is LYLA's copy (see src/shims).
await build({
  ...common,
  resolve: {
    alias: [
      { find: /^react\/jsx(-dev)?-runtime$/, replacement: path.join(src, 'shims/jsx-runtime.ts') },
      { find: /^react$/, replacement: path.join(src, 'shims/react.ts') },
    ],
  },
  esbuild: { jsx: 'automatic' },
  build: {
    outDir,
    emptyOutDir: false,
    target: 'es2022',
    minify: false,
    lib: { entry: path.join(src, 'renderer.tsx'), formats: ['es'], fileName: () => 'renderer.js' },
  },
});

fs.copyFileSync(path.join(pluginDir, 'manifest.json'), path.join(outDir, 'manifest.json'));
console.log(`Built ${manifest.id} ${manifest.version} -> ${path.relative(repoRoot, outDir)}`);

if (!process.argv.includes('--no-zip')) {
  const files = {};
  for (const name of fs.readdirSync(outDir)) {
    files[name] = new Uint8Array(fs.readFileSync(path.join(outDir, name)));
  }
  const releaseDir = path.join(repoRoot, 'release', 'plugins');
  fs.mkdirSync(releaseDir, { recursive: true });
  const zipPath = path.join(releaseDir, `${manifest.id}-plugin-${manifest.version}.zip`);
  fs.writeFileSync(zipPath, zipSync(files, { level: 9 }));
  console.log(`Packed ${path.relative(repoRoot, zipPath)}`);
}
