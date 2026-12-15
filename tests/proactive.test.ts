import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG, mergeConfig } from '../config/defaults';
import { LylaAssistant } from '../core/assistant';
import type { MemoryStore } from '../core/memory';
import { logger } from '../core/logging';
import { ProactiveEngine, type ProactiveDeps } from '../core/proactive';
import type { CaptureResult } from '../vision/types';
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

  it('asks for the answer without thinking first', async () => {
    // Thinking ran 250 to 1,600 tokens per decision on gemma4 and sometimes left no readable answer.
    const { fn, calls } = fakeFetch('{"speak":false,"about":""}');
    await decideLocally(input, opts(fn));
    expect(calls[0]!.body.think).toBe(false);
  });

  it('an unreadable answer is quoted in the error, so the log shows what came back', async () => {
    const { fn } = fakeFetch('Sure! The user seems busy.');
    await expect(decideLocally(input, opts(fn))).rejects.toThrow(/Sure! The user seems busy\./);
  });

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

describe('proactive engine', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  }

  function harness(over: Partial<ProactiveDeps> = {}, start = at(13)) {
    let clock = start;
    let thumbSeed = 0;
    const state = new Map<string, string>();
    const deliver = vi.fn();
    const decide = vi.fn(async (_input: DecideInput, _opts: { baseUrl: string; model: string }) => ({
      speak: true,
      about: 'the build failed',
    }));
    const write = vi.fn(async (_about: string, _signal: AbortSignal) => 'Build trouble?');
    const glance = vi.fn(async () => ({
      capture: { thumb: new Uint8Array([(thumbSeed += 50) % 256, 0, 0, 0]) } as unknown as CaptureResult,
      image: { bytes: Buffer.from([1]), mimeType: 'image/jpeg' as const, width: 1, height: 1 },
    }));
    const deps: ProactiveDeps = {
      settings: () => ({ proactivity: 50, localModel: 'gemma4:12b', ollamaUrl: 'http://127.0.0.1:11434', userName: 'Sam' }),
      busy: () => false,
      glance,
      decide,
      write,
      deliver,
      facts: () => ['works in TypeScript'],
      excluded: () => false,
      musingSources: () => ({ threads: [], facts: [] }),
      loadState: (k) => state.get(k) ?? null,
      saveState: (k, v) => void state.set(k, v),
      now: () => clock,
      random: () => 0,
      ...over,
    };
    const engine = new ProactiveEngine(deps);
    /** idleMs 4000: at the PC (under 5 s) and past the 3 s typing lull. */
    const feed = (title = 'Build failed - code', extra: Partial<ActivitySample & { quiet: boolean }> = {}, app = 'code') =>
      engine.observe({ ...sample(clock, app, title, { idleMs: 4000 }), quiet: false, ...extra });
    const weights = () => JSON.parse(state.get('proactive_weights') ?? '{}') as Record<string, number>;
    // The spies in effect, overrides included.
    return {
      engine,
      state,
      deliver: deps.deliver as typeof deliver,
      decide: deps.decide as typeof decide,
      write: deps.write as typeof write,
      glance: deps.glance as typeof glance,
      feed,
      weights,
      advance: (ms: number) => void (clock += ms),
    };
  }

  /** First sample, then an error title one second later. */
  async function remark(h: ReturnType<typeof harness>, title = 'Build failed - code') {
    h.feed('app.ts - code');
    h.advance(1000);
    h.feed(title);
    await h.engine.settled();
  }

  it('error title → glance → decide → write → deliver', async () => {
    const h = harness();
    await remark(h);
    expect(h.deliver).toHaveBeenCalledWith('Build trouble?');
    expect(h.glance).toHaveBeenCalledTimes(1);
    const [input, opts] = h.decide.mock.calls[0]!;
    expect(input).toMatchObject({ trigger: { kind: 'error_title' }, facts: ['works in TypeScript'], userName: 'Sam' });
    expect(input.image).not.toBeNull();
    expect(opts).toMatchObject({ baseUrl: 'http://127.0.0.1:11434', model: 'gemma4:12b' });
    expect(h.write.mock.calls[0]![0]).toBe('the build failed');
  });

  it('stays quiet when the model says no', async () => {
    const h = harness({ decide: vi.fn(async () => ({ speak: false, about: '' })) });
    await remark(h);
    expect(h.write).not.toHaveBeenCalled();
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it('does nothing while quiet, at proactivity 0, or with an empty localModel', async () => {
    const quiet = harness();
    quiet.feed('app.ts - code');
    quiet.feed('Build failed - code', { quiet: true });
    await quiet.engine.settled();
    const off = harness({ settings: () => ({ proactivity: 0, localModel: 'gemma4:12b', ollamaUrl: 'x', userName: '' }) });
    await remark(off);
    const noModel = harness({ settings: () => ({ proactivity: 50, localModel: ' ', ollamaUrl: 'x', userName: '' }) });
    await remark(noModel);
    for (const h of [quiet, off, noModel]) expect(h.glance).not.toHaveBeenCalled();
  });

  it('one trigger at a time: a second trigger during a slow decide is dropped', async () => {
    const slow = deferred<{ speak: boolean; about: string }>();
    const h = harness({ decide: vi.fn(() => slow.promise) });
    h.feed('app.ts - code');
    h.feed('Build failed - code');
    await vi.waitFor(() => expect(h.decide).toHaveBeenCalledTimes(1));
    h.feed('Exception thrown - code');
    slow.resolve({ speak: false, about: '' });
    await h.engine.settled();
    expect(h.decide).toHaveBeenCalledTimes(1);
  });

  it('drops the remark if another app is in front once the decision is back', async () => {
    const slow = deferred<{ speak: boolean; about: string }>();
    const h = harness({ decide: vi.fn(() => slow.promise) });
    h.feed('app.ts - code');
    h.feed('Build failed - code');
    await vi.waitFor(() => expect(h.decide).toHaveBeenCalledTimes(1));
    h.feed('News', {}, 'chrome');
    slow.resolve({ speak: true, about: 'the build failed' });
    await h.engine.settled();
    expect(h.write).not.toHaveBeenCalled();
  });

  it('drops the remark if busy() turns true before delivery', async () => {
    let busy = false;
    const h = harness({
      busy: () => busy,
      write: vi.fn(async () => {
        busy = true;
        return 'Build trouble?';
      }),
    });
    await remark(h);
    expect(h.write).toHaveBeenCalled();
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it('skips the model when the screen looks the same as the last glance of that app', async () => {
    const same = vi.fn(async () => ({
      capture: { thumb: new Uint8Array([9, 9, 9, 9]) } as unknown as CaptureResult,
      image: { bytes: Buffer.from([1]), mimeType: 'image/jpeg' as const, width: 1, height: 1 },
    }));
    const h = harness({ glance: same, decide: vi.fn(async () => ({ speak: false, about: '' })) });
    await remark(h);
    h.advance(6 * MIN);
    h.feed('Build failed again - code');
    await h.engine.settled();
    expect(same).toHaveBeenCalledTimes(2);
    expect(h.decide).toHaveBeenCalledTimes(1);
  });

  it('a decide error is logged, not thrown, and logged at most once per 10 min', async () => {
    const warn = vi.spyOn(logger, 'warn');
    try {
      const h = harness({ decide: vi.fn(async () => Promise.reject(new TypeError('fetch failed'))) });
      await remark(h);
      h.advance(6 * MIN);
      h.feed('Exception thrown - code');
      await h.engine.settled();
      expect(h.decide).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls.filter((c) => c[0] === 'proactive')).toHaveLength(1);
      expect(h.deliver).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('a reply within 3 min keeps the weight at 1', async () => {
    const h = harness();
    await remark(h);
    h.advance(60_000);
    h.engine.userMessage('yes it did, the price field');
    expect(h.weights().error_title).toBe(1);
  });

  it('a brush-off drops the weight to 0.7 and blocks the topic for 24 h', async () => {
    const h = harness({}, at(0, 30));
    h.feed('app.ts - code');
    h.advance(12 * MIN);
    h.feed('app.ts - code');
    await h.engine.settled();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    h.advance(MIN);
    h.engine.userMessage('not now');
    expect(h.weights().back).toBe(0.7);
    h.advance(4 * 60 * MIN);
    h.feed('app.ts - code');
    await h.engine.settled();
    expect(h.decide).toHaveBeenCalledTimes(1);
    h.advance(21 * 60 * MIN);
    h.feed('app.ts - code');
    await h.engine.settled();
    expect(h.decide).toHaveBeenCalledTimes(2);
  });

  it('no reply but input after the remark → 0.95; no input at all → unchanged', async () => {
    const seen = harness();
    await remark(seen);
    seen.advance(4 * MIN);
    seen.feed('app.ts - code', { idleMs: 1000 });
    expect(seen.weights().error_title).toBe(0.95);

    const gone = harness();
    await remark(gone);
    gone.advance(4 * MIN);
    gone.feed('app.ts - code', { idleMs: 4 * MIN + 10_000 });
    expect(gone.weights().error_title ?? 1).toBe(1);
  });

  it('a musing raises an unraised thread and saves it; with nothing to raise, nothing happens', async () => {
    const h = harness({ musingSources: () => ({ threads: ['learn Japanese'], facts: [] }) });
    for (let i = 0; i <= 21; i++) {
      h.feed('app.ts - code');
      h.advance(MIN);
    }
    await h.engine.settled();
    expect(h.glance).not.toHaveBeenCalled();
    expect(h.decide.mock.calls[0]![0].trigger).toMatchObject({
      kind: 'musing',
      topic: 'thread:learn Japanese',
      detail: 'open thread: learn Japanese',
    });
    expect(JSON.parse(h.state.get('proactive_raised') ?? '[]')).toEqual(['thread:learn Japanese']);

    const empty = harness();
    for (let i = 0; i <= 21; i++) {
      empty.feed('app.ts - code');
      empty.advance(MIN);
    }
    await empty.engine.settled();
    expect(empty.decide).not.toHaveBeenCalled();
  });
});

describe('assistant wiring', () => {
  const make = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-proactive-'));
    return new LylaAssistant(structuredClone(DEFAULT_CONFIG), { memoryPath: path.join(dir, 'mem.json') });
  };
  const inner = (a: LylaAssistant) =>
    a as unknown as { memory: MemoryStore; screens: { glance(): Promise<unknown> }; proactive: ProactiveEngine };

  it('defaults companion.localModel to gemma4:12b', () => {
    expect(mergeConfig({}).companion.localModel).toBe('gemma4:12b');
  });

  it('postRemark shows the remark and saves it to the conversation', () => {
    const a = make();
    a.postRemark('Build trouble?');
    expect(a.getSnapshot().messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Build trouble?' });
    const memory = inner(a).memory;
    expect(memory.sessionMessages(memory.session().id).map((m) => m.content)).toContain('Build trouble?');
  });

  it('on the mock brain an error title never glances', async () => {
    const a = make();
    const glance = vi.spyOn(inner(a).screens, 'glance');
    const now = Date.now();
    a.observeActivity({ ...sample(now, 'code', 'app.ts - code', { idleMs: 4000 }), quiet: false });
    a.observeActivity({ ...sample(now + 1000, 'code', 'Build failed - code', { idleMs: 4000 }), quiet: false });
    await inner(a).proactive.settled();
    expect(glance).not.toHaveBeenCalled();
  });

  it('a typed message is credited to the engine', async () => {
    const a = make();
    const userMessage = vi.spyOn(inner(a).proactive, 'userMessage');
    await a.chat('hi');
    expect(userMessage).toHaveBeenCalledWith('hi');
  });
});

describe('review fixes', () => {
  function harness(over: Partial<ProactiveDeps> = {}, start = at(13)) {
    let clock = start;
    let seed = 0;
    const decide = vi.fn(async (_input: DecideInput, _opts: { baseUrl: string; model: string }) => ({
      speak: true,
      about: 'worth saying',
    }));
    const deps: ProactiveDeps = {
      settings: () => ({ proactivity: 50, localModel: 'gemma4:12b', ollamaUrl: 'http://127.0.0.1:11434', userName: '' }),
      busy: () => false,
      glance: vi.fn(async () => ({
        capture: { thumb: new Uint8Array([(seed += 50) % 256, 0, 0, 0]) } as unknown as CaptureResult,
        image: { bytes: Buffer.from([1]), mimeType: 'image/jpeg' as const, width: 1, height: 1 },
      })),
      decide,
      write: vi.fn(async () => 'Hi.'),
      deliver: vi.fn(),
      facts: () => [],
      excluded: () => false,
      musingSources: () => ({ threads: [], facts: [] }),
      loadState: () => null,
      saveState: () => {},
      now: () => clock,
      random: () => 0,
      ...over,
    };
    const engine = new ProactiveEngine(deps);
    const feed = (title = 'app.ts - code', idleMs = 4000) =>
      engine.observe({ ...sample(clock, 'code', title, { idleMs }), quiet: false });
    return {
      engine,
      deps,
      decide: deps.decide as typeof decide,
      feed,
      advance: (ms: number) => void (clock += ms),
    };
  }

  it('a trigger that lands mid-input waits for a 3 s lull', async () => {
    const h = harness({}, at(0, 30));
    h.feed();
    h.advance(12 * MIN);
    h.feed('app.ts - code', 1000);
    await h.engine.settled();
    expect(h.decide).not.toHaveBeenCalled();
    h.advance(3000);
    h.feed('app.ts - code', 4000);
    await h.engine.settled();
    expect(h.decide.mock.calls.map((c) => c[0].trigger.kind)).toEqual(['back']);
    expect(h.deps.deliver).toHaveBeenCalledTimes(1);
  });

  it('a held trigger is dropped after 60 s of continuous input', async () => {
    const h = harness({}, at(0, 30));
    h.feed();
    h.advance(12 * MIN);
    for (let i = 0; i <= 21; i++) {
      h.feed('app.ts - code', 1000);
      h.advance(3000);
    }
    h.feed('app.ts - code', 4000);
    await h.engine.settled();
    expect(h.decide).not.toHaveBeenCalled();
  });

  it('never glances at or names an excluded app', async () => {
    const h = harness({ excluded: (app) => app === 'code' }, at(0, 30));
    h.feed();
    h.feed('Build failed - code');
    await h.engine.settled();
    expect(h.deps.glance).not.toHaveBeenCalled();
    expect(h.decide).not.toHaveBeenCalled();
    h.advance(12 * MIN);
    h.feed();
    await h.engine.settled();
    expect(h.decide.mock.calls[0]![0].trigger).toMatchObject({ kind: 'back', app: null, title: null });
  });

  it('a declined musing topic is not raised again', async () => {
    const state = new Map<string, string>();
    const h = harness({
      musingSources: () => ({ threads: ['a', 'b'], facts: [] }),
      decide: vi.fn(async () => ({ speak: false, about: '' })),
      loadState: (k) => state.get(k) ?? null,
      saveState: (k, v) => void state.set(k, v),
    });
    for (let i = 0; i <= 61; i++) {
      h.feed();
      await h.engine.settled();
      h.advance(MIN);
    }
    const musings = h.decide.mock.calls.filter((c) => c[0].trigger.kind === 'musing').map((c) => c[0].trigger.topic);
    expect(musings).toEqual(['thread:a', 'thread:b']);
  });

  it('waits 5 min between local decisions so the model is not reloaded on every switch', async () => {
    const h = harness({ decide: vi.fn(async () => ({ speak: false, about: '' })) });
    h.feed();
    h.feed('Build failed - code');
    await h.engine.settled();
    h.advance(MIN);
    h.feed('Exception thrown - code');
    await h.engine.settled();
    expect(h.decide).toHaveBeenCalledTimes(1);
    expect(h.deps.glance).toHaveBeenCalledTimes(1);
    h.advance(5 * MIN);
    h.feed('Crashed again - code');
    await h.engine.settled();
    expect(h.decide).toHaveBeenCalledTimes(2);
  });

  describe('in the assistant', () => {
    const make = () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-proactive-'));
      return new LylaAssistant(structuredClone(DEFAULT_CONFIG), { memoryPath: path.join(dir, 'mem.json') });
    };
    const engineOf = (a: LylaAssistant) => (a as unknown as { proactive: ProactiveEngine }).proactive;

    it('typing "stop" counts as a reply to her last remark', async () => {
      const a = make();
      const userMessage = vi.spyOn(engineOf(a), 'userMessage');
      await a.handleSlashOrMessage('stop');
      expect(userMessage).toHaveBeenCalledWith('stop');
    });

    it('a remark after a long pause starts learning from the conversation that ended', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(at(13));
        const a = make();
        const learn = vi.spyOn(a as unknown as { learnInBackground(): void }, 'learnInBackground');
        await a.chat('hi');
        expect(learn).not.toHaveBeenCalled();
        vi.setSystemTime(at(13, 45));
        a.postRemark('Welcome back.');
        expect(learn).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a failed reply does not stop her speaking up later', () => {
      const a = make();
      (a as unknown as { state: string }).state = 'error';
      expect((engineOf(a) as unknown as { deps: ProactiveDeps }).deps.busy()).toBe(false);
    });
  });
});
