import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mergePlugins } from '../config/defaults';
import { PluginHost } from '../core/plugins/host';
import { PluginManager } from '../core/plugins/manager';
import { PluginStore, parseManifest, type InstalledPlugin, type PluginSource } from '../core/plugins/store';
import type { LylaPlugin, LylaPluginModule, PluginContext } from '../plugin-sdk';
import type { PluginConfigEntry } from '../shared/types';
import { ToolRegistry } from '../tools/types';
import { z } from 'zod';

const repoRoot = path.resolve(__dirname, '..');
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-plugins-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const manifest = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ id: 'demo', name: 'Demo', version: '1.2.3', lylaApi: 1, main: 'main.js', ...over });

function writeZip(files: Record<string, string>): string {
  const zipPath = path.join(tempDir(), 'plugin.zip');
  const entries: Record<string, Uint8Array> = {};
  for (const [name, text] of Object.entries(files)) entries[name] = strToU8(text);
  fs.writeFileSync(zipPath, zipSync(entries));
  return zipPath;
}

const DEMO_MAIN = `export function activate(ctx) {
  return {
    id: 'demo', name: 'Demo',
    tools: () => [], promptHints: () => ['demo hint'],
    start() {}, stop() {}, settingsChanged() {},
    getSnapshot: () => ({ settings: ctx.getSettings() }),
    handleAction: async () => ({ ok: true, message: 'done' }),
  };
}`;

// ---------- Manifest ----------

describe('plugin manifest', () => {
  it('accepts a valid manifest and fills defaults', () => {
    expect(parseManifest(manifest())).toMatchObject({ id: 'demo', main: 'main.js', description: '' });
  });

  it('rejects bad ids, entry files, and other API versions', () => {
    expect(() => parseManifest(manifest({ id: '../evil' }))).toThrow(/id/);
    expect(() => parseManifest(manifest({ main: '../../main.js' }))).toThrow(/main/);
    expect(() => parseManifest(manifest({ lylaApi: 99 }))).toThrow(/API 99/);
    expect(() => parseManifest('{not json')).toThrow(/JSON/);
  });
});

// ---------- Installing from a zip ----------

describe('plugin store', () => {
  it('installs a zip, finds it, serves only its own files, and uninstalls it', () => {
    const root = tempDir();
    const store = new PluginStore(root);
    const zip = writeZip({ 'manifest.json': manifest(), 'main.js': DEMO_MAIN });
    expect(store.installZip(zip).id).toBe('demo');
    expect(store.scan()).toMatchObject([{ id: 'demo', removable: true, error: null }]);
    expect(store.resolveFile('demo', 'main.js')).toBe(path.join(root, 'demo', 'main.js'));
    expect(store.resolveFile('demo', '../demo/main.js')).toBe(path.join(root, 'demo', 'main.js'));
    expect(store.resolveFile('demo', '../../outside.txt')).toBeNull();
    expect(store.resolveFile('other', 'main.js')).toBeNull();
    expect(store.uninstall('demo')).toBe(true);
    expect(store.scan()).toEqual([]);
  });

  it('accepts a zip wrapped in one top-level folder', () => {
    const store = new PluginStore(tempDir());
    const zip = writeZip({ 'demo-1.2.3/manifest.json': manifest(), 'demo-1.2.3/main.js': DEMO_MAIN });
    store.installZip(zip);
    expect(store.resolveFile('demo', 'main.js')).not.toBeNull();
  });

  it('refuses unsafe paths, missing files, and non-plugins without writing anything', () => {
    const root = tempDir();
    const store = new PluginStore(root);
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ 'manifest.json': manifest(), 'main.js': DEMO_MAIN, '../escape.js': 'x' }, /unsafe path/],
      [{ 'manifest.json': manifest(), 'main.js': DEMO_MAIN, 'a//b.js': 'x' }, /unsafe path/],
      [{ 'manifest.json': manifest() }, /missing main\.js/],
      [{ 'manifest.json': manifest({ renderer: 'renderer.js' }), 'main.js': DEMO_MAIN }, /missing renderer\.js/],
      [{ 'readme.txt': 'hello' }, /no manifest\.json/],
    ];
    for (const [files, error] of cases) {
      expect(() => store.installZip(writeZip(files))).toThrow(error);
    }
    expect(fs.existsSync(root) ? fs.readdirSync(root) : []).toEqual([]);
    const notZip = path.join(tempDir(), 'fake.zip');
    fs.writeFileSync(notZip, 'not a zip');
    expect(() => store.installZip(notZip)).toThrow(/not a valid \.zip/);
  });

  it('reinstalling replaces the old files', () => {
    const root = tempDir();
    const store = new PluginStore(root);
    store.installZip(writeZip({ 'manifest.json': manifest(), 'main.js': DEMO_MAIN, 'old.txt': 'x' }));
    store.installZip(writeZip({ 'manifest.json': manifest({ version: '2.0.0' }), 'main.js': DEMO_MAIN }));
    expect(store.scan()[0].manifest?.version).toBe('2.0.0');
    expect(fs.existsSync(path.join(root, 'demo', 'old.txt'))).toBe(false);
  });

  it('loads an installed plugin module', async () => {
    // Vitest's module loader only reads inside the project, so install under node_modules/.cache here.
    const cache = path.join(repoRoot, 'node_modules', '.cache');
    fs.mkdirSync(cache, { recursive: true });
    const root = fs.mkdtempSync(path.join(cache, 'lyla-plugins-'));
    tempDirs.push(root);
    const store = new PluginStore(root);
    store.installZip(writeZip({ 'manifest.json': manifest(), 'main.js': DEMO_MAIN }));
    const mod = await store.load(store.scan()[0]);
    expect(typeof mod.activate).toBe('function');
  });

  it('lists a broken folder with its error instead of failing the scan', () => {
    const root = tempDir();
    fs.mkdirSync(path.join(root, 'broken'));
    fs.writeFileSync(path.join(root, 'broken', 'manifest.json'), manifest({ lylaApi: 5 }));
    expect(new PluginStore(root).scan()).toMatchObject([{ id: 'broken', manifest: null, error: /API 5/ }]);
  });
});

// ---------- Manager ----------

function fakePlugin(id: string, log: string[]): LylaPlugin {
  return {
    id,
    name: id,
    tools: () => [
      {
        name: `${id}_tool`,
        description: 'test',
        inputSchema: z.object({}),
        permission: 'computer_control',
        execute: async () => ({ ok: true, output: '' }),
      },
    ],
    promptHints: () => [],
    start: () => log.push(`start ${id}`),
    stop: () => log.push(`stop ${id}`),
    settingsChanged: () => log.push(`settings ${id}`),
    getSnapshot: () => null,
    handleAction: async () => ({ ok: true, message: '' }),
  };
}

function managerHarness(modules: Record<string, () => LylaPluginModule>) {
  const log: string[] = [];
  const entries: Record<string, PluginConfigEntry> = {};
  const registry = new ToolRegistry();
  const host = new PluginHost(registry);
  host.start();
  const installed = (id: string): InstalledPlugin => ({
    id,
    dir: '',
    removable: true,
    error: null,
    manifest: { id, name: id, version: '1.0.0', description: '', lylaApi: 1, main: 'main.js' },
  });
  const source: PluginSource = {
    scan: () => Object.keys(modules).map(installed),
    load: async (p) => modules[p.id](),
    resolveFile: () => null,
  };
  const manager = new PluginManager({
    host,
    source,
    getEntries: () => entries,
    setEntry: (id, entry) => {
      entries[id] = entry;
    },
    makeContext: (id) => ({ pluginId: id }) as PluginContext,
    rendererUrl: () => null,
    changed: () => log.push('changed'),
  });
  return { log, entries, registry, host, manager };
}

describe('plugin manager', () => {
  it('loads nothing until the user turns a plugin on, and withdraws its tools when turned off', async () => {
    let loads = 0;
    const log: string[] = [];
    const h = managerHarness({
      demo: () => {
        loads++;
        return { activate: () => fakePlugin('demo', log) };
      },
    });
    await h.manager.sync();
    expect(loads).toBe(0);
    expect(h.registry.get('demo_tool')).toBeUndefined();

    await h.manager.setEnabled('demo', true);
    expect(loads).toBe(1);
    expect(h.registry.get('demo_tool')).toBeDefined();
    expect(h.manager.list().find((p) => p.id === 'demo')).toMatchObject({ enabled: true, active: true, installed: true });
    expect(log).toContain('start demo');

    await h.manager.setEnabled('demo', false);
    expect(h.registry.get('demo_tool')).toBeUndefined();
    expect(h.entries.demo.enabled).toBe(false);
    expect(log).toContain('stop demo');
  });

  it('records an activation error without throwing', async () => {
    const h = managerHarness({
      bad: () => ({
        activate: () => {
          throw new Error('boom');
        },
      }),
      wrong: () => ({ activate: () => ({ id: 'not-wrong' }) as unknown as LylaPlugin }),
    });
    await h.manager.setEnabled('bad', true);
    await h.manager.setEnabled('wrong', true);
    const list = h.manager.list();
    expect(list.find((p) => p.id === 'bad')).toMatchObject({ active: false, error: 'boom' });
    expect(list.find((p) => p.id === 'wrong')?.error).toMatch(/expected "wrong"/);
  });

  it('lists catalog plugins that are not installed, with their download page', () => {
    const h = managerHarness({});
    expect(h.manager.list().find((p) => p.id === 'emulator-ai')).toMatchObject({
      installed: false,
      enabled: false,
      catalog: true,
      downloadUrl: expect.stringMatching(/releases/),
    });
  });

  it('a plugin cannot replace a built-in tool', async () => {
    const log: string[] = [];
    const h = managerHarness({ demo: () => ({ activate: () => fakePlugin('demo', log) }) });
    const builtin = {
      name: 'demo_tool',
      description: 'built in',
      inputSchema: z.object({}),
      permission: 'computer_control' as const,
      execute: async () => ({ ok: true, output: 'builtin' }),
    };
    h.registry.register(builtin);
    await h.manager.setEnabled('demo', true);
    expect(h.registry.get('demo_tool')?.description).toBe('built in');
    await h.manager.setEnabled('demo', false);
    expect(h.registry.get('demo_tool')?.description).toBe('built in');
  });
});

// ---------- Config ----------

describe('plugin config', () => {
  it('migrates the old emulatorAi block and drops invalid ids', () => {
    const merged = mergePlugins({
      emulatorAi: { enabled: true, token: 'abc', supervision: { mode: 'advisory' } },
      'Bad Id': { enabled: true },
      other: { enabled: 'yes', settings: [1] },
    });
    expect(merged).toEqual({
      'emulator-ai': { enabled: true, settings: { token: 'abc', supervision: { mode: 'advisory' } } },
      other: { enabled: false, settings: {} },
    });
  });
});

// ---------- The Emulator AI package ----------

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(d.name) ? [full] : [];
  });
}

describe('Emulator AI plugin package', () => {
  const src = path.join(repoRoot, 'plugins/emulator-ai/src');

  it('imports nothing from LYLA at runtime: only types, its own files, and its bundled libraries', () => {
    const allowed = /^(zod|nanoid|react|react\/jsx-runtime|node:[\w/]+)$/;
    const offenders: string[] = [];
    for (const file of sourceFiles(src)) {
      const text = fs.readFileSync(file, 'utf8');
      for (const match of text.matchAll(/^\s*(import|export)\s+(type\s+)?[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
        const [, , isType, spec] = match;
        if (isType || spec.startsWith('./') || allowed.test(spec)) continue;
        if (spec.startsWith('../') && path.resolve(path.dirname(file), spec).startsWith(src)) continue;
        offenders.push(`${path.relative(repoRoot, file)}: ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  describe('built bundle', () => {
    const dist = path.join(repoRoot, 'plugins/emulator-ai/dist');

    beforeAll(() => {
      execFileSync(process.execPath, [path.join(repoRoot, 'plugins/emulator-ai/scripts/build.mjs'), '--no-zip'], {
        cwd: repoRoot,
        stdio: 'pipe',
      });
    }, 120_000);

    it('loads through the store and activates with its own zod', async () => {
      const store = new PluginStore(tempDir(), [dist]);
      const [installed] = store.scan();
      expect(installed).toMatchObject({ id: 'emulator-ai', removable: false, error: null });
      expect(store.resolveFile('emulator-ai', 'renderer.js')).not.toBeNull();
      const mod = await store.load(installed);
      const quiet = () => {};
      const ctx = {
        pluginId: 'emulator-ai',
        apiVersion: 1,
        logger: { debug: quiet, info: quiet, warn: quiet, error: quiet },
        getSettings: () => ({ token: 't' }),
        saveSettings: quiet,
        registerMockIntentRouter: quiet,
        snapshotChanged: quiet,
        notify: quiet,
      } as unknown as PluginContext;
      const plugin = mod.activate(ctx);
      const registry = new ToolRegistry();
      for (const tool of plugin.tools()) registry.register(tool);
      const specs = registry.toLlmTools();
      expect(specs.length).toBeGreaterThan(5);
      const send = specs.find((t) => t.name === 'emulator_ai_send_message');
      expect(send?.parameters).toMatchObject({ type: 'object', properties: { message: { type: 'string' } }, required: ['message'] });
      plugin.stop();
    });
  });
});
