/**
 * Emulator AI plugin, main-process entry (bundled to main.js).
 * LYLA calls activate() only while the user has the plugin turned on.
 */
import type { LylaPlugin, PluginContext } from '../../../plugin-sdk';
import { EmulatorAiPlugin } from './plugin';
import { emulatorAiMockRouter } from './mockIntents';

export function activate(ctx: PluginContext): LylaPlugin {
  ctx.registerMockIntentRouter(emulatorAiMockRouter);
  return new EmulatorAiPlugin(ctx);
}
