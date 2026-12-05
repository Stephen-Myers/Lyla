import type { LlmConfig, LylaConfig, PluginActionResult, VisionConfig } from '../shared/types';
import type { LLMProvider } from '../ai/llm/provider';
import type { VisionProvider } from '../vision/understand/provider';
import type { ToolDefinition } from '../tools/types';

/** Something a plugin wants the user to hear about. */
export interface PluginNotification {
  pluginId: string;
  text: string;
  /** important: worth speaking when spoken updates are limited to important ones. */
  importance: 'info' | 'important';
  /** The plugin's own spoken-update setting decides whether this may be spoken. */
  speak: boolean;
}

/**
 * What Lyla offers a plugin. Plugins never reach into the assistant directly,
 * so a plugin failure stays inside the plugin.
 */
export interface PluginContext {
  getLlmConfig(): LlmConfig;
  getVisionConfig(): VisionConfig;
  /** A fresh provider from Lyla's model-provider abstraction. */
  createLlm(): LLMProvider;
  createVision(): VisionProvider;
  notify(notification: PluginNotification): void;
  /** Plugin state changed; the UI should refresh. */
  snapshotChanged(): void;
}

export interface LylaPlugin<TSnapshot = unknown> {
  readonly id: string;
  readonly name: string;
  /** True when the user turned the plugin on. Its tools are offered only then. */
  isEnabled(): boolean;
  /** LLM tools the plugin contributes while enabled. */
  tools(): ToolDefinition<any>[];
  /** Extra system-prompt lines while enabled. */
  promptHints(): string[];
  start(): void;
  stop(): void;
  configure(config: LylaConfig): void;
  getSnapshot(): TSnapshot;
  /** UI-initiated actions (buttons). Every action is validated by the plugin. */
  handleAction(action: string, args: unknown): Promise<PluginActionResult>;
}
