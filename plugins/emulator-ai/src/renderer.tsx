/**
 * Emulator AI plugin, renderer entry (bundled to renderer.js). React comes from
 * LYLA at runtime; this bundle aliases react to LYLA's copy.
 */
import type { PluginPanelProps, PluginRendererApi } from '../../../plugin-sdk';
import { EmulatorAiPanel, setRendererApi } from './Panel';
import { EmulatorAiSettingsSection } from './SettingsSection';
import type { EmulatorAiSnapshot } from './types';
import css from './panel.css?raw';

export function activateRenderer(api: PluginRendererApi) {
  setRendererApi(api);
  return {
    Panel: ({ snapshot }: PluginPanelProps) => <EmulatorAiPanel snapshot={snapshot as EmulatorAiSnapshot | null} />,
    SettingsSection: EmulatorAiSettingsSection,
    css,
  };
}
