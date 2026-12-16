import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../config/defaults';
import { resolveModelForProvider } from '../config/llmDefaults';
import { createLlmProvider, type LlmMessage, type LlmStreamEvent } from '../ai/llm/provider';
import { toAnthropicMessages } from '../ai/llm/anthropic';
import { LylaAssistant } from '../core/assistant';
import { closeAllMemoryStores, MemoryStore } from '../core/memory';
import { ToolRegistry, type ToolContext } from '../tools/types';
import { forgetPrompt, registerBuiltinTools } from '../tools/builtin';
import type { Launcher } from '../tools/launch';
import { layoutDisplays } from '../vision/layout';
import { PrivacyManager } from '../vision/privacy';
import { ScreenManager } from '../vision/ScreenManager';
import type { ScreenCaptureProvider } from '../vision/capture/provider';
import type { VisionProvider } from '../vision/understand/provider';
import type { CaptureResult, ConnectedDisplay } from '../vision/types';
import type { ChatMessage, LlmConfig } from '../shared/types';

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-p0-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  closeAllMemoryStores();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function sse(events: unknown[]): Response {
  const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
  return new Response(body, { status: 200 });
}

function anthropicConfig(model = ''): LlmConfig {
  return { ...DEFAULT_CONFIG.llm, provider: 'anthropic', model, apiKey: 'test-key' };
}

async function drain(stream: AsyncGenerator<LlmStreamEvent>): Promise<LlmStreamEvent[]> {
  const events: LlmStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const toolTurn: LlmMessage[] = [
  { role: 'system', content: 'You are LYLA.' },
  { role: 'user', content: 'What time is it?' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'toolu_1', name: 'get_current_time', arguments: '{}' }] },
  { role: 'tool', content: 'It is 3:00 PM.', toolCallId: 'toolu_1', name: 'get_current_time' },
];

describe('OpenAI Responses API', () => {
  const openai = (extra: Partial<LlmConfig> = {}): LlmConfig => ({
    ...DEFAULT_CONFIG.llm,
    provider: 'openai',
    model: 'gpt-6-luna',
    apiKey: 'k',
    ...extra,
  });
  const tools = [{ name: 'get_current_time', description: 'Time', parameters: { type: 'object', properties: {} } }];
  const stream = (events: Array<{ type: string } & Record<string, unknown>>) =>
    events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  function capture(body: string) {
    const calls: Array<{ url: string; body: Record<string, any> }> = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(body, { status: 200 });
    });
    return calls;
  }
  const output = [
    { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' },
    { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'get_current_time', arguments: '{}' },
  ];
  const completed = stream([{ type: 'response.completed', response: { output: [] } }]);

  it('sends chat with tools to /responses in the shape reasoning models accept', async () => {
    const calls = capture(completed);
    await drain(createLlmProvider(openai()).completeStream({ messages: toolTurn, tools }));
    expect(calls[0].url).toBe('https://api.openai.com/v1/responses');
    const body = calls[0].body;
    expect(body).toMatchObject({ model: 'gpt-6-luna', stream: true, store: false, tool_choice: 'auto' });
    expect(body.max_output_tokens).toBeGreaterThanOrEqual(16_000);
    for (const key of ['temperature', 'max_tokens', 'messages', 'reasoning_effort']) expect(body).not.toHaveProperty(key);
    expect(body.tools).toEqual([
      { type: 'function', name: 'get_current_time', description: 'Time', parameters: { type: 'object', properties: {} }, strict: false },
    ]);
    expect(body.input).toEqual([
      { role: 'system', content: 'You are LYLA.' },
      { role: 'user', content: 'What time is it?' },
      { type: 'function_call', call_id: 'toolu_1', name: 'get_current_time', arguments: '{}' },
      { type: 'function_call_output', call_id: 'toolu_1', output: 'It is 3:00 PM.' },
    ]);
  });

  it('streams text, then tool calls that carry the items to send back', async () => {
    capture(
      stream([
        { type: 'response.output_text.delta', delta: 'Let me ' },
        { type: 'response.output_text.delta', delta: 'check.' },
        { type: 'response.completed', response: { output } },
      ]),
    );
    const events = await drain(createLlmProvider(openai()).completeStream({ messages: toolTurn.slice(0, 2), tools }));
    expect(events.filter((e) => e.type === 'token').map((e) => e.token).join('')).toBe('Let me check.');
    expect(events.find((e) => e.type === 'tool_call')?.toolCall).toEqual({
      id: 'call_1',
      name: 'get_current_time',
      arguments: '{}',
      replay: output,
    });
    expect(events.at(-1)?.type).toBe('done');
  });

  it("sends this turn's reasoning back unchanged with the tool result", async () => {
    const calls = capture(completed);
    const messages: LlmMessage[] = [
      { role: 'user', content: 'What time is it?' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'get_current_time', arguments: '{}', replay: output }] },
      { role: 'tool', content: 'It is noon.', toolCallId: 'call_1', name: 'get_current_time' },
    ];
    await drain(createLlmProvider(openai()).completeStream({ messages, tools }));
    expect(calls[0].body.input).toEqual([
      { role: 'user', content: 'What time is it?' },
      ...output,
      { type: 'function_call_output', call_id: 'call_1', output: 'It is noon.' },
    ]);
  });

  it('reports a failed response and an HTTP error', async () => {
    capture(stream([{ type: 'response.failed', response: { error: { message: 'model overloaded' } } }]));
    const failed = await drain(createLlmProvider(openai()).completeStream({ messages: toolTurn, tools }));
    expect(failed.at(-1)).toEqual({ type: 'error', error: 'model overloaded' });
    vi.stubGlobal('fetch', async () => new Response('{"error":{"message":"bad"}}', { status: 400 }));
    const bad = await drain(createLlmProvider(openai()).completeStream({ messages: toolTurn, tools }));
    expect(bad.at(-1)?.error).toMatch(/LLM error 400/);
  });

  it('keeps Ollama and custom OpenAI-compatible servers on chat completions, with their classic fields', async () => {
    const calls = capture('data: [DONE]\n\n');
    await drain(createLlmProvider(openai({ baseUrl: 'https://openrouter.ai/api/v1' })).completeStream({ messages: toolTurn }));
    await drain(createLlmProvider(openai({ provider: 'ollama', model: 'llama3.2' })).completeStream({ messages: toolTurn }));
    expect(calls.map((c) => c.url)).toEqual([
      'https://openrouter.ai/api/v1/chat/completions',
      'http://127.0.0.1:11434/v1/chat/completions',
    ]);
    for (const { body } of calls) {
      expect(body.max_tokens).toBe(DEFAULT_CONFIG.llm.maxTokens);
      expect(body.temperature).toBe(DEFAULT_CONFIG.llm.temperature);
    }
  });
});

describe('Anthropic tool round-trip', () => {
  it('sends tool calls as tool_use and results as tool_result', () => {
    expect(toAnthropicMessages(toolTurn)).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'What time is it?' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'get_current_time', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'It is 3:00 PM.' }] },
    ]);
  });

  it('puts parallel results in one user turn and flags failures', () => {
    const messages = toAnthropicMessages([
      { role: 'user', content: 'Status and time?' },
      {
        role: 'assistant',
        content: 'Checking.',
        toolCalls: [
          { id: 'a', name: 'get_system_status', arguments: '{}' },
          { id: 'b', name: 'open_application', arguments: '{"application":"chrome"}' },
        ],
      },
      { role: 'tool', content: 'System status: CPU 5%.', toolCallId: 'a' },
      { role: 'tool', content: 'Error: Could not open chrome', toolCallId: 'b' },
    ]);
    expect(messages).toHaveLength(3);
    expect(messages[1].content).toEqual([
      { type: 'text', text: 'Checking.' },
      { type: 'tool_use', id: 'a', name: 'get_system_status', input: {} },
      { type: 'tool_use', id: 'b', name: 'open_application', input: { application: 'chrome' } },
    ]);
    expect(messages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'a', content: 'System status: CPU 5%.' },
        { type: 'tool_result', tool_use_id: 'b', content: 'Error: Could not open chrome', is_error: true },
      ],
    });
  });

  it('never opens with the assistant or ends on an assistant prefill', () => {
    const messages = toAnthropicMessages([
      { role: 'assistant', content: 'Hello again.' },
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hey!' },
    ]);
    expect(messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }]);
  });

  it('builds a request current models accept', async () => {
    let request: { headers: Record<string, string>; body: Record<string, any> } | null = null;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      request = { headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
      return sse([{ type: 'message_stop' }]);
    });
    await drain(createLlmProvider(anthropicConfig()).completeStream({ messages: toolTurn }));
    expect(request!.body.model).toBe('claude-opus-5-5');
    expect(request!.body).not.toHaveProperty('temperature');
    expect(request!.body.max_tokens).toBeGreaterThanOrEqual(16_000);
    expect(request!.body.system[0].text).toBe('You are LYLA.');
    expect(request!.body.messages.at(-1).content[0].type).toBe('tool_result');
    expect(request!.body.fallbacks).toBe('default');
    expect(request!.headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01');
  });

  it('only asks for server-side fallback on models that offer it', async () => {
    let body: Record<string, unknown> = {};
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return sse([{ type: 'message_stop' }]);
    });
    await drain(createLlmProvider(anthropicConfig('claude-haiku-4-5')).completeStream({ messages: toolTurn }));
    expect(body.model).toBe('claude-haiku-4-5');
    expect(body).not.toHaveProperty('fallbacks');
  });

  it('streams tool calls, and reports refusals and stream errors', async () => {
    vi.stubGlobal('fetch', async () =>
      sse([
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_9', name: 'get_current_time' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
        { type: 'message_stop' },
      ]),
    );
    const events = await drain(createLlmProvider(anthropicConfig()).completeStream({ messages: toolTurn }));
    expect(events).toContainEqual({
      type: 'tool_call',
      toolCall: { id: 'toolu_9', name: 'get_current_time', arguments: '{}' },
    });

    vi.stubGlobal('fetch', async () => sse([{ type: 'message_delta', delta: { stop_reason: 'refusal' } }]));
    const refused = await drain(createLlmProvider(anthropicConfig()).completeStream({ messages: toolTurn }));
    expect(refused.at(-1)).toMatchObject({ type: 'error', error: expect.stringMatching(/declined/) });

    vi.stubGlobal('fetch', async () => sse([{ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]));
    const failed = await drain(createLlmProvider(anthropicConfig()).completeStream({ messages: toolTurn }));
    expect(failed.at(-1)).toMatchObject({ type: 'error', error: expect.stringMatching(/Overloaded/) });
  });

  it('replaces retired Claude models with the current default', () => {
    expect(resolveModelForProvider('anthropic', 'claude-sonnet-4-20250514')).toBe('claude-opus-5-5');
    expect(resolveModelForProvider('anthropic', 'claude-sonnet-5-5')).toBe('claude-sonnet-5-5');
  });
});

describe('chat history sent to the model', () => {
  function historyFor(messages: Array<Partial<ChatMessage>>): LlmMessage[] {
    const assistant = new LylaAssistant(structuredClone(DEFAULT_CONFIG), {
      memoryPath: path.join(tempDir(), 'mem.json'),
    });
    const internals = assistant as unknown as {
      messages: ChatMessage[];
      buildLlmMessages: (system: string) => LlmMessage[];
    };
    internals.messages = messages.map((m, i) => ({
      id: `m${i}`,
      timestamp: i,
      status: 'complete',
      content: '',
      ...m,
    })) as ChatMessage[];
    return internals.buildLlmMessages('sys').slice(1);
  }

  it('drops a tool call whose result never arrived', () => {
    const history = historyFor([
      { role: 'user', content: 'Look at my screen' },
      { role: 'assistant', content: "I'll look.", toolCalls: [{ id: 't1', name: 'capture_screen', arguments: '{}' }] },
      { role: 'user', content: 'Never mind' },
    ]);
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(history[1].toolCalls).toBeUndefined();
    expect(history[1].content).toBe("I'll look.");
  });

  it('does not start with a tool result cut off from its call', () => {
    const messages: Array<Partial<ChatMessage>> = [
      { role: 'user', content: 'time?' },
      { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'get_current_time', arguments: '{}' }] },
      { role: 'tool', content: 'It is noon.', toolCallId: 't1' },
    ];
    // Enough text to push the first turn out of the token budget.
    for (let i = 0; i < 23; i++) messages.push({ role: i % 2 ? 'assistant' : 'user', content: `turn ${i} ${'x'.repeat(1200)}` });
    const history = historyFor(messages);
    expect(history[0].role).not.toBe('tool');
    expect(history.some((m) => m.toolCalls?.length)).toBe(false);
  });
});

describe('launching apps and URLs', () => {
  function tools() {
    const calls: Array<[string, string]> = [];
    const launcher: Launcher = {
      async openUrl(url) {
        calls.push(['url', url]);
      },
      async openApp(name) {
        calls.push(['app', name]);
      },
    };
    const registry = new ToolRegistry();
    const fetched: string[] = [];
    const fetcher = async (url: string) => {
      fetched.push(url);
      return new Response('<a class="result__a" href="https://example.com/tea">Tea &amp; cake</a><a class="result__snippet">Scones.</a>', {
        headers: { 'content-type': 'text/html' },
      });
    };
    registerBuiltinTools(registry, new MemoryStore(path.join(tempDir(), 'mem.json')), launcher, fetcher);
    const ctx: ToolContext = { confirm: async () => true };
    const run = (name: string, input: unknown) => registry.get(name)!.execute(input, ctx);
    return { calls, fetched, run };
  }

  it('refuses names that cmd.exe would treat as commands', async () => {
    const { calls, run } = tools();
    for (const application of ['notepad & calc', 'chrome | del x', 'a > b', '%COMSPEC%', 'x^y', 'evil.bat', '..\\evil']) {
      const result = await run('open_application', { application });
      expect(result.ok, application).toBe(false);
    }
    expect(calls).toEqual([]);
  });

  it('opens known apps, plain names, and web addresses', async () => {
    const { calls, run } = tools();
    expect((await run('open_application', { application: 'Google Chrome' })).ok).toBe(true);
    expect((await run('open_application', { application: 'obs64' })).ok).toBe(true);
    expect((await run('open_application', { application: 'https://example.com/?a=1&b=2' })).ok).toBe(true);
    expect(calls).toEqual([
      ['app', 'chrome'],
      ['app', 'obs64'],
      ['url', 'https://example.com/?a=1&b=2'],
    ]);
  });

  it('opens only http and https addresses', async () => {
    const { calls, run } = tools();
    expect((await run('open_application', { application: 'ms-msdt:/id PCWDiagnostic' })).ok).toBe(false);
    expect((await run('open_application', { application: 'file:///C:/Windows/System32/cmd.exe' })).ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it('searches in the background without opening the browser', async () => {
    const { calls, fetched, run } = tools();
    const result = await run('web_search', { query: 'tea & cake' });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('Tea & cake');
    expect(result.output).toContain('https://example.com/tea');
    expect(fetched).toEqual(['https://html.duckduckgo.com/html/?q=tea%20%26%20cake']);
    expect(calls).toEqual([]);
  });
});

describe('forgetting memories', () => {
  function store() {
    const memory = new MemoryStore(path.join(tempDir(), 'mem.json'));
    memory.remember('User wants to learn Japanese');
    memory.remember('Likes dark roast coffee');
    memory.remember("Sister's name is Ana");
    return memory;
  }

  it('matches whole words, not letters', () => {
    const memory = store();
    expect(memory.findForForget('a')).toEqual([]);
    expect(memory.forget('a')).toEqual([]);
    expect(memory.findForForget('an')).toEqual([]);
    expect(memory.findForForget('roast')).toHaveLength(1);
    expect(memory.findForForget('everything about my sister Ana')).toHaveLength(1);
    expect(memory.findForForget('coffee Japanese')).toEqual([]);
    expect(memory.list()).toHaveLength(3);
  });

  it('shows exactly what will be forgotten and always asks', async () => {
    const memory = store();
    const registry = new ToolRegistry();
    registerBuiltinTools(registry, memory, { openUrl: async () => {}, openApp: async () => {} });
    const asked: Array<{ message: string; required?: boolean }> = [];
    const result = await registry.get('memory_forget')!.execute(
      { query: 'japanese' },
      {
        confirm: async (message, options) => {
          asked.push({ message, required: options?.required });
          return false;
        },
      },
    );
    expect(result.ok).toBe(false);
    expect(asked).toEqual([{ message: 'Forget 1 memory?\n• User wants to learn Japanese', required: true }]);
    expect(memory.list()).toHaveLength(3);
  });

  it('lists at most five matches', () => {
    const text = forgetPrompt(Array.from({ length: 7 }, (_, i) => ({ content: `note ${i}` })));
    expect(text.split('\n')).toHaveLength(7);
    expect(text).toMatch(/…and 2 more$/);
  });
});

describe('memory location', () => {
  it('imports memories from the old JSON file once', () => {
    const dir = tempDir();
    const legacy = path.join(dir, 'old', 'lyla-memory.json');
    fs.mkdirSync(path.dirname(legacy), { recursive: true });
    fs.writeFileSync(legacy, JSON.stringify({ entries: [{ content: 'Prefers tea', importance: 70 }] }));
    const target = path.join(dir, 'new', 'memory', 'lyla.db');
    const store = new MemoryStore(target, { legacyJson: [legacy] });
    expect(store.list().map((e) => e.content)).toEqual(['Prefers tea']);
    expect(store.list()[0]).toMatchObject({ pinned: true, source: 'imported' });
    store.close();
    expect(fs.existsSync(legacy)).toBe(false);
    expect(fs.existsSync(`${legacy}.migrated.bak`)).toBe(true);
    // Read only once.
    const again = new MemoryStore(target, { legacyJson: [legacy] });
    expect(again.list()).toHaveLength(1);
    again.close();
  });
});

describe('screen readings in the prompt', () => {
  it('expires a reading after the time limit', async () => {
    const display: ConnectedDisplay[] = layoutDisplays([
      {
        id: '1',
        name: 'Main',
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        size: { width: 1920, height: 1080 },
        scaleFactor: 1,
        isPrimary: true,
      },
    ]);
    const capture: ScreenCaptureProvider = {
      id: 'fake',
      listDisplays: async () => display,
      getCursor: async () => ({ x: 1, y: 1, displayId: '1' }),
      getActiveWindow: async () => null,
      listWindows: async () => [],
      captureDisplay: async () => shot(display[0]),
      captureWindow: async () => shot(display[0]),
      captureRegion: async () => shot(display[0]),
    };
    const vision: VisionProvider = {
      id: 'scripted',
      model: 'test',
      analyze: async () => ({
        source: 'model',
        providerId: 'scripted',
        model: 'test',
        reading: {
          contentType: 'document',
          subject: 'Notes',
          title: '',
          visibleText: [],
          visualElements: [],
          summary: 'A notes app.',
          confidence: 0.9,
        },
      }),
    };
    const screens = new ScreenManager({
      capture,
      privacy: new PrivacyManager(DEFAULT_CONFIG.vision),
      config: DEFAULT_CONFIG.vision,
      vision,
      prepareImage: async () => ({ bytes: Buffer.alloc(1), mimeType: 'image/png', width: 1, height: 1 }),
    });
    expect(screens.getRecentVisualContext(120_000)).toBeNull();
    const result = await screens.captureScreen();
    const fresh = screens.getRecentVisualContext(120_000, result.capturedAt + 5_000);
    expect(fresh?.context.summary).toBe('A notes app.');
    expect(fresh?.ageMs).toBe(5_000);
    expect(screens.getRecentVisualContext(120_000, result.capturedAt + 121_000)).toBeNull();
  });
});

function shot(display: ConnectedDisplay): CaptureResult {
  return {
    kind: 'display',
    display,
    window: null,
    region: null,
    width: 1,
    height: 1,
    filePath: 'unused.png',
    mimeType: 'image/png',
    byteLength: 1,
    hash: 'x',
    capturedAt: Date.now(),
    cursor: null,
  };
}

describe('confirmation prompts', () => {
  it('closes an open confirmation when the reply is stopped', async () => {
    const memoryPath = path.join(tempDir(), 'mem.json');
    const assistant = new LylaAssistant(structuredClone(DEFAULT_CONFIG), { memoryPath });
    const opened = new Promise<{ id: string; message: string }>((resolve) => assistant.once('confirm', resolve));
    const run = assistant.chat('Remember that I like green tea');
    const { id, message } = await opened;
    expect(message).toMatch(/green tea/);

    const closed = new Promise<string>((resolve) => assistant.once('confirmClosed', resolve));
    assistant.abortActive('Stopped by user');
    expect(await closed).toBe(id);
    await run;
    expect(new MemoryStore(memoryPath).list()).toEqual([]);
  });
});
