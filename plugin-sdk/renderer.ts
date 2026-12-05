/**
 * Renderer side of the plugin contract. A plugin's renderer.js exports
 * `activateRenderer(api)` and returns React components. React itself is
 * LYLA's copy, exposed on `globalThis.__LYLA_PLUGIN_RUNTIME__.React` before the
 * module loads; plugin bundles alias `react` and `react/jsx-runtime` to it.
 */
import type { ComponentType } from 'react';
import type { PluginActionResult } from '../shared/types';

export interface PluginRendererApi {
  pluginId: string;
  /** Run one of the plugin's validated actions in the main process. */
  action(action: string, args?: unknown): Promise<PluginActionResult>;
}

export interface PluginPanelProps<TSnapshot = unknown> {
  snapshot: TSnapshot | null;
}

export interface PluginSettingsProps {
  /** The plugin's saved settings, as stored. Merge with your defaults. */
  settings: unknown;
  onChange(settings: unknown): void;
}

export interface PluginRendererModule {
  activateRenderer(api: PluginRendererApi): {
    /** Shown in LYLA's side panel while the plugin is on. */
    Panel?: ComponentType<PluginPanelProps>;
    /** Shown under the plugin's toggle in Settings. */
    SettingsSection?: ComponentType<PluginSettingsProps>;
    /** CSS injected once when the renderer loads. */
    css?: string;
  };
}

export interface PluginRendererRuntime {
  React: typeof import('react');
}

declare global {
  // eslint-disable-next-line no-var
  var __LYLA_PLUGIN_RUNTIME__: PluginRendererRuntime | undefined;
}
