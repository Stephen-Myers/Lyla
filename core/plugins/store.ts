import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync } from 'fflate';
import { PLUGIN_API_VERSION, pluginManifestSchema, type PluginManifest } from '../../plugin-sdk/manifest';
import type { LylaPluginModule } from '../../plugin-sdk';

export interface InstalledPlugin {
  id: string;
  dir: string;
  manifest: PluginManifest | null;
  /** Why the folder is not a usable plugin. */
  error: string | null;
  /** True when it lives in LYLA's own plugins folder (and can be uninstalled). */
  removable: boolean;
}

/** Where plugins come from. The real one reads folders; tests can supply modules directly. */
export interface PluginSource {
  scan(): InstalledPlugin[];
  load(plugin: InstalledPlugin): Promise<LylaPluginModule>;
  /** Absolute path of a file inside an installed plugin, or null if it is not one. */
  resolveFile(id: string, file: string): string | null;
}

const MAX_ZIP_BYTES = 60 * 1024 * 1024;
const MAX_FILES = 2000;

export class PluginInstallError extends Error {}

/** Read and validate a manifest.json. */
export function parseManifest(raw: string): PluginManifest {
  let json: unknown;
  try {
    json = JSON.parse(raw.replace(/^﻿/, ''));
  } catch {
    throw new PluginInstallError('manifest.json is not valid JSON.');
  }
  const parsed = pluginManifestSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new PluginInstallError(`manifest.json is invalid: ${issue.path.join('.') || 'root'} ${issue.message}`);
  }
  if (parsed.data.lylaApi !== PLUGIN_API_VERSION) {
    throw new PluginInstallError(
      `This plugin needs LYLA plugin API ${parsed.data.lylaApi}; this LYLA provides API ${PLUGIN_API_VERSION}.`,
    );
  }
  return parsed.data;
}

/**
 * Plugins installed under LYLA's user-data folder (`<userData>/plugins/<id>`),
 * plus optional read-only development folders.
 */
export class PluginStore implements PluginSource {
  constructor(
    readonly rootDir: string,
    private devDirs: string[] = [],
  ) {}

  scan(): InstalledPlugin[] {
    const found = new Map<string, InstalledPlugin>();
    const visit = (dir: string, removable: boolean) => {
      const plugin = readPluginDir(dir, removable);
      if (plugin && !found.has(plugin.id)) found.set(plugin.id, plugin);
    };
    for (const entry of safeReaddir(this.rootDir)) visit(path.join(this.rootDir, entry), true);
    for (const dir of this.devDirs) visit(dir, false);
    return [...found.values()];
  }

  async load(plugin: InstalledPlugin): Promise<LylaPluginModule> {
    if (!plugin.manifest) throw new Error(plugin.error ?? 'Not a plugin.');
    const file = path.join(plugin.dir, plugin.manifest.main);
    if (!fs.existsSync(file)) throw new Error(`${plugin.manifest.main} is missing.`);
    // Cache-bust so a reinstalled plugin's new code is used without restarting.
    const url = `${pathToFileURL(file).href}?v=${Math.round(fs.statSync(file).mtimeMs)}`;
    const mod = (await import(/* @vite-ignore */ url)) as Partial<LylaPluginModule>;
    if (typeof mod.activate !== 'function') throw new Error(`${plugin.manifest.main} does not export activate().`);
    return mod as LylaPluginModule;
  }

  resolveFile(id: string, file: string): string | null {
    const plugin = this.scan().find((p) => p.id === id && p.manifest);
    if (!plugin) return null;
    const target = path.resolve(plugin.dir, file);
    return isInside(plugin.dir, target) && fs.existsSync(target) && fs.statSync(target).isFile() ? target : null;
  }

  /** Read a plugin zip and return its manifest without installing anything. */
  inspectZip(zipPath: string): { manifest: PluginManifest; files: Map<string, Uint8Array> } {
    const stat = fs.statSync(zipPath);
    if (stat.size > MAX_ZIP_BYTES) throw new PluginInstallError('The plugin file is too large.');
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(new Uint8Array(fs.readFileSync(zipPath)));
    } catch {
      throw new PluginInstallError('That file is not a valid .zip.');
    }
    const files = new Map<string, Uint8Array>();
    let total = 0;
    for (const [rawName, data] of Object.entries(entries)) {
      if (rawName.endsWith('/')) continue;
      const name = rawName.replace(/\\/g, '/');
      if (name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.split('/').some((p) => p === '..' || p === '')) {
        throw new PluginInstallError(`The plugin contains an unsafe path: ${rawName}`);
      }
      total += data.byteLength;
      if (files.size >= MAX_FILES || total > MAX_ZIP_BYTES * 2) {
        throw new PluginInstallError('The plugin has too many or too large files.');
      }
      files.set(name, data);
    }
    // Accept a zip that wraps everything in one top-level folder.
    if (!files.has('manifest.json')) {
      const tops = new Set([...files.keys()].map((n) => n.split('/')[0]));
      const [top] = [...tops];
      if (tops.size === 1 && files.has(`${top}/manifest.json`)) {
        const stripped = new Map<string, Uint8Array>();
        for (const [n, d] of files) stripped.set(n.slice(top.length + 1), d);
        files.clear();
        for (const [n, d] of stripped) files.set(n, d);
      }
    }
    const manifestBytes = files.get('manifest.json');
    if (!manifestBytes) throw new PluginInstallError('The zip has no manifest.json, so it is not a LYLA plugin.');
    const manifest = parseManifest(new TextDecoder().decode(manifestBytes));
    if (!files.has(manifest.main)) throw new PluginInstallError(`The plugin is missing ${manifest.main}.`);
    if (manifest.renderer && !files.has(manifest.renderer)) {
      throw new PluginInstallError(`The plugin is missing ${manifest.renderer}.`);
    }
    return { manifest, files };
  }

  /** Install (or replace) a plugin from a zip. Writes to a temp folder first, then swaps it in. */
  installZip(zipPath: string): PluginManifest {
    const { manifest, files } = this.inspectZip(zipPath);
    fs.mkdirSync(this.rootDir, { recursive: true });
    const finalDir = path.join(this.rootDir, manifest.id);
    const tempDir = path.join(this.rootDir, `.installing-${manifest.id}-${Date.now()}`);
    try {
      for (const [name, data] of files) {
        const target = path.resolve(tempDir, name);
        if (!isInside(tempDir, target)) throw new PluginInstallError(`Unsafe path: ${name}`);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, data);
      }
      if (fs.existsSync(finalDir)) fs.rmSync(finalDir, { recursive: true, force: true });
      fs.renameSync(tempDir, finalDir);
    } catch (error) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      throw error;
    }
    return manifest;
  }

  uninstall(id: string): boolean {
    if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(id)) return false;
    const dir = path.join(this.rootDir, id);
    if (!isInside(this.rootDir, dir) || !fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  }
}

function readPluginDir(dir: string, removable: boolean): InstalledPlugin | null {
  const base = path.basename(dir);
  if (base.startsWith('.')) return null;
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const manifest = parseManifest(fs.readFileSync(manifestPath, 'utf8'));
    return { id: manifest.id, dir, manifest, error: null, removable };
  } catch (error) {
    return { id: base, dir, manifest: null, error: error instanceof Error ? error.message : String(error), removable };
  }
}

function safeReaddir(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
