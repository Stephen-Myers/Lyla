import { z } from 'zod';
import type { ToolDefinition, ToolRegistry } from './types';
import type { BrowserTab, WindowInspector } from '../vision/window/inspector';
import { parseWebUrl, windowsLauncher, type Launcher } from './launch';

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

/** A web address as typed ("github.com", "https://…"), or else a search for the words. */
export function addressToUrl(address: string): string | null {
  const a = address.trim();
  if (!a) return null;
  const url = parseWebUrl(a) ?? (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(a) ? parseWebUrl(`https://${a}`) : null);
  return url ? url.href : `https://duckduckgo.com/?q=${encodeURIComponent(a)}`;
}

type Picked = { tab: BrowserTab } | { error: string };

/** The one tab the user means, or a list of open tabs to choose from. */
async function pickTab(inspector: WindowInspector, query: string): Promise<Picked> {
  const tabs = await inspector.listBrowserTabs!();
  if (!tabs) return { error: "Couldn't read the browser's tabs." };
  if (!tabs.length) return { error: 'No browser window with tabs is open.' };
  const matches = matchTabs(tabs, query);
  // The same title twice (two Netflix tabs) is still one choice.
  if (matches.length && matches.every((m) => m.title === matches[0]!.title)) return { tab: matches[0]! };
  return {
    error: `${matches.length ? `Several tabs match "${query}"` : `No tab title contains "${query}"`}. Open tabs:\n${listTabs(matches.length ? matches : tabs)}\nCall again with the exact title of the one the user means, or tell them it isn't open.`,
  };
}

export function registerBrowserTabTool(registry: ToolRegistry, inspector: WindowInspector, launcher: Launcher = windowsLauncher): void {
  registry.register(switchBrowserTabTool(inspector));
  registry.register(openBrowserTabTool(launcher));
  registry.register(closeBrowserTabTool(inspector));
}

function openBrowserTabTool(launcher: Launcher): ToolDefinition<{ address: string }> {
  return {
    name: 'open_browser_tab',
    description:
      'Open a new tab in the user\'s default browser and bring it forward. Pass a web address ("github.com", "netflix.com") or search words, which open a web search.',
    permission: 'computer_control',
    inputSchema: z.object({ address: z.string().describe('Web address or search words') }),
    async execute({ address }) {
      const url = addressToUrl(address);
      if (!url) return { ok: false, output: '', error: 'No address given.' };
      try {
        await launcher.openUrl(url);
        return { ok: true, output: `Opened a new tab with ${url}.` };
      } catch (error) {
        return { ok: false, output: '', error: `Couldn't open ${url}: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };
}

function closeBrowserTabTool(inspector: WindowInspector): ToolDefinition<{ tab: string }> {
  return {
    name: 'close_browser_tab',
    description:
      'Close an open browser tab, matched by words from its title like switch_browser_tab. Only close the tab the user asked to close.',
    permission: 'computer_control',
    inputSchema: z.object({ tab: z.string().describe('Words from the tab title, or its exact title') }),
    async execute({ tab }) {
      if (!inspector.listBrowserTabs || !inspector.closeBrowserTab) {
        return { ok: false, output: '', error: 'Closing browser tabs only works on Windows.' };
      }
      const picked = await pickTab(inspector, tab);
      if ('error' in picked) return { ok: false, output: '', error: picked.error };
      const result = await inspector.closeBrowserTab(picked.tab);
      if (!result) return { ok: false, output: '', error: "Couldn't close the tab." };
      if (!result.ok) return { ok: false, output: '', error: result.error };
      return { ok: true, output: `Closed the "${picked.tab.title}" tab in ${picked.tab.browser}.` };
    },
  };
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
      const picked = await pickTab(inspector, tab);
      if ('error' in picked) return { ok: false, output: '', error: picked.error };
      const target = picked.tab;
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
