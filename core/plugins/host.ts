import type { PluginActionResult } from '../../shared/types';
import type { ToolRegistry } from '../../tools/types';
import type { LylaPlugin } from '../../plugin-sdk';
import { logger } from '../logging';

/**
 * Runs active plugins. A plugin's tools are registered while it is active and
 * removed when it is deactivated. Every call into plugin code is guarded, so
 * a broken plugin cannot take LYLA down.
 */
export class PluginHost {
  private plugins = new Map<string, LylaPlugin>();
  private registeredTools = new Map<string, string[]>();
  private started = false;

  constructor(private registry: ToolRegistry) {}

  list(): LylaPlugin[] {
    return [...this.plugins.values()];
  }

  get(id: string): LylaPlugin | undefined {
    return this.plugins.get(id);
  }

  has(id: string): boolean {
    return this.plugins.has(id);
  }

  /** Activate a plugin instance: register its tools and start it if LYLA is running. */
  add(plugin: LylaPlugin): void {
    if (this.plugins.has(plugin.id)) this.remove(plugin.id);
    this.plugins.set(plugin.id, plugin);
    this.registerTools(plugin);
    if (this.started) this.safely(plugin, 'start', () => plugin.start());
  }

  /** Stop a plugin and withdraw its tools. */
  remove(id: string): void {
    const plugin = this.plugins.get(id);
    if (!plugin) return;
    this.safely(plugin, 'stop', () => plugin.stop());
    for (const name of this.registeredTools.get(id) ?? []) this.registry.unregister(name);
    this.registeredTools.delete(id);
    this.plugins.delete(id);
  }

  start(): void {
    this.started = true;
    for (const plugin of this.plugins.values()) this.safely(plugin, 'start', () => plugin.start());
  }

  stop(): void {
    this.started = false;
    for (const plugin of this.plugins.values()) this.safely(plugin, 'stop', () => plugin.stop());
  }

  settingsChanged(id: string): void {
    const plugin = this.plugins.get(id);
    if (plugin) this.safely(plugin, 'settingsChanged', () => plugin.settingsChanged());
  }

  private registerTools(plugin: LylaPlugin): void {
    let tools: ReturnType<LylaPlugin['tools']> = [];
    this.safely(plugin, 'tools', () => {
      tools = plugin.tools();
    });
    const names: string[] = [];
    for (const tool of tools) {
      const existing = this.registry.get(tool.name);
      const ownedByOther = [...this.registeredTools.values()].some((n) => n.includes(tool.name));
      if (existing && !ownedByOther) {
        logger.warn('plugin', `${plugin.id} tried to replace built-in tool ${tool.name}; skipped`);
        continue;
      }
      this.registry.register(tool);
      names.push(tool.name);
    }
    this.registeredTools.set(plugin.id, names);
  }

  promptHints(): string[] {
    const lines: string[] = [];
    for (const plugin of this.plugins.values()) {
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
    if (!plugin) return { ok: false, message: 'That plugin is not turned on.' };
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
