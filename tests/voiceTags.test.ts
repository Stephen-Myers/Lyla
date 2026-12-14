import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../config/defaults';
import { LylaAssistant } from '../core/assistant';
import { closeAllMemoryStores, type MemoryStore } from '../core/memory';
import { stripVoiceTags, supportsVoiceTags } from '../shared/voiceTags';
import type { VoiceConfig } from '../shared/types';

afterEach(() => {
  vi.unstubAllGlobals();
  closeAllMemoryStores();
});

const voice = (extra: Partial<VoiceConfig>): VoiceConfig => ({
  ...DEFAULT_CONFIG.voice,
  enabled: true,
  ttsProvider: 'elevenlabs',
  ...extra,
});

describe('voice tags', () => {
  it('strips tags but keeps links, footnotes and spacing tidy', () => {
    expect(stripVoiceTags('[laughs] Okay, fine. [long pause] You win.')).toBe('Okay, fine. You win.');
    expect(stripVoiceTags('See [the docs](https://x.y) and note [1].')).toBe('See [the docs](https://x.y) and note [1].');
    expect(stripVoiceTags('Well [sighs], sure.')).toBe('Well, sure.');
  });

  it('only ElevenLabs v4 models take tags', () => {
    expect(supportsVoiceTags(voice({ modelId: 'eleven_v4' }))).toBe(true);
    expect(supportsVoiceTags(voice({ modelId: 'eleven_v4_turbo' }))).toBe(true);
    expect(supportsVoiceTags(voice({ modelId: 'eleven_multilingual_v2' }))).toBe(false);
    expect(supportsVoiceTags(voice({ modelId: 'eleven_v4', ttsProvider: 'openai' }))).toBe(false);
    expect(supportsVoiceTags(voice({ modelId: 'eleven_v4', enabled: false }))).toBe(false);
  });
});

describe('in the assistant', () => {
  const make = (modelId: string) => {
    const bodies: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      const sse = [
        { type: 'response.output_text.delta', delta: 'Hi.' },
        { type: 'response.completed', response: { output: [] } },
      ]
        .map((e) => `data: ${JSON.stringify(e)}\n\n`)
        .join('');
      return new Response(sse, { status: 200 });
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-tags-'));
    const config = structuredClone(DEFAULT_CONFIG);
    config.llm = { ...config.llm, provider: 'openai', model: 'gpt-6-luna', apiKey: 'k' };
    config.memory = { ...config.memory, autoLearn: false };
    config.voice = voice({ modelId, apiKey: 'k', voiceId: 'v' });
    const a = new LylaAssistant(config, { memoryPath: path.join(dir, 'mem.json') });
    const synthesize = vi.fn(async (_req: { text: string }) => ({ bytes: new Uint8Array(0), mimeType: 'audio/mpeg' }));
    (a as unknown as { voice: { synthesize: typeof synthesize } }).voice = { synthesize } as never;
    return { a, bodies, synthesize, memory: (a as unknown as { memory: MemoryStore }).memory };
  };

  it('on v4 she is told about tags, and they reach the voice', async () => {
    const { a, bodies, synthesize } = make('eleven_v4_turbo');
    await a.chat('hi');
    expect(bodies[0]).toContain('[laughs]');
    a.postRemark('[sighs] Long day, huh?');
    await vi.waitFor(() => expect(synthesize.mock.calls.at(-1)![0].text).toMatch(/Long day/));
    expect(synthesize.mock.calls.at(-1)![0].text).toContain('[sighs]');
  });

  it('on other voices she is not told, and stray tags never get read aloud', async () => {
    const { a, bodies, synthesize } = make('eleven_multilingual_v2');
    await a.chat('hi');
    expect(bodies[0]).not.toContain('[laughs]');
    a.postRemark('[sighs] Long day, huh?');
    await vi.waitFor(() => expect(synthesize.mock.calls.at(-1)![0].text).toMatch(/Long day/));
    expect(synthesize.mock.calls.at(-1)![0].text).not.toContain('[');
  });

  it('memory keeps what she said without the tags', () => {
    const { a, memory } = make('eleven_v4');
    a.postRemark('[laughs] Fair point.');
    expect(memory.sessionMessages(memory.session().id).map((m) => m.content)).toContain('Fair point.');
  });
});
