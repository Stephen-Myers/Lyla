import type { EmulatorAiConfig, LylaConfig } from '../shared/types';
import { registerMockIntentRouter } from '../ai/llm/provider';
import type { LylaPlugin, PluginContext } from './types';
import { EmulatorAiPlugin } from './emulator-ai/plugin';
import { emulatorAiMockRouter } from './emulator-ai/mockIntents';

export { PluginHost } from './host';
export type { LylaPlugin, PluginContext, PluginNotification } from './types';
export { EmulatorAiPlugin, EMULATOR_AI_PLUGIN_ID } from './emulator-ai/plugin';

export interface DefaultPluginOptions {
  persistEmulatorAi?: (config: EmulatorAiConfig) => void;
}

/** Lyla's built-in plugins. Add new plugins here. */
export function createDefaultPlugins(
  config: LylaConfig,
  ctx: PluginContext,
  options: DefaultPluginOptions = {},
): LylaPlugin[] {
  registerMockIntentRouter(emulatorAiMockRouter);
  return [new EmulatorAiPlugin(config, ctx, { persist: options.persistEmulatorAi })];
}
