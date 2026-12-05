import type { LylaConfig, PluginActionResult } from '../shared/types';
import type { ToolRegistry } from '../tools/types';
import { logger } from '../core/logging';
import type { LylaPlugin } from './types';

/**
 * Owns Lyla's plugins. Keeps each plugin's tools registered only while it is
 * enabled, and contains plugin errors so they never reach the assistant.
 */
export class PluginHost {
  private plugins = new Map<string, LylaPlugin>();
  private registeredTools = new Map<string, string[]>();
  private started = false;

  constructor(
    private registry: ToolRegistry,
    plugins: LylaPlugin[] = [],
  ) {
    for (const plugin of plugins) this.plugins.set(plugin.id, plugin);
    this.syncTools();
  }

  list(): LylaPlugin[] {
    return [...this.plugins.values()];
  }

  get(id: string): LylaPlugin | undefined {
    return this.plugins.get(id);
  }

  start(): void {
    this.started = true;
    for (const plugin of this.plugins.values()) this.safely(plugin, 'start', () => plugin.start());
  }

  stop(): void {
    this.started = false;
    for (const plugin of this.plugins.values()) this.safely(plugin, 'stop', () => plugin.stop());
  }

  configure(config: LylaConfig): void {
    for (const plugin of this.plugins.values()) {
      this.safely(plugin, 'configure', () => plugin.configure(config));
      if (this.started) this.safely(plugin, 'start', () => plugin.start());
    }
    this.syncTools();
  }

  /** Register tools of enabled plugins, remove tools of disabled ones. */
  syncTools(): void {
    for (const plugin of this.plugins.values()) {
      const previous = this.registeredTools.get(plugin.id) ?? [];
      for (const name of previous) this.registry.unregister(name);
      this.registeredTools.delete(plugin.id);
      if (!plugin.isEnabled()) continue;
      let tools: ReturnType<LylaPlugin['tools']> = [];
      this.safely(plugin, 'tools', () => {
        tools = plugin.tools();
      });
      for (const tool of tools) this.registry.register(tool);
      this.registeredTools.set(
        plugin.id,
        tools.map((t) => t.name),
      );
    }
  }

  promptHints(): string[] {
    const lines: string[] = [];
    for (const plugin of this.plugins.values()) {
      if (!plugin.isEnabled()) continue;
      this.safely(plugin, 'promptHints', () => lines.push(...plugin.promptHints()));
    }
    return lines;
  }

  getSnapshot(id: string): unknown {
    const plugin = this.plugins.get(id);
    if (!plugin) return null;
    try {
      return plugin.getSnapshot();
    } catch (error) {
      logger.warn('plugin', `${id} snapshot failed`, error);
      return null;
    }
  }

  async handleAction(id: string, action: string, args: unknown): Promise<PluginActionResult> {
    const plugin = this.plugins.get(id);
    if (!plugin) return { ok: false, message: `Unknown plugin: ${id}` };
    try {
      return await plugin.handleAction(action, args);
    } catch (error) {
      logger.warn('plugin', `${id} action ${action} failed`, error);
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  private safely(plugin: LylaPlugin, what: string, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      logger.error('plugin', `${plugin.id} ${what} failed`, error);
    }
  }
}
