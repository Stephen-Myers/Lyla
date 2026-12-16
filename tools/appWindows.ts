import { z } from 'zod';
import type { ToolDefinition, ToolRegistry } from './types';
import { compact } from './browserTabs';
import type { AppWindow, WindowAction, WindowInspector } from '../vision/window/inspector';

const MAX_LISTED = 30;
/** Long enough for an app to close or put up its "save changes?" box. */
const CLOSE_SETTLE_MS = 1500;

/** Windows of the app the user named: by program name first ("warframe" finds Warframe.x64), then by title. */
export function matchWindows(windows: AppWindow[], query: string): AppWindow[] {
  const q = compact(query);
  if (!q) return [];
  const byProgram = windows.filter((w) => compact(w.process).startsWith(q));
  if (byProgram.length) return byProgram;
  return windows.filter((w) => compact(w.title).includes(q) || compact(w.process).includes(q));
}

const listWindows = (windows: AppWindow[]) =>
  windows
    .slice(0, MAX_LISTED)
    .map((w) => `- "${w.title}" (${w.process}${w.minimized ? ', minimized' : ''})`)
    .join('\n');

const DONE: Record<WindowAction, string> = { minimize: 'Minimized', restore: 'Brought back', close: 'Closed' };

export interface WindowToolDeps {
  /** LYLA's own process: her windows are never touched. */
  ownPid: number;
  wait: (ms: number) => Promise<void>;
}

export function registerAppWindowTool(
  registry: ToolRegistry,
  inspector: WindowInspector,
  deps: WindowToolDeps = { ownPid: process.pid, wait: (ms) => new Promise((r) => setTimeout(r, ms)) },
): void {
  registry.register(manageWindowTool(inspector, deps));
}

function manageWindowTool(inspector: WindowInspector, deps: WindowToolDeps): ToolDefinition<{ action: WindowAction; app: string }> {
  return {
    name: 'manage_window',
    description:
      'Minimize, restore (un-minimize and bring forward), or close an app\'s windows, by app name (e.g. "spotify", "discord") or window title. Close works like clicking X: apps can still ask to save and nothing is force-quit. Only close what the user asked to close. If the name fits more than one app, the result lists the open windows; call again with the right one.',
    permission: 'computer_control',
    inputSchema: z.object({
      action: z.enum(['minimize', 'restore', 'close']),
      app: z.string().describe('App name or words from the window title'),
    }),
    async execute({ action, app }) {
      if (!inspector.listWindows || !inspector.setWindow) {
        return { ok: false, output: '', error: 'Managing windows only works on Windows.' };
      }
      const all = await inspector.listWindows();
      if (!all) return { ok: false, output: '', error: "Couldn't read the open windows." };
      const windows = all.filter((w) => w.processId !== deps.ownPid);

      const matches = matchWindows(windows, app);
      const programs = new Set(matches.map((w) => w.process.toLowerCase()));
      if (programs.size !== 1) {
        return {
          ok: false,
          output: '',
          error: `${matches.length ? `"${app}" fits more than one app` : `No open window matches "${app}"`}. Open windows:\n${listWindows(matches.length ? matches : windows)}\nCall again with the app the user means, or tell them it isn't open.`,
        };
      }

      const failed: string[] = [];
      for (const w of matches) {
        const result = await inspector.setWindow(w.window, action);
        if (!result?.ok) failed.push(`"${w.title}": ${result ? result.error : 'no answer from the window helper'}`);
      }
      const name = matches[0]!.process;
      if (failed.length === matches.length) {
        return { ok: false, output: '', error: `Couldn't ${action} ${name}. ${failed.join(' ')}` };
      }

      let stillOpen: AppWindow[] = [];
      if (action === 'close') {
        await deps.wait(CLOSE_SETTLE_MS);
        const after = (await inspector.listWindows()) ?? [];
        stillOpen = matches.filter((w) => after.some((a) => a.window === w.window));
      }
      const count = matches.length - failed.length;
      return {
        ok: true,
        output:
          `${DONE[action]} ${name}${count > 1 ? ` (${count} windows)` : ''}.` +
          (stillOpen.length
            ? ` ${stillOpen.length === matches.length ? 'It is' : `${stillOpen.length} window(s) are`} still open, probably asking whether to save; the user should answer that.`
            : '') +
          (failed.length ? ` Couldn't ${action}: ${failed.join(' ')}` : ''),
      };
    },
  };
}
