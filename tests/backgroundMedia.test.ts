import { describe, expect, it, vi } from 'vitest';
import { ProactiveEngine, type ProactiveDeps } from '../core/proactive';
import {
  ActivityTracker,
  mediaAppName,
  mediaContext,
  nowPlaying,
  type ActivitySample,
  type NowPlaying,
} from '../core/proactiveRules';
import { parseMediaSessions } from '../vision/window/windows';

const MIN = 60_000;
const t0 = new Date(2026, 11, 15, 22, 0).getTime();
const netflix: NowPlaying = { app: 'firefox', title: 'Netflix', artist: '', window: null, inFocus: false };

const sample = (now: number, media: NowPlaying[], processName = 'warframe'): ActivitySample => ({
  now,
  foreground: { processName, title: processName, processId: 50 },
  idleMs: 0,
  locked: false,
  ownPid: 1,
  media,
});

/** Background media triggers seen, one sample a minute. */
function remarks(t: ActivityTracker, from: number, to: number, media: (now: number) => NowPlaying[]) {
  const out: Array<{ min: number; topic: string; detail: string }> = [];
  for (let now = from; now <= to; now += MIN) {
    const trigger = t.observe(sample(now, media(now)));
    if (trigger?.kind === 'background_media') out.push({ min: (now - t0) / MIN, topic: trigger.topic, detail: trigger.detail });
  }
  return out;
}

describe('what is playing', () => {
  it('names the app the way process names do', () => {
    expect(mediaAppName('308046B0AF4A39CB')).toBe('firefox');
    expect(mediaAppName('Chrome')).toBe('chrome');
    expect(mediaAppName('MSEdge')).toBe('msedge');
    expect(mediaAppName('Spotify.exe')).toBe('spotify');
  });

  it('counts a show as in focus only when its player is in front showing it', () => {
    const sessions = [{ app: '308046B0AF4A39CB', playing: true, title: 'Netflix', artist: '' }];
    const fg = (title: string) => ({ processName: 'firefox', title, processId: 9 });
    expect(nowPlaying(sessions, null, fg('Netflix — Mozilla Firefox'))[0]!.inFocus).toBe(true);
    expect(nowPlaying(sessions, null, fg('GitHub — Mozilla Firefox'))[0]!.inFocus).toBe(false);
    expect(nowPlaying(sessions, null, { processName: 'Warframe', title: 'Warframe', processId: 3 })[0]!.inFocus).toBe(false);
  });

  it('skips paused players and falls back to the window title when there is no media title', () => {
    const sessions = [
      { app: 'Spotify.exe', playing: false, title: 'Song', artist: 'Band' },
      { app: 'vlc', playing: true, title: '', artist: '' },
    ];
    const got = nowPlaying(sessions, [{ process: 'vlc', title: 'episode6.mkv - VLC media player' }], null);
    expect(got).toEqual([{ app: 'vlc', title: '', artist: '', window: 'episode6.mkv - VLC media player', inFocus: false }]);
    expect(mediaContext(got)).toContain('the window "episode6.mkv - VLC media player" in vlc (in the background)');
    expect(mediaContext([])).toBe('');
  });

  it("reads the helper's answer", () => {
    expect(parseMediaSessions('[{"app":"Chrome","playing":true,"title":"Lofi","artist":"Girl"}]')).toEqual([
      { app: 'Chrome', playing: true, title: 'Lofi', artist: 'Girl' },
    ]);
    expect(parseMediaSessions('null')).toBeNull();
    expect(parseMediaSessions('nonsense')).toBeNull();
  });
});

describe('speaking up about background media', () => {
  it('once after 2 min out of sight, once more at 45 min', () => {
    const got = remarks(new ActivityTracker(() => 0.99), t0, t0 + 60 * MIN, () => [netflix]);
    expect(got.map((g) => g.topic)).toEqual(['media:firefox:Netflix:new', 'media:firefox:Netflix:long']);
    expect(got[0]!.min).toBeGreaterThanOrEqual(2);
    expect(got[0]!.min).toBeLessThan(4);
    expect(got[1]!.min).toBeGreaterThanOrEqual(45);
    expect(got[0]!.detail).toBe('"Netflix" has been playing in firefox in the background for 2 min while the user is in warframe');
  });

  it('never while you are watching it in front', () => {
    const got = remarks(new ActivityTracker(() => 0.99), t0, t0 + 60 * MIN, () => [{ ...netflix, inFocus: true }]);
    expect(got).toEqual([]);
  });

  it('a long pause makes it new again; a short one does not', () => {
    const t = new ActivityTracker(() => 0.99);
    const media = (now: number) => {
      const min = (now - t0) / MIN;
      return (min >= 5 && min < 7) || (min >= 10 && min < 20) ? [] : [netflix];
    };
    // Playing 0–5, a 3 min pause (kept), stopped 10–20 (gone), playing again from 20.
    const got = remarks(t, t0, t0 + 30 * MIN, media);
    expect(got.map((g) => g.min)).toEqual([2, 22]);
  });
});

describe('the vision exclusion list', () => {
  it('keeps an excluded player out of background remarks', async () => {
    let clock = t0;
    const decide = vi.fn(async () => ({ speak: false, about: '' }));
    const deps: ProactiveDeps = {
      settings: () => ({ proactivity: 100, localModel: 'gemma', ollamaUrl: 'http://127.0.0.1:11434', userName: '' }),
      busy: () => false,
      glance: vi.fn(async () => null),
      decide,
      write: vi.fn(async () => ''),
      deliver: vi.fn(),
      facts: () => [],
      excluded: (app) => app === 'firefox',
      musingSources: () => ({ threads: [], facts: [] }),
      loadState: () => null,
      saveState: () => {},
      now: () => clock,
      random: () => 0,
    };
    const engine = new ProactiveEngine(deps);
    for (; clock <= t0 + 10 * MIN; clock += MIN) {
      engine.observe({ ...sample(clock, [netflix]), idleMs: 4000, quiet: false });
      await engine.settled();
    }
    const kinds = decide.mock.calls.map((c) => (c as unknown as [{ trigger: { kind: string } }])[0].trigger.kind);
    expect(kinds).not.toContain('background_media');
  });
});
