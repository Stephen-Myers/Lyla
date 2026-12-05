import type { PluginConfigEntry, PluginInfo } from '../../shared/types';
import type { LylaPlugin, PluginContext } from '../../plugin-sdk';
import { PLUGIN_CATALOG } from '../../config/pluginCatalog';
import { logger } from '../logging';
import type { PluginHost } from './host';
import type { InstalledPlugin, PluginSource } from './store';

export interface PluginManagerDeps {
  host: PluginHost;
  source: PluginSource | null;
  getEntries(): Record<string, PluginConfigEntry>;
  /** Store an entry in LYLA's config and persist it. */
  setEntry(id: string, entry: PluginConfigEntry): void;
  makeContext(id: string): PluginContext;
  /** URL the renderer can import a plugin file from, or null. */
  rendererUrl(id: string, file: string, version: string): string | null;
  /** The plugin list or a plugin's state changed. */
  changed(): void;
}

/**
 * Decides which installed plugins run. Plugin code is loaded only for plugins
 * the user turned on; turning one off stops it and withdraws its tools.
 */
export class PluginManager {
  private errors = new Map<string, string>();
  private versions = new Map<string, string>();
  private syncing: Promise<void> | null = null;

  constructor(private deps: PluginManagerDeps) {}

  private installed(): InstalledPlugin[] {
    try {
      return this.deps.source?.scan() ?? [];
    } catch (error) {
      logger.error('plugin', 'Scanning plugins failed', error);
      return [];
    }
  }

  /** Bring running plugins in line with what is installed and enabled. */
  sync(): Promise<void> {
    const run = async () => {
      const installed = this.installed();
      const entries = this.deps.getEntries();
      const byId = new Map(installed.map((p) => [p.id, p]));
      for (const plugin of this.deps.host.list()) {
        const inst = byId.get(plugin.id);
        const version = inst?.manifest?.version;
        if (!entries[plugin.id]?.enabled || !inst?.manifest || version !== this.versions.get(plugin.id)) {
          this.deactivate(plugin.id);
        }
      }
      for (const inst of installed) {
        if (entries[inst.id]?.enabled && !this.deps.host.has(inst.id)) await this.activate(inst);
      }
      this.deps.changed();
    };
    // Serialize syncs; a later call waits for the current one and runs again.
    const next = (this.syncing ?? Promise.resolve()).then(run, run);
    this.syncing = next.finally(() => {
      if (this.syncing === next) this.syncing = null;
    });
    return next;
  }

  private async activate(inst: InstalledPlugin): Promise<void> {
    if (!inst.manifest || !this.deps.source) {
      this.errors.set(inst.id, inst.error ?? 'Not a valid plugin.');
      return;
    }
    try {
      const mod = await this.deps.source.load(inst);
      const plugin = mod.activate(this.deps.makeContext(inst.id));
      assertPluginShape(plugin, inst.id);
      this.deps.host.add(plugin);
      this.versions.set(inst.id, inst.manifest.version);
      this.errors.delete(inst.id);
      logger.info('plugin', `Activated ${inst.id} ${inst.manifest.version}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.errors.set(inst.id, message);
      logger.error('plugin', `Could not activate ${inst.id}`, error);
    }
  }

  private deactivate(id: string): void {
    this.deps.host.remove(id);
    this.versions.delete(id);
    logger.info('plugin', `Deactivated ${id}`);
  }

  async setEnabled(id: string, enabled: boolean): Promise<PluginInfo[]> {
    const current = this.deps.getEntries()[id] ?? { enabled: false, settings: {} };
    this.deps.setEntry(id, { ...current, enabled });
    if (!enabled) this.errors.delete(id);
    await this.sync();
    return this.list();
  }

  list(): PluginInfo[] {
    const installed = this.installed();
    const entries = this.deps.getEntries();
    const ids = new Set([...PLUGIN_CATALOG.map((c) => c.id), ...installed.map((p) => p.id)]);
    return [...ids].map((id) => {
      const cat = PLUGIN_CATALOG.find((c) => c.id === id);
      const inst = installed.find((p) => p.id === id);
      const m = inst?.manifest ?? null;
      return {
        id,
        name: m?.name ?? cat?.name ?? id,
        description: m?.description || cat?.description || '',
        installed: Boolean(m),
        enabled: Boolean(entries[id]?.enabled),
        active: this.deps.host.has(id),
        version: m?.version ?? null,
        rendererUrl: m?.renderer ? this.deps.rendererUrl(id, m.renderer, m.version) : null,
        error: inst?.error ?? this.errors.get(id) ?? null,
        catalog: Boolean(cat),
        downloadUrl: cat?.downloadUrl ?? m?.homepage ?? null,
      };
    });
  }
}

function assertPluginShape(plugin: LylaPlugin, id: string): void {
  const p = plugin as Partial<LylaPlugin> | null;
  const fns = ['tools', 'promptHints', 'start', 'stop', 'settingsChanged', 'getSnapshot', 'handleAction'] as const;
  if (!p || typeof p !== 'object') throw new Error('activate() did not return a plugin.');
  if (p.id !== id) throw new Error(`activate() returned plugin id "${String(p.id)}", expected "${id}".`);
  for (const fn of fns) {
    if (typeof p[fn] !== 'function') throw new Error(`The plugin is missing ${fn}().`);
  }
}
