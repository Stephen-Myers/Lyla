import { describe, expect, it } from 'vitest';
import {
  isFullscreen,
  micInUse,
  overlayPosition,
  shouldBeQuiet,
} from '../electron/main/companionRules';
import type { ForegroundWindow } from '../vision/window/inspector';
import { parseMicEntries, WindowsWindowInspector } from '../vision/window/windows';

const screenA = { x: 0, y: 0, width: 1920, height: 1080 };
const screenB = { x: 1920, y: 0, width: 1920, height: 1080 };

function fg(processName: string, bounds = screenA, processId = 100): ForegroundWindow {
  return { title: 'x', processName, processId, exePath: null, bounds };
}

const base = { dnd: false, micInUse: false, displayRects: [screenA], allowApps: [] as string[], ownPid: 1 };

describe('fullscreen test', () => {
  it('exact display bounds are fullscreen', () => {
    expect(isFullscreen(screenA, [screenA])).toBe(true);
    expect(isFullscreen(screenB, [screenA, screenB])).toBe(true);
  });

  it('maximized window is not fullscreen', () => {
    expect(isFullscreen({ x: -8, y: -8, width: 1936, height: 1096 }, [screenA])).toBe(false);
  });

  it('matches physical bounds', () => {
    const physical = { x: 0, y: 0, width: 2880, height: 1620 };
    expect(isFullscreen(physical, [screenA, physical])).toBe(true);
  });
});

describe('quiet decision', () => {
  it('a fullscreen app makes LYLA quiet', () => {
    expect(shouldBeQuiet({ ...base, foreground: fg('vlc') })).toBe(true);
  });

  it('explorer is never fullscreen', () => {
    expect(shouldBeQuiet({ ...base, foreground: fg('explorer') })).toBe(false);
  });

  it('own window', () => {
    expect(shouldBeQuiet({ ...base, foreground: fg('electron', screenA, 1) })).toBe(false);
  });

  it('allow list', () => {
    expect(shouldBeQuiet({ ...base, allowApps: ['RetroArch.exe'], foreground: fg('retroarch') })).toBe(false);
    expect(shouldBeQuiet({ ...base, allowApps: [], foreground: fg('retroarch') })).toBe(true);
  });

  it('helper failure', () => {
    expect(shouldBeQuiet({ ...base, foreground: null })).toBe(false);
    expect(shouldBeQuiet({ ...base, dnd: true, foreground: null })).toBe(true);
  });

  it('mic in use makes LYLA quiet', () => {
    expect(shouldBeQuiet({ ...base, micInUse: true, foreground: null })).toBe(true);
  });
});

describe('microphone', () => {
  const own = 'C:\\LYLA\\LYLA.exe';
  it('own mic', () => {
    const mine = { app: 'C:#LYLA#LYLA.exe', start: 5, stop: 0 };
    expect(micInUse([mine], own)).toBe(false);
    expect(micInUse([mine, { app: 'C:#Program Files#Zoom#bin#Zoom.exe', start: 5, stop: 0 }], own)).toBe(true);
    expect(micInUse([{ app: 'Zoom.exe', start: 5, stop: 9 }], own)).toBe(false);
    expect(micInUse(null, own)).toBe(false);
  });
});

describe('overlay position', () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1040 };
  const size = { width: 340, height: 260 };
  it('keeps a saved spot that is still on a screen', () => {
    expect(overlayPosition({ x: 2500, y: 300 }, [primary, screenB], primary, size)).toEqual({ x: 2500, y: 300 });
  });

  it('falls back to the primary screen when the saved screen is gone', () => {
    expect(overlayPosition({ x: 5000, y: 0 }, [primary], primary, size)).toEqual({ x: 1556, y: 756 });
    expect(overlayPosition(null, [primary], primary, size)).toEqual({ x: 1556, y: 756 });
  });
});

describe('microphone query', () => {
  it('parses the helper answer', () => {
    expect(parseMicEntries('[{"app":"a","start":1,"stop":0}]')).toEqual([{ app: 'a', start: 1, stop: 0 }]);
    expect(parseMicEntries('[]')).toEqual([]);
    expect(parseMicEntries(null)).toBeNull();
    expect(parseMicEntries('nope')).toBeNull();
  });

  it.skipIf(process.platform !== 'win32')(
    'asks the same helper for mic users and the foreground window',
    async () => {
      const inspector = new WindowsWindowInspector();
      try {
        const users = await inspector.getMicrophoneUsers();
        expect(Array.isArray(users)).toBe(true);
        const child = (inspector as unknown as { child: unknown }).child;
        await inspector.getForegroundWindow();
        expect((inspector as unknown as { child: unknown }).child).toBe(child);
      } finally {
        inspector.dispose();
      }
    },
    20_000,
  );
});

describe('helper script', () => {
  it('keeps backslashes in the registry path', async () => {
    const { SERVER_SCRIPT } = await import('../vision/window/windows');
    expect(SERVER_SCRIPT).toContain('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager');
    expect(SERVER_SCRIPT).toContain('$base\\NonPackaged');
  });
});
