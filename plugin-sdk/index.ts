/**
 * LYLA Plugin SDK, API version 1.
 *
 * The contract between LYLA and an installable plugin. A plugin may import
 * only *types* from here (and from LYLA in general): at runtime it receives
 * everything through `PluginContext`. Its bundle carries its own libraries.
 *
 * A plugin package is a folder (shipped as a .zip) with:
 *   manifest.json   see `pluginManifestSchema` in ./manifest
 *   main.js         ES module exporting `activate(ctx): LylaPlugin` (main process)
 *   renderer.js     optional ES module exporting `activateRenderer(api)` (UI)
 */
import type { LlmConfig, LlmProviderId, PluginActionResult, VisionConfig } from '../shared/types';
import type { LLMProvider, LlmToolCall, MockIntentRouter } from '../ai/llm/provider';
import type { VisionProvider } from '../vision/understand/provider';
import type { ToolContext, ToolDefinition, ToolResult } from '../tools/types';
import type { PreparedImage } from '../vision/context';

export type {
  LlmConfig,
  LlmProviderId,
  VisionConfig,
  PluginActionResult,
  LLMProvider,
  LlmToolCall,
  VisionProvider,
  ToolContext,
  ToolDefinition,
  ToolResult,
  PreparedImage,
};
export type { PluginManifest } from './manifest';
export { PLUGIN_API_VERSION } from './manifest';
export type { PluginRendererApi, PluginRendererModule, PluginSettingsProps, PluginPanelProps } from './renderer';

/** Something a plugin wants the user to hear about. */
export interface PluginNotification {
  pluginId: string;
  text: string;
  importance: 'info' | 'important';
  /** Whether this may be spoken aloud (the plugin applies its own spoken-update setting). */
  speak: boolean;
}

export interface PluginLogger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
}

/**
 * Offline phrase routing for LYLA's Mock brain. Fires only when its tools are
 * offered in the request, so a disabled plugin never changes behavior.
 */
export type { MockIntentRouter };

/** LYLA's current personality, as the user set it in Settings. */
export interface PluginPersona {
  name: string;
  nickname: string;
  /** 0-100 sliders. */
  humor: number;
  sarcasm: number;
  verbosity: number;
  formality: number;
  proactivity: number;
  playful: boolean;
  /** The user's own description of LYLA. */
  notes: string;
  /** All of the above in plain words, ready for a prompt. */
  description: string;
}

/** What LYLA gives a plugin. Plugins never reach into LYLA directly. */
export interface PluginContext {
  readonly pluginId: string;
  readonly apiVersion: number;
  logger: PluginLogger;
  /** The plugin's saved settings (whatever it last saved; merge with your defaults). */
  getSettings(): unknown;
  /** Persist new settings, for example after a voice command changed a mode. */
  saveSettings(settings: unknown): void;
  /** LYLA's personality right now. Added in LYLA 0.2; check it exists before calling. */
  getPersona?(): PluginPersona;
  getLlmConfig(): LlmConfig;
  getVisionConfig(): VisionConfig;
  /** A fresh provider from LYLA's model-provider abstraction. */
  createLlm(): LLMProvider;
  createVision(): VisionProvider;
  notify(notification: PluginNotification): void;
  /** Plugin state changed; the UI should refresh. */
  snapshotChanged(): void;
  registerMockIntentRouter(router: MockIntentRouter): void;
}

/** A running plugin. Created by `activate`, only while the user has it turned on. */
export interface LylaPlugin<TSnapshot = unknown> {
  readonly id: string;
  readonly name: string;
  /** LLM tools offered to the model while the plugin is active. */
  tools(): ToolDefinition<any>[];
  /** Extra system-prompt lines while active. */
  promptHints(): string[];
  start(): void;
  stop(): void;
  /** The user saved new settings for this plugin. Read them with ctx.getSettings(). */
  settingsChanged(): void;
  getSnapshot(): TSnapshot;
  /** UI-initiated actions. The plugin validates every action and argument. */
  handleAction(action: string, args: unknown): Promise<PluginActionResult>;
}

/** The shape of a plugin's main.js. */
export interface LylaPluginModule {
  activate(ctx: PluginContext): LylaPlugin;
}
