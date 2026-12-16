import { z } from 'zod';
import type { ToolDefinition, ToolRegistry } from './types';
import type { BrowserTab, WindowInspector } from '../vision/window/inspector';

const MAX_LISTED = 40;

/** Letters and digits only, so "git hub" finds "GitHub" and "netflix!" finds "Netflix". */
export const compact = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Tabs whose title matches: an exact title first, then the words run together, then every word anywhere. */
export function matchTabs(tabs: BrowserTab[], query: string): BrowserTab[] {
  const q = compact(query);
  if (!q) return [];
  const exact = tabs.filter((t) => compact(t.title) === q);
  if (exact.length) return exact;
  const whole = tabs.filter((t) => compact(t.title).includes(q));
  if (whole.length) return whole;
  const words = query.split(/\s+/).map(compact).filter(Boolean);
  return words.length > 1 ? tabs.filter((t) => words.every((w) => compact(t.title).includes(w))) : [];
}

const listTabs = (tabs: BrowserTab[]) =>
  tabs
    .slice(0, MAX_LISTED)
    .map((t) => `- "${t.title}" (${t.browser}${t.selected ? ', showing now' : ''})`)
    .join('\n');

export function registerBrowserTabTool(registry: ToolRegistry, inspector: WindowInspector): void {
  registry.register(switchBrowserTabTool(inspector));
}

function switchBrowserTabTool(inspector: WindowInspector): ToolDefinition<{ tab: string }> {
  return {
    name: 'switch_browser_tab',
    description:
      'Switch to an open tab in the user\'s web browser (Firefox, Chrome, Edge and others) and bring the browser forward. Pass words from the tab\'s title, e.g. "netflix". Titles are page titles, not addresses: if nothing matches, the result lists the open tabs, so pick the one the user means (a GitHub repo tab reads like "owner/repo: description") and call again with its exact title. To go back, use the previous tab the last result named.',
    permission: 'computer_control',
    inputSchema: z.object({
      tab: z.string().describe('Words from the tab title, or its exact title'),
    }),
    async execute({ tab }) {
      if (!inspector.listBrowserTabs || !inspector.selectBrowserTab) {
        return { ok: false, output: '', error: 'Switching browser tabs only works on Windows.' };
      }
      const tabs = await inspector.listBrowserTabs();
      if (!tabs) return { ok: false, output: '', error: "Couldn't read the browser's tabs." };
      if (!tabs.length) return { ok: false, output: '', error: 'No browser window with tabs is open.' };

      const matches = matchTabs(tabs, tab);
      // The same title twice (two Netflix tabs) is still one choice.
      const target = matches.length && matches.every((m) => m.title === matches[0]!.title) ? matches[0]! : null;
      if (!target) {
        const which = matches.length ? matches : tabs;
        return {
          ok: false,
          output: '',
          error: `${matches.length ? `Several tabs match "${tab}"` : `No tab title contains "${tab}"`}. Open tabs:\n${listTabs(which)}\nCall again with the exact title of the one the user means, or tell them it isn't open.`,
        };
      }
      if (target.selected) {
        await inspector.selectBrowserTab(target);
        return { ok: true, output: `"${target.title}" was already the tab showing; brought ${target.browser} forward.` };
      }

      const result = await inspector.selectBrowserTab(target);
      if (!result) return { ok: false, output: '', error: "Couldn't switch the tab." };
      if (!result.ok) return { ok: false, output: '', error: result.error };
      return {
        ok: true,
        output:
          `Switched ${target.browser} to "${target.title}".` +
          (result.previous ? ` It was on "${result.previous}".` : '') +
          (result.front ? '' : ' Windows kept the browser behind the current app, so the user may need to click it.'),
        data: { title: target.title, previous: result.previous },
      };
    },
  };
}
