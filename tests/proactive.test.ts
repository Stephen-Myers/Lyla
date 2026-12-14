import { describe, expect, it } from 'vitest';
import {
  ActivityTracker,
  adjustWeight,
  gateReason,
  isBrushOff,
  pickMusingTopic,
  remarksPerHour,
  screensAlike,
  type ActivitySample,
  type GateInput,
  type ProactiveTrigger,
} from '../core/proactiveRules';
import { decideLocally, decidePrompt, type DecideInput } from '../core/proactiveModel';

const MIN = 60_000;
const at = (h: number, m = 0) => new Date(2026, 11, 13, h, m).getTime();

function sample(now: number, processName = 'code', title = 'app.ts - code', extra: Partial<ActivitySample> = {}): ActivitySample {
  return { now, foreground: { processName, title, processId: 50 }, idleMs: 0, locked: false, ownPid: 1, ...extra };
}

/** Observe one sample per step from `from` to `to` (inclusive) and collect the triggers. */
function walk(t: ActivityTracker, from: number, to: number, make: (now: number) => ActivitySample, step = MIN) {
  const out: Array<{ at: number; trigger: ProactiveTrigger }> = [];
  for (let now = from; now <= to; now += step) {
    const trigger = t.observe(make(now));
    if (trigger) out.push({ at: now, trigger });
  }
  return out;
}

describe('proactive rules', () => {
  it('app_switch fires once after 2 min in a new app', () => {
    const t = new ActivityTracker(() => 0.5);
    const t0 = at(13);
    walk(t, t0, t0 + 5 * MIN, (now) => sample(now, 'code'));
    const got = walk(t, t0 + 6 * MIN, t0 + 12 * MIN, (now) => sample(now, 'Chrome', 'News'));
    expect(got).toHaveLength(1);
    expect(got[0]!.at).toBe(t0 + 8 * MIN);
    expect(got[0]!.trigger).toMatchObject({ kind: 'app_switch', app: 'chrome', topic: 'chrome', glance: true });
  });

  it('the first app seen at startup is not a switch', () => {
    const t = new ActivityTracker(() => 0.5);
    expect(walk(t, at(13), at(13, 10), (now) => sample(now, 'code'))).toEqual([]);
  });

  it("LYLA's own window (processId === ownPid) neither switches nor resets the stretch", () => {
    const t = new ActivityTracker(() => 0.99);
    const t0 = at(13);
    const own = (now: number) => sample(now, 'electron', 'LYLA', { foreground: { processName: 'electron', title: 'LYLA', processId: 1 } });
    walk(t, t0, t0 + 5 * MIN, (now) => sample(now, 'code'));
    expect(walk(t, t0 + 6 * MIN, t0 + 10 * MIN, own)).toEqual([]);
    const got = walk(t, t0 + 11 * MIN, t0 + 46 * MIN, (now) => sample(now, 'code'));
    expect(got.map((g) => g.trigger.kind)).toEqual(['long_stretch']);
    expect(got[0]!.at).toBe(t0 + 45 * MIN);
  });

  it('long_stretch fires once at 45 min in one app', () => {
    const t = new ActivityTracker(() => 0.99);
    const t0 = at(13);
    const got = walk(t, t0, t0 + 55 * MIN, (now) => sample(now, 'code'));
    expect(got).toHaveLength(1);
    expect(got[0]!.at).toBe(t0 + 45 * MIN);
    expect(got[0]!.trigger).toMatchObject({ kind: 'long_stretch', app: 'code', glance: true });
  });

  it('error_title fires for "Build failed - code" once per title; "Errors.txt" (no whole word) does not fire', () => {
    const t = new ActivityTracker(() => 0.5);
    const t0 = at(13);
    expect(t.observe(sample(t0, 'code', 'app.ts - code'))).toBeNull();
    expect(t.observe(sample(t0 + 1000, 'code', 'Build failed - code'))).toMatchObject({
      kind: 'error_title',
      app: 'code',
      title: 'Build failed - code',
      topic: 'code:Build failed - code',
      glance: true,
    });
    expect(t.observe(sample(t0 + 2000, 'code', 'Build failed - code'))).toBeNull();
    expect(t.observe(sample(t0 + 3000, 'notepad', 'Errors.txt - Notepad'))).toBeNull();
  });

  it('back fires after 10 min idle when input returns, with "back after 12 min away" in detail', () => {
    const t = new ActivityTracker(() => 0.5);
    const t0 = at(13);
    walk(t, t0, t0 + 5 * MIN, (now) => sample(now));
    const idle = walk(t, t0 + 6 * MIN, t0 + 16 * MIN, (now) => sample(now, 'code', 'app.ts - code', { idleMs: now - (t0 + 5 * MIN) }));
    expect(idle).toEqual([]);
    const back = t.observe(sample(t0 + 17 * MIN));
    expect(back).toMatchObject({ kind: 'back', topic: 'back', glance: false });
    expect(back!.detail).toContain('back after 12 min away');
  });

  it('back fires after a lock longer than 10 min', () => {
    const t = new ActivityTracker(() => 0.5);
    const t0 = at(13);
    walk(t, t0, t0 + 5 * MIN, (now) => sample(now));
    expect(walk(t, t0 + 6 * MIN, t0 + 20 * MIN, (now) => ({ ...sample(now), foreground: null, locked: true }))).toEqual([]);
    const back = t.observe(sample(t0 + 21 * MIN));
    expect(back).toMatchObject({ kind: 'back' });
    expect(back!.detail).toContain('back after 15 min away');
  });

  it('a sleep gap gives one back trigger, and no long_stretch or musing on the next samples', () => {
    const t = new ActivityTracker(() => 0.5);
    const t0 = at(13);
    walk(t, t0, t0 + 5 * MIN, (now) => sample(now));
    const back = t.observe(sample(t0 + 65 * MIN));
    expect(back).toMatchObject({ kind: 'back' });
    expect(back!.detail).toContain('back after 60 min away');
    expect(walk(t, t0 + 66 * MIN, t0 + 90 * MIN, (now) => sample(now))).toEqual([]);
  });

  it('the first input in the morning window is time_of_day, which also absorbs back', () => {
    const t = new ActivityTracker(() => 0.99);
    walk(t, at(4), at(4, 10), (now) => sample(now));
    const lastInput = at(4, 10);
    expect(walk(t, at(4, 11), at(7, 59), (now) => sample(now, 'code', 'app.ts - code', { idleMs: now - lastInput }))).toEqual([]);
    const morning = t.observe(sample(at(8)));
    expect(morning).toMatchObject({ kind: 'time_of_day', topic: 'morning', glance: false });
    expect(morning!.detail).toContain('back after');
    const later = walk(t, at(8, 1), at(9), (now) => sample(now));
    expect(later.filter((g) => g.trigger.kind === 'time_of_day' || g.trigger.kind === 'back')).toEqual([]);
  });

  it('musing fires at 40 min with random() = 0.5, only when present', () => {
    const t = new ActivityTracker(() => 0.5);
    const got = walk(t, at(13), at(13, 44), (now) => sample(now));
    expect(got).toHaveLength(1);
    expect(got[0]!.at).toBe(at(13, 40));
    expect(got[0]!.trigger).toMatchObject({ kind: 'musing', glance: false });

    const away = new ActivityTracker(() => 0.5);
    const reading = walk(away, at(13), at(13, 44), (now) => sample(now, 'code', 'app.ts - code', { idleMs: 6000 }));
    expect(reading.filter((g) => g.trigger.kind === 'musing')).toEqual([]);
  });

  it('gateReason allows a clean case and names each blocker', () => {
    const now = at(13);
    const ok: GateInput = {
      now,
      proactivity: 50,
      quiet: false,
      busy: false,
      lastUserMessageAt: 0,
      idleMs: 5000,
      remarkTimes: [],
      topicBlockedUntil: undefined,
      weight: 1,
      roll: 0.99,
    };
    expect(gateReason(ok)).toBeNull();
    const blocked: Array<Partial<GateInput>> = [
      { proactivity: 0 },
      { quiet: true },
      { busy: true },
      { lastUserMessageAt: now - 4 * MIN },
      { idleMs: 1000 },
      { remarkTimes: [now - 9 * MIN] },
      { remarkTimes: [now - 50 * MIN, now - 30 * MIN] },
      { topicBlockedUntil: now + MIN },
      { weight: 0.5, roll: 0.6 },
    ];
    for (const change of blocked) {
      expect(gateReason({ ...ok, ...change }), JSON.stringify(change)).toEqual(expect.any(String));
    }
  });

  it('remarksPerHour: 0→0, 1→1, 50→2, 100→6', () => {
    expect(remarksPerHour(0)).toBe(0);
    expect(remarksPerHour(1)).toBe(1);
    expect(remarksPerHour(50)).toBe(2);
    expect(remarksPerHour(100)).toBe(6);
  });

  it('adjustWeight clamps to 0.2..1', () => {
    expect(adjustWeight(1, 'replied')).toBe(1);
    expect(adjustWeight(1, 'ignored')).toBe(0.95);
    expect(adjustWeight(0.4, 'brushed_off')).toBe(0.2);
    expect(adjustWeight(0.95, 'replied')).toBe(1);
    expect(adjustWeight(1, 'brushed_off')).toBe(0.7);
  });

  it('isBrushOff matches short brush-offs only', () => {
    for (const text of ['not now', 'shh', 'Later!', 'be quiet please', 'not interested']) {
      expect(isBrushOff(text), text).toBe(true);
    }
    for (const text of ["I'll fix it later, but yes the build broke", 'stop sign ahead of the bridge on my commute']) {
      expect(isBrushOff(text), text).toBe(false);
    }
  });

  it('screensAlike: mean byte diff ≤ 4 is alike; different lengths or a missing side is not', () => {
    const a = new Uint8Array([10, 10, 10, 10]);
    expect(screensAlike(a, new Uint8Array([14, 14, 14, 14]))).toBe(true);
    expect(screensAlike(a, new Uint8Array([15, 15, 15, 15]))).toBe(false);
    expect(screensAlike(a, new Uint8Array([10, 10, 10]))).toBe(false);
    expect(screensAlike(a, undefined)).toBe(false);
  });

  it('pickMusingTopic prefers unraised open threads, then facts, else null', () => {
    expect(pickMusingTopic(['learn Japanese'], ['likes coffee'], new Set())).toEqual({
      topic: 'thread:learn Japanese',
      detail: 'open thread: learn Japanese',
    });
    expect(pickMusingTopic(['learn Japanese'], ['likes coffee'], new Set(['thread:learn Japanese']))?.topic).toBe(
      'fact:likes coffee',
    );
    expect(pickMusingTopic(['a'], ['b'], new Set(['thread:a', 'fact:b']))).toBeNull();
  });
});

describe('local decision', () => {
  const input: DecideInput = {
    trigger: {
      kind: 'error_title',
      topic: 'code:Build failed - code',
      app: 'code',
      title: 'Build failed - code',
      detail: 'error in the window title: Build failed - code',
      glance: true,
    },
    image: { bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg' },
    localTime: 'Sunday 13 December, 13:05',
    userName: 'Sam',
    facts: ['works in TypeScript'],
    recentRemarks: [{ text: 'Nice playlist.', agoMin: 30 }],
  };

  function fakeFetch(content: string, status = 200) {
    const calls: Array<{ url: string; body: Record<string, any> }> = [];
    const fn = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response(status === 200 ? JSON.stringify({ message: { content } }) : 'model not found', { status });
    }) as unknown as typeof fetch;
    return { fn, calls };
  }
  const opts = (fn: typeof fetch) => ({ baseUrl: 'http://127.0.0.1:11434/v1/', model: 'gemma4:12b', fetch: fn });

  it('posts to /api/chat with keep_alive 1m, no streaming, a schema and the image', async () => {
    const { fn, calls } = fakeFetch('{"speak":false,"about":""}');
    await decideLocally(input, opts(fn));
    expect(calls[0]!.url).toBe('http://127.0.0.1:11434/api/chat');
    const body = calls[0]!.body;
    expect(body).toMatchObject({ model: 'gemma4:12b', stream: false, keep_alive: '1m' });
    expect(body.format.type).toBe('object');
    expect(body.messages[0].images[0]).toBe(Buffer.from([1, 2, 3]).toString('base64'));
  });

  it('sends no images key when there is no image', async () => {
    const { fn, calls } = fakeFetch('{"speak":false,"about":""}');
    await decideLocally({ ...input, image: null }, opts(fn));
    expect('images' in calls[0]!.body.messages[0]).toBe(false);
  });

  it('returns the decision', async () => {
    const { fn } = fakeFetch('{"speak":true,"about":"the build failed on a missing price field"}');
    await expect(decideLocally(input, opts(fn))).resolves.toEqual({
      speak: true,
      about: 'the build failed on a missing price field',
    });
  });

  it('treats speak with a blank about as quiet', async () => {
    const { fn } = fakeFetch('{"speak":true,"about":"  "}');
    await expect(decideLocally(input, opts(fn))).resolves.toEqual({ speak: false, about: '' });
  });

  it('throws on HTTP 404 (model not pulled), on non-JSON content, on a missing speak and on a network error', async () => {
    await expect(decideLocally(input, opts(fakeFetch('', 404).fn))).rejects.toThrow(/404/);
    await expect(decideLocally(input, opts(fakeFetch('sure, say hi').fn))).rejects.toThrow();
    await expect(decideLocally(input, opts(fakeFetch('{"about":"x"}').fn))).rejects.toThrow();
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(decideLocally(input, opts(down))).rejects.toThrow(/fetch failed/);
  });

  it('the prompt carries the trigger, app, title, time, name, facts and recent remarks, and says quiet is normal', () => {
    const prompt = decidePrompt(input);
    for (const part of [
      input.trigger.detail,
      'code',
      'Build failed - code',
      input.localTime,
      'Sam',
      'works in TypeScript',
      'Nice playlist.',
    ]) {
      expect(prompt).toContain(part);
    }
    expect(prompt).toMatch(/quiet/i);
  });
});
