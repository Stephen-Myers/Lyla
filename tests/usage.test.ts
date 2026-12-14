import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../config/defaults';
import { createLlmProvider, type LlmStreamEvent } from '../ai/llm/provider';
import type { LlmConfig } from '../shared/types';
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
  const image = { bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png' as const, width: 1, height: 1 };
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
