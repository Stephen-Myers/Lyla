import { describe, expect, it } from 'vitest';
import { addressToUrl, matchTabs, registerBrowserTabTool } from '../tools/browserTabs';
import { ToolRegistry } from '../tools/types';
import type { BrowserTab, TabSwitch, WindowInspector } from '../vision/window/inspector';
import { parseBrowserTabs, parseTabSwitch } from '../vision/window/windows';

const tab = (title: string, selected = false): BrowserTab => ({ window: 7, browser: 'firefox', title, selected });
const TABS = [
  tab('Netflix', true),
  tab('Stephen-Myers/Lyla: Personal AI assistant'),
  tab('Pull requests · GitHub'),
  tab('Warframe Market | Most recent Buy and Sell'),
  tab('Warframe - Venato Prime Build'),
];

describe('matching tabs', () => {
  it('finds a tab from words in its title', () => {
    expect(matchTabs(TABS, 'netflix').map((t) => t.title)).toEqual(['Netflix']);
    expect(matchTabs(TABS, 'git hub').map((t) => t.title)).toEqual(['Pull requests · GitHub']);
    expect(matchTabs(TABS, 'venato build').map((t) => t.title)).toEqual(['Warframe - Venato Prime Build']);
  });

  it('returns every tab that matches, and nothing for no match', () => {
    expect(matchTabs(TABS, 'warframe')).toHaveLength(2);
    expect(matchTabs(TABS, 'spotify')).toEqual([]);
    expect(matchTabs(TABS, '  ')).toEqual([]);
  });
});

function setup(tabs: BrowserTab[] | null, result: TabSwitch | null = { ok: true, previous: 'Netflix', front: true }) {
  const selected: string[] = [];
  const closed: string[] = [];
  const opened: string[] = [];
  const inspector: WindowInspector = {
    id: 'fake',
    getForegroundWindow: async () => null,
    listBrowserTabs: async () => tabs,
    selectBrowserTab: async (t) => {
      selected.push(t.title);
      return result;
    },
    closeBrowserTab: async (t) => {
      closed.push(t.title);
      return { ok: true as const };
    },
  };
  const registry = new ToolRegistry();
  const launcher = { openUrl: async (url: string) => void opened.push(url), openApp: async () => {} };
  registerBrowserTabTool(registry, inspector, launcher);
  const ctx = { confirm: async () => true };
  const run = (query: string) => registry.get('switch_browser_tab')!.execute({ tab: query }, ctx);
  const close = (query: string) => registry.get('close_browser_tab')!.execute({ tab: query }, ctx);
  const open = (address: string) => registry.get('open_browser_tab')!.execute({ address }, ctx);
  return { selected, closed, opened, run, close, open };
}

describe('switch_browser_tab', () => {
  it('switches to the one matching tab and says where it was', async () => {
    const { selected, run } = setup(TABS);
    const result = await run('github');
    expect(selected).toEqual(['Pull requests · GitHub']);
    expect(result.output).toContain('It was on "Netflix"');
  });

  it('lists the open tabs instead of guessing when none or several match', async () => {
    const { selected, run } = setup(TABS);
    const none = await run('my repo');
    expect(none.ok).toBe(false);
    expect(none.error).toContain('"Stephen-Myers/Lyla: Personal AI assistant"');
    const several = await run('warframe');
    expect(several.error).toContain('Several tabs match');
    expect(several.error).not.toContain('Netflix');
    expect(selected).toEqual([]);
  });

  it('says when Windows kept the browser behind', async () => {
    const { run } = setup(TABS, { ok: true, previous: null, front: false });
    expect((await run('venato')).output).toContain('may need to click it');
  });

  it('reports a failed read or switch plainly', async () => {
    expect((await setup(null).run('netflix')).error).toMatch(/Couldn't read/);
    expect((await setup([]).run('netflix')).error).toMatch(/No browser window/);
    expect((await setup(TABS, { ok: false, error: 'That tab is no longer open.' }).run('github')).error).toBe(
      'That tab is no longer open.',
    );
  });
});

describe('helper answers', () => {
  it('parses tab lists and switch results', () => {
    expect(parseBrowserTabs('[{"window":5,"browser":"firefox","title":" Netflix ","selected":true},{"window":0,"title":"x"}]')).toEqual([
      { window: 5, browser: 'firefox', title: 'Netflix', selected: true },
    ]);
    expect(parseBrowserTabs('null')).toBeNull();
    expect(parseTabSwitch('{"ok":true,"previous":"Netflix","front":true}')).toEqual({ ok: true, previous: 'Netflix', front: true });
    expect(parseTabSwitch('{"ok":false,"error":"gone"}')).toEqual({ ok: false, error: 'gone' });
    expect(parseTabSwitch('nonsense')).toBeNull();
  });
});

describe('opening and closing tabs', () => {
  it('turns addresses and words into a page to open', () => {
    expect(addressToUrl('github.com')).toBe('https://github.com/');
    expect(addressToUrl('https://netflix.com/browse')).toBe('https://netflix.com/browse');
    expect(addressToUrl('excalibur prime build')).toBe('https://duckduckgo.com/?q=excalibur%20prime%20build');
    expect(addressToUrl('javascript:alert(1)')).toBe('https://duckduckgo.com/?q=javascript%3Aalert(1)');
    expect(addressToUrl('  ')).toBeNull();
  });

  it('opens a new tab in the browser', async () => {
    const { opened, open } = setup(TABS);
    expect((await open('github.com')).ok).toBe(true);
    expect(opened).toEqual(['https://github.com/']);
  });

  it('closes the one matching tab, and lists tabs when it is unclear', async () => {
    const { closed, close } = setup(TABS);
    expect((await close('venato')).output).toBe('Closed the "Warframe - Venato Prime Build" tab in firefox.');
    expect((await close('warframe')).ok).toBe(false);
    expect(closed).toEqual(['Warframe - Venato Prime Build']);
  });
});
