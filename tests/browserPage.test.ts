import { describe, expect, it } from 'vitest';
import { matchElements, registerBrowserPageTool } from '../tools/browserPage';
import { ToolRegistry } from '../tools/types';
import type { BrowserPage, PageAction, PageElement } from '../vision/window/inspector';
import { parseBrowserPage, SERVER_SCRIPT } from '../vision/window/windows';

const el = (index: number, role: string, name: string, extra: Partial<PageElement> = {}): PageElement => ({
  index,
  role,
  name,
  offscreen: false,
  password: false,
  ...extra,
});
const PAGE: BrowserPage = {
  window: 42,
  browser: 'firefox',
  title: 'Warframe - Wikipedia',
  elements: [
    el(0, 'field', 'Search Wikipedia'),
    el(1, 'button', 'Search'),
    el(2, 'link', 'Digital Extremes'),
    el(3, 'link', 'Digital Extremes', { offscreen: true }),
    el(4, 'link', 'Excalibur', { offscreen: true }),
    el(5, 'field', 'Password', { password: true }),
    el(6, 'button', 'Place order'),
    el(7, 'field', 'Message'),
  ],
};

function setup(answer = true, page: BrowserPage | { error: string } | null = PAGE) {
  const acts: PageAction[] = [];
  const asked: string[] = [];
  const inspector = {
    id: 'fake',
    getForegroundWindow: async () => null,
    readPage: async () => page,
    actOnPage: async (action: PageAction) => {
      acts.push(action);
      return { ok: true as const };
    },
  };
  const registry = new ToolRegistry();
  registerBrowserPageTool(registry, inspector);
  const run = (input: Record<string, unknown>) =>
    registry.get('browser_page')!.execute(input, {
      confirm: async (message) => {
        asked.push(message);
        return answer;
      },
    });
  return { acts, asked, run };
}

describe('matching page controls', () => {
  it('prefers an exact name and on-screen controls', () => {
    expect(matchElements(PAGE.elements, 'search').map((e) => e.index)).toEqual([1]);
    expect(matchElements(PAGE.elements, 'digital extremes').map((e) => e.index)).toEqual([2]);
    expect(matchElements(PAGE.elements, 'excal').map((e) => e.index)).toEqual([4]);
  });
});

describe('browser_page', () => {
  it('reads the controls on screen and counts the rest', async () => {
    const { output } = await setup().run({ action: 'read' });
    expect(output).toContain('[0] field "Search Wikipedia"');
    expect(output).not.toContain('Excalibur');
    expect(output).toContain('2 more off screen');
  });

  it('clicks a control by name, checked against its place on the page', async () => {
    const { acts, run } = setup();
    expect((await run({ action: 'click', target: 'Digital Extremes' })).ok).toBe(true);
    expect(acts).toEqual([{ window: 42, action: 'click', index: 2, name: 'Digital Extremes' }]);
  });

  it('asks before clicks that buy or send, and stops on a no', async () => {
    const { acts, asked, run } = setup(false);
    const result = await run({ action: 'click', target: 'place order' });
    expect(asked).toEqual(['Click "Place order" on "Warframe - Wikipedia"?']);
    expect(result.error).toBe('The user said no.');
    expect(acts).toEqual([]);
  });

  it('types into a field; Enter in a search box needs no question, elsewhere it does', async () => {
    const { acts, asked, run } = setup();
    await run({ action: 'type', target: 'search wikipedia', text: 'Excalibur', submit: true });
    expect(asked).toEqual([]);
    await run({ action: 'type', target: 'message', text: 'hi', submit: true });
    expect(asked).toHaveLength(1);
    expect(acts.map((a) => a.action)).toEqual(['type', 'type']);
  });

  it('never types into password fields', async () => {
    const { acts, run } = setup();
    expect((await run({ action: 'type', target: 'password', text: 'x' })).error).toMatch(/password/);
    expect(acts).toEqual([]);
  });

  it('lists candidates instead of guessing', async () => {
    const { acts, run } = setup();
    const result = await run({ action: 'type', text: 'x' });
    expect(result.error).toContain('More than one control fits "a text field"');
    expect((await run({ action: 'click', target: 'spaceship' })).error).toContain('Nothing on the page is called "spaceship"');
    expect(acts).toEqual([]);
  });

  it('scrolls the page or to a control', async () => {
    const { acts, run } = setup();
    await run({ action: 'scroll' });
    await run({ action: 'scroll', target: 'Excalibur' });
    expect(acts).toEqual([
      { window: 42, action: 'scroll', direction: 'down' },
      { window: 42, action: 'scrollto', index: 4, name: 'Excalibur' },
    ]);
  });

  it('passes on the reason a page could not be read', async () => {
    expect((await setup(true, { error: 'No browser page is showing.' }).run({ action: 'read' })).error).toBe('No browser page is showing.');
  });
});

describe('page answers from the helper', () => {
  it('parses a page and its controls', () => {
    expect(
      parseBrowserPage('{"ok":true,"window":5,"browser":"firefox","title":"T","elements":[{"i":0,"role":"link","name":"A","offscreen":false,"password":false}]}'),
    ).toEqual({ window: 5, browser: 'firefox', title: 'T', elements: [{ index: 0, role: 'link', name: 'A', offscreen: false, password: false }] });
    expect(parseBrowserPage('{"ok":false,"error":"nope"}')).toEqual({ error: 'nope' });
    expect(parseBrowserPage('null')).toBeNull();
  });
});

describe('the window helper script', () => {
  it('is plain ASCII, so Windows PowerShell reads the file the same way it was written', () => {
    expect(/^[\x00-\x7f]*$/.test(SERVER_SCRIPT)).toBe(true);
  });
});
