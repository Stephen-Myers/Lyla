import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG, mergeConfig } from '../config/defaults';
import { LylaAssistant } from '../core/assistant';
import type { LLMProvider } from '../ai/llm/provider';
import { ElevenLabsVoiceProvider } from '../ai/speech/providers';
import {
  checkClip,
  MAX_CLIP_BYTES,
  OpenAiCompatibleSpeechToText,
  speechToTextKey,
  type SpeechToTextProvider,
} from '../ai/speech/stt';
import { SentenceSplitter } from '../ai/speech/sentences';
import { createSpeechGate, thresholdDb } from '../ai/speech/gate';
import { createHandsFree } from '../ai/speech/handsFree';
import { createPushToTalk, MAX_LISTEN_MS } from '../electron/main/pushToTalk';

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
    expect(merged.voice.sttModel).toBe('gpt-transcribe');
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

  it('never sends a piece with no words, since ElevenLabs rejects tag- or emoji-only text', () => {
    expect(feed(['[long pause]\nThat was a close one, honestly.'])).toEqual([
      '[long pause] That was a close one, honestly.',
    ]);
    expect(feed(['Nice work on that build. [laughs]'])).toEqual(['Nice work on that build.']);
    expect(feed(['Nice work on that build. ', '😄'])).toEqual(['Nice work on that build.']);
    expect(feed(['[sighs] 😴'])).toEqual([]);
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

/** An assistant that speaks through a fake ElevenLabs and replies with the given tokens. */
function voiced(tokens: string[]) {
  const config = structuredClone(DEFAULT_CONFIG);
  config.voice = { ...config.voice, enabled: true, ttsProvider: 'elevenlabs', apiKey: 'k', voiceId: 'v' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-voice-'));
  const assistant = new LylaAssistant(config, { memoryPath: path.join(dir, 'mem.json') });
  const synthesize = vi.fn(async (_req: { text: string }) => ({ bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/mpeg' }));
  (assistant as unknown as { voice: { synthesize: typeof synthesize } }).voice = { synthesize };
  const llm: LLMProvider = {
    id: 'fake',
    async *completeStream() {
      for (const token of tokens) yield { type: 'token', token };
      yield { type: 'done' };
    },
  };
  (assistant as unknown as { llm: LLMProvider }).llm = llm;
  return { assistant, synthesize };
}

/** synthesize() waits until release() is called. */
function gated(synthesize: ReturnType<typeof voiced>['synthesize']) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  synthesize.mockImplementation(async () => {
    await gate;
    return { bytes: new Uint8Array([1]), mimeType: 'audio/mpeg' };
  });
  return () => release();
}

describe('sentence-by-sentence speech', () => {
  it('speaks each sentence as the reply streams, in order', async () => {
    const { assistant, synthesize } = voiced(['The first sentence is here. ', 'The second one follows now. ', 'And a third.']);
    const spoken: string[] = [];
    assistant.on('speak', (p) => spoken.push(p.text));
    await assistant.chat('go');
    await vi.waitFor(() =>
      expect(spoken).toEqual(['The first sentence is here.', 'The second one follows now.', 'And a third.']),
    );
    expect(synthesize).toHaveBeenCalledTimes(3);
  });

  it('stays speaking until the renderer reports playback done', async () => {
    const { assistant } = voiced(['Just one sentence for you.']);
    await assistant.chat('go');
    await vi.waitFor(() => expect(assistant.getSnapshot().state).toBe('speaking'));
    assistant.playbackIdle();
    expect(assistant.getSnapshot().state).toBe('idle');
  });

  it('plays nothing more after Stop, and Stop leaves her idle', async () => {
    const { assistant, synthesize } = voiced(['The first sentence is here. ', 'The second one follows now.']);
    const release = gated(synthesize);
    const spoken = vi.fn();
    assistant.on('speak', spoken);
    await assistant.chat('go');
    assistant.abortActive();
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect(spoken).not.toHaveBeenCalled();
    expect(assistant.getSnapshot().state).toBe('idle');
  });

  it('drops queued sentences when muted mid-reply', async () => {
    const { assistant, synthesize } = voiced(['The first sentence is here. ', 'The second one follows now.']);
    const release = gated(synthesize);
    const spoken = vi.fn();
    assistant.on('speak', spoken);
    await assistant.chat('go');
    assistant.setSilenced(true);
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect(spoken).not.toHaveBeenCalled();
    expect(synthesize).toHaveBeenCalledTimes(1);
  });

  it('lets announcements speak again after Stop even if playback never reported done', async () => {
    const { assistant, synthesize } = voiced(['Just one sentence for you.']);
    await assistant.chat('go');
    await vi.waitFor(() => expect(assistant.getSnapshot().state).toBe('speaking'));
    assistant.abortActive();
    assistant.announce({ pluginId: 't', importance: 'info', text: 'Boss fight incoming!', speak: true });
    await vi.waitFor(() =>
      expect(synthesize).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Boss fight incoming!' })),
    );
  });
});

describe('ElevenLabs requests', () => {
  it('a new request does not cancel the one in flight, and stop() aborts both', async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        signals.push(init.signal!);
        return new Promise(() => {});
      }),
    );
    try {
      const voice = new ElevenLabsVoiceProvider({ ...DEFAULT_CONFIG.voice, apiKey: 'k', voiceId: 'v' });
      void voice.synthesize({ text: 'a' }).catch(() => {});
      void voice.synthesize({ text: 'b' }).catch(() => {});
      await new Promise((r) => setTimeout(r, 0));
      expect(signals.map((s) => s.aborted)).toEqual([false, false]);
      await voice.stop();
      expect(signals.map((s) => s.aborted)).toEqual([true, true]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/** A default assistant (mock brain, voice off) with a fake speech-to-text. */
function hearing(transcribe: SpeechToTextProvider['transcribe']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-hear-'));
  const assistant = new LylaAssistant(structuredClone(DEFAULT_CONFIG), { memoryPath: path.join(dir, 'mem.json') });
  (assistant as unknown as { stt: SpeechToTextProvider }).stt = { id: 'fake', transcribe };
  return { assistant };
}

describe('hearing a clip', () => {
  const clip = { bytes: new Uint8Array(10), mimeType: 'audio/webm', durationMs: 1500 };

  it('sends the transcript as your message', async () => {
    const { assistant } = hearing(vi.fn(async () => 'hello'));
    await assistant.hear(clip);
    expect(assistant.getSnapshot().messages.find((m) => m.role === 'user')?.content).toBe('hello');
  });

  it('says so when nothing was heard, or when it failed', async () => {
    const a = hearing(vi.fn(async () => '  ')).assistant;
    await a.hear(clip);
    expect(a.getSnapshot().messages.at(-1)?.content).toBe("I didn't catch that.");
    const b = hearing(
      vi.fn(async () => {
        throw new Error('boom');
      }),
    ).assistant;
    await b.hear(clip);
    expect(b.getSnapshot().messages.at(-1)?.content).toBe("I couldn't hear that: boom");
    const c = hearing(vi.fn()).assistant;
    await c.hear({ error: 'Permission denied' });
    expect(c.getSnapshot().messages.at(-1)?.content).toBe("I couldn't hear that: Permission denied");
  });

  it('ignores an accidental press and returns to idle', async () => {
    const transcribe = vi.fn();
    const { assistant } = hearing(transcribe);
    assistant.startListening();
    await assistant.hear({ ...clip, durationMs: 200 });
    expect(transcribe).not.toHaveBeenCalled();
    expect(assistant.getSnapshot().state).toBe('idle');
  });

  it('drops a transcript when you start talking again', async () => {
    let finish!: (text: string) => void;
    const { assistant } = hearing(vi.fn(() => new Promise<string>((r) => (finish = r))));
    const pending = assistant.hear(clip);
    assistant.startListening();
    finish('old words');
    await pending;
    expect(assistant.getSnapshot().messages.some((m) => m.content === 'old words')).toBe(false);
    expect(assistant.getSnapshot().state).toBe('listening');
  });

  it('cuts off a reply when you start talking (barge-in)', () => {
    const { assistant } = hearing(vi.fn());
    const stopped = vi.fn();
    assistant.on('stopSpeak', stopped);
    assistant.startListening();
    expect(stopped).toHaveBeenCalled();
    expect(assistant.getSnapshot().state).toBe('listening');
  });
});

describe('push-to-talk', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = (can = true) => {
    const deps = {
      canListen: vi.fn(() => can),
      fallback: vi.fn(),
      start: vi.fn(),
      finish: vi.fn(),
      armEscape: vi.fn(),
    };
    return { deps, ptt: createPushToTalk(deps) };
  };

  it('opens the window instead when speech-to-text is off', () => {
    const { deps, ptt } = make(false);
    ptt.press();
    expect(deps.fallback).toHaveBeenCalled();
    expect(deps.start).not.toHaveBeenCalled();
  });

  it('press to start, press to send', () => {
    const { deps, ptt } = make();
    ptt.press();
    expect(deps.start).toHaveBeenCalled();
    expect(deps.armEscape).toHaveBeenLastCalledWith(true);
    ptt.press();
    expect(deps.finish).toHaveBeenCalledWith('stop');
    expect(deps.armEscape).toHaveBeenLastCalledWith(false);
  });

  it('Esc cancels, and does nothing when not listening', () => {
    const { deps, ptt } = make();
    ptt.escape();
    expect(deps.finish).not.toHaveBeenCalled();
    ptt.press();
    ptt.escape();
    expect(deps.finish).toHaveBeenCalledWith('cancel');
  });

  it('sends on its own after 60 seconds', () => {
    const { deps, ptt } = make();
    ptt.press();
    vi.advanceTimersByTime(MAX_LISTEN_MS);
    expect(deps.finish).toHaveBeenCalledWith('stop');
    ptt.press();
    expect(deps.start).toHaveBeenCalledTimes(2);
  });

  it('still ends the recording if speech-to-text was turned off meanwhile', () => {
    const { deps, ptt } = make();
    ptt.press();
    deps.canListen.mockReturnValue(false);
    ptt.press();
    expect(deps.finish).toHaveBeenCalledWith('stop');
    expect(deps.fallback).not.toHaveBeenCalled();
  });
});

describe('review fixes', () => {
  const clip = { bytes: new Uint8Array(10), mimeType: 'audio/webm', durationMs: 1500 };

  it('a failing voice leaves one note, never between a tool call and its result', async () => {
    const { assistant, synthesize } = voiced([]);
    synthesize.mockRejectedValue(new Error('quota exceeded'));
    // Not the mock brain, which ends the turn right after a tool call.
    assistant.getConfig().llm.provider = 'openai';
    (assistant as unknown as { llm: LLMProvider }).llm = {
      id: 'fake',
      async *completeStream(request) {
        if (request.messages.at(-1)?.role === 'tool') {
          yield { type: 'token', token: 'It is around noon right now. ' };
          yield { type: 'token', token: 'Anything else you need today?' };
        } else {
          yield { type: 'token', token: 'Let me check the clock for you. ' };
          yield { type: 'tool_call', toolCall: { id: 'c1', name: 'get_current_time', arguments: '{}' } };
        }
        yield { type: 'done' };
      },
    };
    await assistant.chat('what time is it');
    await new Promise((r) => setTimeout(r, 20));
    const messages = assistant.getSnapshot().messages;
    expect(messages.filter((m) => m.content.startsWith("I couldn't speak that aloud"))).toHaveLength(1);
    const call = messages.findIndex((m) => m.toolCalls?.length);
    expect(messages[call + 1]?.role).toBe('tool');
  });

  it('Stop cancels a transcription in progress', async () => {
    let finish!: (text: string) => void;
    const { assistant } = hearing(vi.fn(() => new Promise<string>((r) => (finish = r))));
    const pending = assistant.hear(clip);
    assistant.abortActive();
    finish('late words');
    await pending;
    expect(assistant.getSnapshot().messages.some((m) => m.content === 'late words')).toBe(false);
    expect(assistant.getSnapshot().state).toBe('idle');
  });

  it('push-to-talk resets without sending when the recording ended on its own', () => {
    vi.useFakeTimers();
    try {
      const deps = { canListen: () => true, fallback: vi.fn(), start: vi.fn(), finish: vi.fn(), armEscape: vi.fn() };
      const ptt = createPushToTalk(deps);
      ptt.press();
      ptt.reset();
      expect(deps.armEscape).toHaveBeenLastCalledWith(false);
      vi.advanceTimersByTime(MAX_LISTEN_MS);
      expect(deps.finish).not.toHaveBeenCalled();
      ptt.press();
      expect(deps.start).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('speech gate', () => {
  const feed = (gate: ReturnType<typeof createSpeechGate>, from: number, to: number, db: number) => {
    const out: string[] = [];
    for (let t = from; t < to; t += 50) {
      const e = gate.push(db, -45, t);
      if (e) out.push(`${e}@${t}`);
    }
    return out;
  };
  it('maps sensitivity to a threshold', () => {
    expect(thresholdDb(0)).toBe(-30);
    expect(thresholdDb(1)).toBe(-60);
    expect(thresholdDb(2)).toBe(-60);
  });
  it('opens on the first sound, confirms speech at 500 ms, ends after 800 ms of silence', () => {
    const g = createSpeechGate();
    expect(feed(g, 0, 1000, -20)).toEqual(['open@0', 'start@500']);
    expect(feed(g, 1000, 2000, -70)).toEqual(['end@1800']);
  });
  it('drops a blip or a cough without ever confirming speech', () => {
    const g = createSpeechGate();
    expect([...feed(g, 0, 100, -20), ...feed(g, 100, 2000, -70)]).toEqual(['open@0', 'drop@900']);
    const h = createSpeechGate();
    expect([...feed(h, 0, 400, -20), ...feed(h, 400, 1500, -70)]).toEqual(['open@0', 'drop@1200']);
  });
  it('ends at the 60 s cap under constant noise, then waits for silence before opening again', () => {
    const g = createSpeechGate();
    expect(feed(g, 0, 61_000, -20)).toEqual(['open@0', 'start@500', 'end@60000']);
    expect(feed(g, 61_000, 61_100, -70)).toEqual([]);
    expect(feed(g, 61_100, 61_700, -20)).toEqual(['open@61100', 'start@61600']);
  });
});

describe('hands-free recording', () => {
  class FakeRecorder {
    state = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    start() {
      this.state = 'recording';
    }
    // Like MediaRecorder without a timeslice: all audio arrives in one event after stop().
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob([new Uint8Array(2000)]) });
      this.onstop?.();
    }
  }
  const make = () => {
    const recorders: FakeRecorder[] = [];
    let now = 0;
    const deps = {
      makeRecorder: () => {
        const r = new FakeRecorder();
        recorders.push(r);
        return r;
      },
      speechStart: vi.fn(),
      speechDrop: vi.fn(),
      sendClip: vi.fn(),
      now: () => now,
    };
    const hf = createHandsFree(deps);
    const feed = (to: number, db: number) => {
      for (; now < to; now += 50) hf.level(db, -45);
    };
    return { deps, hf, feed, recorders };
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('sends the audio recorded for an utterance, tagged as hands-free', async () => {
    const { deps, feed } = make();
    feed(1000, -20);
    feed(2000, -70);
    await flush();
    expect(deps.speechStart).toHaveBeenCalledTimes(1);
    const clip = deps.sendClip.mock.calls[0][0];
    expect(clip.bytes.length).toBe(2000);
    expect(clip.source).toBe('hands-free');
  });

  it('never interrupts her or sends anything for a cough', async () => {
    const { deps, feed } = make();
    feed(300, -20);
    feed(1500, -70);
    await flush();
    expect(deps.speechStart).not.toHaveBeenCalled();
    expect(deps.speechDrop).not.toHaveBeenCalled();
    expect(deps.sendClip).not.toHaveBeenCalled();
  });

  it('gives way to push-to-talk and resumes after', async () => {
    const { deps, hf, feed } = make();
    feed(800, -20);
    hf.pause(true);
    feed(3000, -70);
    feed(4000, -20);
    await flush();
    expect(deps.sendClip).not.toHaveBeenCalled();
    hf.pause(false);
    feed(5000, -20);
    feed(6000, -70);
    await flush();
    expect(deps.sendClip).toHaveBeenCalledTimes(1);
  });

  it('starts paused when push-to-talk is already recording', () => {
    const recorders: unknown[] = [];
    const hf = createHandsFree(
      { makeRecorder: () => (recorders.push(1), new FakeRecorder()), speechStart: vi.fn(), speechDrop: vi.fn(), sendClip: vi.fn(), now: () => 0 },
      true,
    );
    hf.level(-20, -45);
    expect(recorders).toHaveLength(0);
  });

  it('turning off mid-utterance discards it and takes her out of listening', async () => {
    const { deps, hf, feed } = make();
    feed(800, -20);
    hf.dispose();
    await flush();
    expect(deps.sendClip).not.toHaveBeenCalled();
    expect(deps.speechDrop).toHaveBeenCalledTimes(1);
  });
});

describe('hands-free', () => {
  const make = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-hf-'));
    return new LylaAssistant(structuredClone(DEFAULT_CONFIG), { memoryPath: path.join(dir, 'mem.json') });
  };
  const withVoice = (a: LylaAssistant, voice: Partial<typeof DEFAULT_CONFIG.voice>) =>
    a.setConfig({ ...a.getConfig(), voice: { ...a.getConfig().voice, ...voice } });

  it('defaults the toggle hotkey', () => {
    expect(mergeConfig({}).voice.handsFreeHotkey).toBe('Alt+Shift+Space');
  });

  it('is in the snapshot only while on and speech-to-text works', () => {
    const a = make();
    expect(a.getSnapshot().handsFree).toBeNull();
    withVoice(a, { alwaysListening: true, sttProvider: 'openai' });
    expect(a.getSnapshot().handsFree).toEqual({ deviceId: null, sensitivity: 0.55 });
    withVoice(a, { sttProvider: 'none' });
    expect(a.getSnapshot().handsFree).toBeNull();
  });

  it('toggles through the saver and says so', () => {
    const a = make();
    withVoice(a, { sttProvider: 'openai' });
    const save = vi.fn();
    a.toggleHandsFree(save);
    expect(save).toHaveBeenCalledWith(true);
    expect(a.getSnapshot().messages.at(-1)?.content).toBe('Hands-free listening is on.');
    withVoice(a, { alwaysListening: true });
    a.toggleHandsFree(save);
    expect(save).toHaveBeenLastCalledWith(false);
    expect(a.getSnapshot().messages.at(-1)?.content).toBe('Hands-free listening is off.');
  });

  it("explains instead of turning on when speech-to-text is off", () => {
    const a = make();
    const save = vi.fn();
    a.toggleHandsFree(save);
    expect(save).not.toHaveBeenCalled();
    expect(a.getSnapshot().messages.at(-1)?.content).toBe(
      'Speech-to-text is off — turn it on in Settings → Speech to text.',
    );
  });
});

describe('hands-free while she answers', () => {
  const clip = { bytes: new Uint8Array(10), mimeType: 'audio/webm', durationMs: 1500, source: 'hands-free' as const };

  it('a show or game opening the mic does not cut off her answer', async () => {
    const { assistant } = hearing(vi.fn(async () => ''));
    (assistant as unknown as { abort: AbortController }).abort = new AbortController();
    const stopped = vi.fn();
    assistant.on('stopSpeak', stopped);
    assistant.heardSpeech();
    expect(stopped).not.toHaveBeenCalled();
    expect(assistant.getSnapshot().state).not.toBe('listening');
  });

  it('stays quiet when a hands-free clip held no words, but a press still says so', async () => {
    const a = hearing(vi.fn(async () => '')).assistant;
    a.heardSpeech();
    expect(a.getSnapshot().state).toBe('listening');
    await a.hear(clip);
    expect(a.getSnapshot().messages.some((m) => m.content === "I didn't catch that.")).toBe(false);
    expect(a.getSnapshot().state).toBe('idle');
    const b = hearing(vi.fn(async () => '')).assistant;
    await b.hear({ ...clip, source: 'push-to-talk' });
    expect(b.getSnapshot().messages.at(-1)?.content).toBe("I didn't catch that.");
  });
});

describe('a long research answer', () => {
  const setup = (answerOnLastStep: boolean) => {
    const { assistant } = hearing(vi.fn());
    assistant.getConfig().llm.provider = 'openai';
    const calls: string[] = [];
    (assistant as unknown as { llm: LLMProvider }).llm = {
      id: 'fake',
      async *completeStream(request) {
        const last = request.messages.some((m) => m.content.includes('This is your last step'));
        calls.push(last ? 'last' : 'step');
        if (last && answerOnLastStep) yield { type: 'token', token: 'Here is what I found.' };
        else yield { type: 'tool_call', toolCall: { id: `c${calls.length}`, name: 'get_current_time', arguments: '{}' } };
        yield { type: 'done' };
      },
    };
    return { assistant, calls };
  };

  it('answers on the last step instead of going quiet', async () => {
    const { assistant, calls } = setup(true);
    await assistant.chat('why did they go down the waterfall?');
    expect(calls).toEqual(['step', 'step', 'step', 'step', 'step', 'last']);
    expect(assistant.getSnapshot().messages.at(-1)?.content).toBe('Here is what I found.');
  });

  it('says it ran out of steps if the model still wants a tool', async () => {
    const { assistant } = setup(false);
    await assistant.chat('why did they go down the waterfall?');
    const last = assistant.getSnapshot().messages.at(-1);
    expect(last?.content).toMatch(/ran out of research steps/);
    expect(last?.toolCalls).toBeUndefined();
    expect(assistant.getSnapshot().state).toBe('idle');
  });
});
