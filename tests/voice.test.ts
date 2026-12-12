import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, mergeConfig } from '../config/defaults';
import {
  checkClip,
  MAX_CLIP_BYTES,
  OpenAiCompatibleSpeechToText,
  speechToTextKey,
} from '../ai/speech/stt';
import { SentenceSplitter } from '../ai/speech/sentences';

describe('speech-to-text key', () => {
  const voice = { ...DEFAULT_CONFIG.voice, sttProvider: 'openai' as const };
  const llm = { ...DEFAULT_CONFIG.llm, provider: 'openai' as const, apiKey: 'chat-key' };

  it('uses its own key when set', () => {
    expect(speechToTextKey({ ...voice, sttApiKey: ' own ' }, llm)).toBe('own');
  });

  it('borrows the OpenAI chat key only for api.openai.com', () => {
    expect(speechToTextKey(voice, llm)).toBe('chat-key');
    expect(speechToTextKey({ ...voice, sttBaseUrl: 'http://127.0.0.1:8000/v1' }, llm)).toBe('');
    expect(speechToTextKey(voice, { ...llm, provider: 'anthropic' })).toBe('');
  });
});

describe('OpenAI-compatible transcription', () => {
  it('posts the clip and model, with a bearer key', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ text: ' hello there ' })));
    const stt = new OpenAiCompatibleSpeechToText(
      'https://api.openai.com/v1/',
      'gpt-4o-mini-transcribe',
      'k',
      fetchImpl as never,
    );
    expect(await stt.transcribe(new Uint8Array([1, 2]), 'audio/webm;codecs=opus')).toBe('hello there');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer k');
    const form = init.body as FormData;
    expect(form.get('model')).toBe('gpt-4o-mini-transcribe');
    expect((form.get('file') as unknown as { name: string }).name).toBe('speech.webm');
  });

  it('sends no Authorization header without a key (local server)', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ text: 'hi' })));
    await new OpenAiCompatibleSpeechToText('http://127.0.0.1:8000/v1', 'm', '', fetchImpl as never).transcribe(
      new Uint8Array([1]),
      'audio/webm',
    );
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('asks for a key before calling OpenAI without one', async () => {
    const fetchImpl = vi.fn();
    await expect(
      new OpenAiCompatibleSpeechToText('https://api.openai.com/v1', 'm', '', fetchImpl as never).transcribe(
        new Uint8Array([1]),
        'audio/webm',
      ),
    ).rejects.toThrow(/Settings → Voice/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reports the server status on failure', async () => {
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 401 }));
    await expect(
      new OpenAiCompatibleSpeechToText('http://x/v1', 'm', 'k', fetchImpl as never).transcribe(
        new Uint8Array([1]),
        'audio/webm',
      ),
    ).rejects.toThrow(/401/);
  });
});

describe('clip checks', () => {
  const clip = { bytes: new Uint8Array(10), mimeType: 'audio/webm;codecs=opus', durationMs: 1200 };

  it('accepts a normal clip', () => expect(checkClip(clip).ok).toBe(true));

  it('drops accidental presses', () =>
    expect(checkClip({ ...clip, durationMs: 300 })).toMatchObject({ ok: false, reason: 'too-short' }));

  it('rejects oversized, empty, non-audio and malformed input', () => {
    expect(checkClip({ ...clip, bytes: new Uint8Array(MAX_CLIP_BYTES + 1) })).toMatchObject({ ok: false, reason: 'invalid' });
    expect(checkClip({ ...clip, bytes: new Uint8Array(0) })).toMatchObject({ ok: false, reason: 'invalid' });
    expect(checkClip({ ...clip, mimeType: 'text/html' })).toMatchObject({ ok: false, reason: 'invalid' });
    expect(checkClip({ ...clip, bytes: [1, 2, 3] })).toMatchObject({ ok: false, reason: 'invalid' });
    expect(checkClip(null)).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('passes a recorder error through', () => {
    expect(checkClip({ error: 'Permission denied' })).toEqual({ ok: false, reason: 'error', message: 'Permission denied' });
  });
});

describe('voice config', () => {
  it('reads unknown speech-to-text providers as none and fills new defaults', () => {
    const merged = mergeConfig({ voice: { sttProvider: 'whisper' } as never });
    expect(merged.voice.sttProvider).toBe('none');
    expect(merged.voice.sttBaseUrl).toBe('https://api.openai.com/v1');
    expect(merged.voice.sttModel).toBe('gpt-4o-mini-transcribe');
  });
});

describe('sentence splitter', () => {
  const feed = (tokens: string[]) => {
    const s = new SentenceSplitter();
    return [...tokens.flatMap((t) => s.push(t)), ...s.flush()];
  };

  it('cuts sentences as tokens arrive', () => {
    const s = new SentenceSplitter();
    expect(s.push('The first sentence is ')).toEqual([]);
    expect(s.push('here. The sec')).toEqual(['The first sentence is here.']);
    expect(s.push('ond one is here! And')).toEqual(['The second one is here!']);
    expect(s.flush()).toEqual(['And']);
  });

  it('joins short pieces to the next sentence', () => {
    expect(feed(['Sure! ', 'I can look at that for you. '])).toEqual(['Sure! I can look at that for you.']);
    expect(feed(['Hi.'])).toEqual(['Hi.']);
  });

  it('treats line breaks as boundaries and strips markdown', () => {
    expect(feed(['**Bold claim** is made here\n', '- a list item that is long'])).toEqual([
      'Bold claim is made here',
      '- a list item that is long',
    ]);
  });

  it('never speaks code blocks or cuts inside them', () => {
    expect(
      feed(['Here is the code you asked for. ', '```ts\nconst a = 1.\n', 'b();\n```', '\nThat should do it for now.']),
    ).toEqual(['Here is the code you asked for.', 'That should do it for now.']);
    expect(feed(['This part is spoken aloud. ', '```\nunfinished. code'])).toEqual(['This part is spoken aloud.']);
  });
});
