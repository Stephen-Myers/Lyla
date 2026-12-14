import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, mergeConfig } from '../config/defaults';
import { LylaAssistant } from '../core/assistant';
import { createLlmProvider, type LlmStreamEvent } from '../ai/llm/provider';
import type { LlmConfig, LylaConfig } from '../shared/types';
import { closeAllMemoryStores, MemoryStore } from '../core/memory';
import { costOf, localDay, meteredLlm, summarizeUsage, type UsagePurpose, type UsageRow } from '../core/usage';
import { createVisionProvider } from '../vision/understand/provider';

afterEach(() => vi.unstubAllGlobals());

const sse = (events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');

function serve(body: string) {
  const calls: Array<Record<string, any>> = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)));
    return new Response(body, { status: 200 });
  });
  return calls;
}

async function doneOf(config: LlmConfig): Promise<LlmStreamEvent | undefined> {
  const events: LlmStreamEvent[] = [];
  for await (const e of createLlmProvider(config).completeStream({ messages: [{ role: 'user', content: 'hi' }] })) {
    events.push(e);
  }
  return events.find((e) => e.type === 'done');
}

const llm = (extra: Partial<LlmConfig>): LlmConfig => ({ ...DEFAULT_CONFIG.llm, apiKey: 'k', ...extra });

describe('providers report usage', () => {
  it('OpenAI Responses: usage from response.completed', async () => {
    serve(
      sse([
        { type: 'response.output_text.delta', delta: 'Hi' },
        { type: 'response.completed', response: { output: [], usage: { input_tokens: 120, output_tokens: 30 } } },
      ]),
    );
    const done = await doneOf(llm({ provider: 'openai', model: 'gpt-6-luna' }));
    expect(done?.usage).toEqual({ inputTokens: 120, outputTokens: 30 });
  });

  it('chat completions: asks for usage and reads the final chunk', async () => {
    const calls = serve(
      sse([
        { choices: [{ delta: { content: 'Hi' } }] },
        { choices: [], usage: { prompt_tokens: 50, completion_tokens: 7 } },
      ]) + 'data: [DONE]\n\n',
    );
    const done = await doneOf(llm({ provider: 'openai', model: 'local', baseUrl: 'http://localhost:1234/v1' }));
    expect(calls[0]!.stream_options).toEqual({ include_usage: true });
    expect(done?.usage).toEqual({ inputTokens: 50, outputTokens: 7 });
  });

  it('Anthropic: input from message_start, output from message_delta', async () => {
    serve(
      sse([
        { type: 'message_start', message: { usage: { input_tokens: 40, output_tokens: 1 } } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } },
        { type: 'message_stop' },
      ]),
    );
    const done = await doneOf(llm({ provider: 'anthropic', model: 'claude-opus-5-5' }));
    expect(done?.usage).toEqual({ inputTokens: 40, outputTokens: 9 });
  });

  it('no usage in the stream leaves done.usage undefined', async () => {
    serve(sse([{ type: 'response.completed', response: { output: [] } }]));
    const done = await doneOf(llm({ provider: 'openai', model: 'gpt-6-luna' }));
    expect(done).toBeDefined();
    expect(done!.usage).toBeUndefined();
  });
});

describe('vision providers report usage', () => {
  const image = { bytes: Buffer.from([1, 2, 3]), mimeType: 'image/png' as const, width: 1, height: 1 };
  const reply = '{"summary":"code editor"}';

  it('OpenAI vision: prompt and completion tokens', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: reply } }], usage: { prompt_tokens: 900, completion_tokens: 60 } })),
    );
    const vision = createVisionProvider(llm({ provider: 'openai', model: 'gpt-6-luna' }), DEFAULT_CONFIG.vision);
    expect((await vision.analyze({ image })).usage).toEqual({ inputTokens: 900, outputTokens: 60 });
  });

  it('Anthropic vision: input and output tokens', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response(JSON.stringify({ content: [{ type: 'text', text: reply }], usage: { input_tokens: 800, output_tokens: 50 } })),
    );
    const vision = createVisionProvider(llm({ provider: 'anthropic', model: 'claude-opus-5-5' }), DEFAULT_CONFIG.vision);
    expect((await vision.analyze({ image })).usage).toEqual({ inputTokens: 800, outputTokens: 50 });
  });
});

describe('the meter', () => {
  const prices = { inputPerMTok: 2, outputPerMTok: 8, sttPerMin: 0.006, voicePer1kChars: 0.3, dailyLimit: null };
  const row = (day: string, purpose: UsagePurpose, d: Partial<UsageRow> = {}): UsageRow => ({
    day, purpose, inputTokens: 0, outputTokens: 0, audioMs: 0, chars: 0, ...d,
  });

  it('prices tokens, audio and characters', () => {
    expect(costOf(row('2026-12-14', 'chat', { inputTokens: 1_000_000, outputTokens: 500_000 }), prices)).toBeCloseTo(6);
    expect(costOf(row('2026-12-14', 'speech_to_text', { audioMs: 120_000 }), prices)).toBeCloseTo(0.012);
    expect(costOf(row('2026-12-14', 'voice', { chars: 2000 }), prices)).toBeCloseTo(0.6);
  });

  it('without a price, the cost is unknown rather than zero', () => {
    const none = { inputPerMTok: null, outputPerMTok: null, sttPerMin: null, voicePer1kChars: null, dailyLimit: null };
    expect(costOf(row('2026-12-14', 'chat', { inputTokens: 500 }), none)).toBeNull();
    expect(costOf(row('2026-12-14', 'chat'), none)).toBe(0);
  });

  it('sums today, the last 7 days and this month', () => {
    const rows = [
      row('2026-12-14', 'chat', { inputTokens: 1_000_000 }),
      row('2026-12-14', 'voice', { chars: 1000 }),
      row('2026-12-08', 'chat', { inputTokens: 1_000_000 }),
      row('2026-12-07', 'chat', { inputTokens: 1_000_000 }),
      row('2026-11-30', 'chat', { inputTokens: 1_000_000 }),
    ];
    const s = summarizeUsage(rows, prices, '2026-12-14');
    expect(s.today.dollars).toBeCloseTo(2.3);
    expect(s.week.dollars).toBeCloseTo(4.3);
    expect(s.month.dollars).toBeCloseTo(6.3);
    expect(s.byPurpose.map((p) => p.purpose)).toEqual(['chat', 'voice']);
  });

  it('localDay is the local calendar date', () => {
    expect(localDay(new Date(2026, 11, 14, 23, 59).getTime())).toBe('2026-12-14');
    expect(localDay(new Date(2026, 0, 5, 0, 1).getTime())).toBe('2026-01-05');
  });

  it('meteredLlm records usage once and passes events through', async () => {
    const events: LlmStreamEvent[] = [{ type: 'token', token: 'Hi' }, { type: 'done', usage: { inputTokens: 5, outputTokens: 2 } }];
    const inner = { id: 'x', async *completeStream() { yield* events; } };
    const record = vi.fn();
    const seen: LlmStreamEvent[] = [];
    for await (const e of meteredLlm(inner as never, 'memory', record).completeStream({ messages: [] })) seen.push(e);
    expect(seen).toEqual(events);
    expect(record).toHaveBeenCalledExactlyOnceWith('memory', { inputTokens: 5, outputTokens: 2 });
  });

  it('memory adds usage up per day and purpose', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-usage-'));
    const store = new MemoryStore(path.join(dir, 'm.db'));
    try {
      store.addUsage('2026-12-14', 'chat', { inputTokens: 10, outputTokens: 2 });
      store.addUsage('2026-12-14', 'chat', { inputTokens: 5 });
      store.addUsage('2026-12-13', 'voice', { chars: 40 });
      expect(store.usageRows('2026-12-14')).toEqual([row('2026-12-14', 'chat', { inputTokens: 15, outputTokens: 2 })]);
      expect(store.usageRows('2026-12-01')).toHaveLength(2);
    } finally {
      closeAllMemoryStores();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('in the assistant', () => {
  const completed = sse([
    { type: 'response.output_text.delta', delta: 'Hello!' },
    { type: 'response.completed', response: { output: [], usage: { input_tokens: 1000, output_tokens: 100 } } },
  ]);
  const make = (usage: Partial<LylaConfig['usage']> = {}) => {
    vi.stubGlobal('fetch', async () => new Response(completed, { status: 200 }));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-usage-a-'));
    const config = structuredClone(DEFAULT_CONFIG);
    config.llm = { ...config.llm, provider: 'openai', model: 'gpt-6-luna', apiKey: 'k' };
    config.memory = { ...config.memory, autoLearn: false };
    config.voice = { ...config.voice, ttsProvider: 'none' };
    config.usage = { ...config.usage, ...usage };
    return new LylaAssistant(config, { memoryPath: path.join(dir, 'mem.json') });
  };
  afterEach(() => closeAllMemoryStores());

  it('mergeConfig gives empty prices and no limit', () => {
    expect(mergeConfig({}).usage).toEqual({
      inputPerMTok: null, outputPerMTok: null, sttPerMin: null, voicePer1kChars: null, dailyLimit: null,
    });
  });

  it('a chat reply is counted under chat', async () => {
    const a = make();
    await a.chat('hi');
    const { summary } = a.getUsage();
    expect(summary.today).toMatchObject({ inputTokens: 1000, outputTokens: 100, dollars: null });
    expect(summary.byPurpose.map((p) => p.purpose)).toEqual(['chat']);
  });

  it('reaching the daily limit stops remarks and says so once', async () => {
    const a = make({ inputPerMTok: 10, outputPerMTok: 10, dailyLimit: 0.005 });
    const engine = (a as unknown as { proactive: { deps: { settings(): { proactivity: number } } } }).proactive;
    expect(engine.deps.settings().proactivity).toBeGreaterThan(0);
    await a.chat('hi');
    await a.chat('again');
    expect(engine.deps.settings().proactivity).toBe(0);
    const notes = a.getSnapshot().messages.filter((m) => /spending limit/i.test(m.content));
    expect(notes).toHaveLength(1);
  });
});
