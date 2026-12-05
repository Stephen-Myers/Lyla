import * as React from 'react';
import { useEffect, useState } from 'react';
import type { PluginInfo } from '@shared/types';
import type { PluginRendererModule, PluginRendererRuntime } from '../../plugin-sdk/renderer';

type RendererParts = ReturnType<PluginRendererModule['activateRenderer']>;

export interface LoadedPlugin {
  info: PluginInfo;
  parts: RendererParts | null;
  /** Why the plugin's UI could not be loaded. */
  uiError: string | null;
}

const cache = new Map<string, Promise<RendererParts>>();

/** Import a plugin's renderer.js (served from lyla-plugin://) and activate it once per version. */
function loadRenderer(info: PluginInfo): Promise<RendererParts> {
  const url = info.rendererUrl!;
  let pending = cache.get(url);
  if (!pending) {
    pending = (async () => {
      const runtime: PluginRendererRuntime = { React };
      (globalThis as { __LYLA_PLUGIN_RUNTIME__?: PluginRendererRuntime }).__LYLA_PLUGIN_RUNTIME__ = runtime;
      const mod = (await import(/* @vite-ignore */ url)) as Partial<PluginRendererModule>;
      if (typeof mod.activateRenderer !== 'function') throw new Error('renderer.js does not export activateRenderer().');
      const parts = mod.activateRenderer({
        pluginId: info.id,
        action: (action, args) => window.lyla.pluginAction(info.id, action, args),
      });
      if (parts.css) {
        const id = `plugin-css-${info.id}`;
        document.getElementById(id)?.remove();
        const style = document.createElement('style');
        style.id = id;
        style.textContent = parts.css;
        document.head.appendChild(style);
      }
      return parts;
    })();
    pending.catch(() => cache.delete(url));
    cache.set(url, pending);
  }
  return pending;
}

/**
 * Installed and known plugins, with the UI of every plugin the user turned on.
 * Plugin UI code is loaded only for enabled plugins.
 */
export function usePlugins(): {
  plugins: LoadedPlugin[];
  setPlugins: (list: PluginInfo[]) => void;
  snapshots: Record<string, unknown>;
} {
  const [list, setList] = useState<PluginInfo[]>([]);
  const [parts, setParts] = useState<Record<string, { url: string; parts: RendererParts | null; error: string | null }>>({});
  const [snapshots, setSnapshots] = useState<Record<string, unknown>>({});

  useEffect(() => {
    const api = window.lyla;
    if (!api?.listPlugins) return;
    void api.listPlugins().then(setList).catch(() => undefined);
    const unsubs = [
      api.onPluginsChanged(setList),
      api.onPluginSnapshot(({ id, snapshot }) => setSnapshots((s) => ({ ...s, [id]: snapshot }))),
    ];
    return () => unsubs.forEach((u) => u());
  }, []);

  useEffect(() => {
    for (const info of list) {
      if (!info.enabled || !info.installed || !info.rendererUrl) continue;
      const url = info.rendererUrl;
      if (parts[info.id]?.url === url) continue;
      setParts((p) => ({ ...p, [info.id]: { url, parts: null, error: null } }));
      loadRenderer(info)
        .then((loaded) => setParts((p) => ({ ...p, [info.id]: { url, parts: loaded, error: null } })))
        .catch((error: unknown) =>
          setParts((p) => ({
            ...p,
            [info.id]: { url, parts: null, error: error instanceof Error ? error.message : String(error) },
          })),
        );
    }
    for (const info of list) {
      if (info.active && !(info.id in snapshots)) {
        void window.lyla
          .getPluginSnapshot(info.id)
          .then((snap) => setSnapshots((s) => (info.id in s ? s : { ...s, [info.id]: snap })))
          .catch(() => undefined);
      }
    }
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    plugins: list.map((info) => {
      const loaded = parts[info.id];
      const current = loaded && loaded.url === info.rendererUrl ? loaded : null;
      return { info, parts: info.enabled ? (current?.parts ?? null) : null, uiError: current?.error ?? null };
    }),
    setPlugins: setList,
    snapshots,
  };
}

/** Keeps a broken plugin component from taking down LYLA's window. */
export class PluginBoundary extends React.Component<
  { name: string; children: React.ReactNode },
  { error: string | null }
> {
  state = { error: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  render() {
    if (this.state.error) {
      return <div className="plugin-error">{this.props.name} hit an error: {this.state.error}</div>;
    }
    return this.props.children;
  }
}
