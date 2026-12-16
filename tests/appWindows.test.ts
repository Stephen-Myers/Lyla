import { describe, expect, it } from 'vitest';
import { matchWindows, registerAppWindowTool } from '../tools/appWindows';
import { ToolRegistry } from '../tools/types';
import type { AppWindow, WindowAction } from '../vision/window/inspector';
import { parseAppWindows, parseWindowAction } from '../vision/window/windows';

const OWN = 100;
const win = (window: number, process: string, title: string, processId = window): AppWindow => ({
  window,
  process,
  processId,
  title,
  minimized: false,
});
const WINDOWS = [
  win(1, 'Spotify', 'Spotify Premium'),
  win(2, 'Warframe.x64', 'Warframe'),
  win(3, 'firefox', 'Warframe Market - Mozilla Firefox', 30),
  win(4, 'firefox', 'Netflix - Mozilla Firefox', 30),
  win(5, 'notepad', 'notes.txt - Notepad'),
  win(6, 'LYLA', 'LYLA', OWN),
];

describe('matching windows', () => {
  it('prefers the program name, then the title', () => {
    expect(matchWindows(WINDOWS, 'warframe').map((w) => w.window)).toEqual([2]);
    expect(matchWindows(WINDOWS, 'netflix').map((w) => w.window)).toEqual([4]);
    expect(matchWindows(WINDOWS, 'Firefox').map((w) => w.window)).toEqual([3, 4]);
    expect(matchWindows(WINDOWS, 'discord')).toEqual([]);
  });
});

function setup(opts: { stayOpen?: number[]; fail?: number[] } = {}) {
  const calls: Array<[number, WindowAction]> = [];
  let open = [...WINDOWS];
  const inspector = {
    id: 'fake',
    getForegroundWindow: async () => null,
    listWindows: async () => open,
    setWindow: async (window: number, action: WindowAction) => {
      calls.push([window, action]);
      if (opts.fail?.includes(window)) return { ok: false as const, error: 'refused' };
      if (action === 'close' && !opts.stayOpen?.includes(window)) open = open.filter((w) => w.window !== window);
      return { ok: true as const };
    },
  };
  const registry = new ToolRegistry();
  registerAppWindowTool(registry, inspector, { ownPid: OWN, wait: async () => {} });
  const run = (action: WindowAction, app: string) =>
    registry.get('manage_window')!.execute({ action, app }, { confirm: async () => true });
  return { calls, run };
}

describe('manage_window', () => {
  it('minimizes every window of the named app', async () => {
    const { calls, run } = setup();
    const result = await run('minimize', 'firefox');
    expect(calls).toEqual([
      [3, 'minimize'],
      [4, 'minimize'],
    ]);
    expect(result.output).toBe('Minimized firefox (2 windows).');
  });

  it('closes and says when the app is still open asking to save', async () => {
    expect((await setup().run('close', 'spotify')).output).toBe('Closed Spotify.');
    const unsaved = await setup({ stayOpen: [5] }).run('close', 'notepad');
    expect(unsaved.ok).toBe(true);
    expect(unsaved.output).toContain('still open, probably asking whether to save');
  });

  it('lists windows instead of guessing when the name fits several apps or none', async () => {
    const { calls, run } = setup();
    const several = await run('close', 'frame');
    expect(several.error).toContain('"frame" fits more than one app');
    const none = await run('close', 'discord');
    expect(none.error).toContain('No open window matches "discord"');
    expect(none.error).toContain('"Spotify Premium" (Spotify)');
    expect(calls).toEqual([]);
  });

  it('never touches her own windows', async () => {
    const { calls, run } = setup();
    expect((await run('close', 'lyla')).ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it('reports a refused window plainly', async () => {
    const result = await setup({ fail: [1] }).run('minimize', 'spotify');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('refused');
  });
});

describe('helper answers', () => {
  it('parses windows and action results', () => {
    expect(parseAppWindows('[{"window":9,"process":"Spotify","processId":4,"title":"Spotify","minimized":true},{"window":0}]')).toEqual([
      { window: 9, process: 'Spotify', processId: 4, title: 'Spotify', minimized: true },
    ]);
    expect(parseWindowAction('{"ok":true}')).toEqual({ ok: true });
    expect(parseWindowAction('{"ok":false,"error":"gone"}')).toEqual({ ok: false, error: 'gone' });
    expect(parseWindowAction('null')).toBeNull();
  });
});
