import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../config/defaults';
import { LylaAssistant } from '../core/assistant';
import type { LLMProvider } from '../ai/llm/provider';
import { OpenAiCompatibleSpeechToText, pcmToWav, type SpeechToTextProvider } from '../ai/speech/stt';
import type { SpeakPayload } from '../shared/types';

const PCM = new Uint8Array(16000).map((_, i) => i & 0xff);
const REPLY = ['The first sentence is here. ', 'The second one follows now.'];
const SENTENCES = ['The first sentence is here.', 'The second one follows now.'];

type Synthesize = (req: { text: string; format?: string }) => Promise<{ bytes: Uint8Array; mimeType: string }>;

/** An assistant with a fake ear, brain and voice, recording what it sends out. */
function made(options: { heard?: string; tokens?: string[]; brain?: LLMProvider['completeStream']; voice?: boolean; stt?: boolean } = {}) {
  const config = structuredClone(DEFAULT_CONFIG);
  if (options.voice !== false) {
    config.voice = { ...config.voice, enabled: true, ttsProvider: 'elevenlabs', apiKey: 'k', voiceId: 'v' };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-watch-'));
  const assistant = new LylaAssistant(config, { memoryPath: path.join(dir, 'mem.json') });
  const synthesize = vi.fn<Synthesize>(async () => ({ bytes: new Uint8Array([1, 2]), mimeType: 'audio/pcm;rate=16000' }));
  const transcribe = vi.fn<SpeechToTextProvider['transcribe']>(async () => options.heard ?? 'hello from my wrist');
  const inside = assistant as unknown as { voice: unknown; stt: unknown; llm: unknown };
  inside.voice = { synthesize };
  if (options.stt !== false) inside.stt = { id: 'fake', transcribe };
  inside.llm = {
    id: 'fake',
    completeStream:
      options.brain ??
      async function* () {
        for (const token of options.tokens ?? REPLY) yield { type: 'token', token };
        yield { type: 'done' };
      },
  };
  const spoken: SpeakPayload[] = [];
  const notes: string[] = [];
  const done = vi.fn();
  assistant.on('speak', (p) => spoken.push(p));
  assistant.on('watchNote', (text) => notes.push(text));
  assistant.on('watchDone', done);
  const state = () => assistant.getSnapshot().state;
  return { assistant, synthesize, transcribe, spoken, notes, done, state };
}
const settle = () => new Promise((r) => setTimeout(r, 20));

afterEach(() => vi.unstubAllGlobals());

describe('while the user talks to the watch', () => {
  it('writes a remark but does not say it aloud on the PC', async () => {
    const { assistant, spoken } = made();
    assistant.watchListening(true);
    assistant.postRemark('You have been at this for a while.');
    await settle();
    expect(assistant.getSnapshot().messages.at(-1)?.content).toBe('You have been at this for a while.');
    expect(spoken).toHaveLength(0);
    assistant.watchListening(false);
    assistant.postRemark('Now I may speak.');
    await settle();
    expect(spoken).toHaveLength(1);
  });
});

describe('a turn from the watch', () => {
  it('transcribes the sound as a WAV holding exactly what was sent', async () => {
    const { assistant, transcribe } = made();
    await assistant.hearFromWatch(PCM, { voice: true });
    const [audio, mimeType] = transcribe.mock.calls[0]!;
    expect(mimeType).toBe('audio/wav');
    expect(audio).toEqual(pcmToWav(PCM, 16000));
    const wav = Buffer.from(audio);
    expect(wav.toString('latin1', 0, 4) + wav.toString('latin1', 8, 16)).toBe('RIFFWAVEfmt ');
    expect([wav.readUInt32LE(4), wav.readUInt16LE(22), wav.readUInt32LE(24), wav.readUInt16LE(34), wav.readUInt32LE(40)]).toEqual([
      36 + PCM.length, 1, 16000, 16, PCM.length,
    ]);
    expect(wav.subarray(44)).toEqual(Buffer.from(PCM));
    expect(assistant.getSnapshot().messages[0]?.content).toBe('hello from my wrist');
  });

  it('names the file by its type, because OpenAI goes by the name', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"text":"hi"}'));
    const stt = new OpenAiCompatibleSpeechToText('http://127.0.0.1:1/v1', 'm', '', fetchImpl as never);
    await stt.transcribe(PCM, 'audio/wav');
    const form = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
    expect((form.get('file') as unknown as File).name).toBe('speech.wav');
  });

  it('speaks to the watch, in order, as 16 kHz sound', async () => {
    const { assistant, spoken, synthesize } = made();
    await assistant.hearFromWatch(PCM, { voice: true });
    await vi.waitFor(() => expect(spoken).toHaveLength(2));
    expect(spoken.map((p) => [p.to, p.text])).toEqual(SENTENCES.map((s) => ['watch', s]));
    expect(synthesize).toHaveBeenCalledWith(expect.objectContaining({ format: 'pcm16k' }));
  });

  it('asks ElevenLabs for 16 kHz PCM only for the watch', async () => {
    const { ElevenLabsVoiceProvider } = await import('../ai/speech/providers');
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(new Uint8Array([1, 2])));
    vi.stubGlobal('fetch', fetchMock);
    const voice = new ElevenLabsVoiceProvider({ ...DEFAULT_CONFIG.voice, apiKey: 'k', voiceId: 'v' });
    expect((await voice.synthesize({ text: 'a', format: 'pcm16k' })).mimeType).toBe('audio/pcm;rate=16000');
    expect((await voice.synthesize({ text: 'a' })).mimeType).toBe('audio/mpeg');
    expect(fetchMock.mock.calls.map(([url]) => String(url).split('/v1')[1])).toEqual([
      '/text-to-speech/v?output_format=pcm_16000',
      '/text-to-speech/v',
    ]);
  });

  it('speaks while the PC is silenced, before or during the turn; the PC still does not', async () => {
    const { assistant, spoken } = made();
    assistant.setSilenced(true);
    const turn = assistant.hearFromWatch(PCM, { voice: true });
    assistant.setSilenced(false);
    assistant.setSilenced(true);
    await turn;
    await vi.waitFor(() => expect(spoken).toHaveLength(2));
    assistant.playbackIdle('watch');
    await assistant.chat('from the PC');
    await settle();
    expect(spoken).toHaveLength(2);
  });

  it.each([
    ['ElevenLabs is not set up', { voice: false }, { voice: true }],
    ['the watch is muted', {}, { voice: false }],
  ])('sends the words alone when %s', async (_why, setup, ask) => {
    const { assistant, spoken, synthesize, done } = made(setup);
    await assistant.hearFromWatch(PCM, ask);
    expect(spoken.map((p) => [p.to, p.text, p.base64])).toEqual(SENTENCES.map((s) => ['watch', s, '']));
    expect(synthesize).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('sends the words of every sentence when her voice fails', async () => {
    const { assistant, spoken, synthesize, notes, done } = made();
    synthesize.mockRejectedValue(new Error('no credit'));
    await assistant.hearFromWatch(PCM, { voice: true });
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(spoken.map((p) => [p.text, p.base64])).toEqual(SENTENCES.map((s) => [s, '']));
    expect(notes).toEqual(["I couldn't speak that aloud: no credit"]);
  });

  it('names what is missing when it cannot hear', async () => {
    const { assistant, notes, done, state } = made({ stt: false });
    expect(assistant.watchMissing()).toBe('stt');
    await assistant.hearFromWatch(PCM, { voice: true });
    expect(notes).toEqual([expect.stringContaining('Settings → Speech to text')]);
    expect(done).toHaveBeenCalledTimes(1);
    expect(state()).toBe('idle');
  });

  it('lists what is missing', () => {
    expect(made().assistant.watchMissing()).toBe('');
    expect(made({ voice: false }).assistant.watchMissing()).toBe('voice');
    expect(made({ voice: false, stt: false }).assistant.watchMissing()).toBe('stt,voice');
  });

  it('is over once, when her voice has finished playing', async () => {
    const { assistant, done, spoken, state } = made();
    await assistant.hearFromWatch(PCM, { voice: true });
    await vi.waitFor(() => expect(spoken).toHaveLength(2));
    await settle();
    assistant.playbackIdle('pc');
    expect(done).not.toHaveBeenCalled();
    expect(state()).toBe('speaking');
    assistant.playbackIdle('watch');
    assistant.playbackIdle('watch');
    expect(done).toHaveBeenCalledTimes(1);
    expect(state()).toBe('idle');
  });

  it('is over once when nothing was heard', async () => {
    const { assistant, notes, done } = made({ heard: ' ' });
    await assistant.hearFromWatch(PCM, { voice: true });
    expect(notes).toEqual(["I didn't catch that."]);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('is over once, and says why, when the model fails', async () => {
    const { assistant, notes, done } = made({
      // eslint-disable-next-line require-yield
      brain: async function* () {
        throw new Error('model is down');
      },
    });
    await assistant.hearFromWatch(PCM, { voice: true });
    expect(notes).toEqual(['I hit a problem: model is down']);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('is over once when the words were a command', async () => {
    const { assistant, done, state } = made({ heard: '/settings' });
    await assistant.hearFromWatch(PCM, { voice: true });
    expect(done).toHaveBeenCalledTimes(1);
    expect(state()).toBe('idle');
  });

  it('gives way to a message on the PC, whose reply plays on the PC', async () => {
    const { assistant, spoken, done } = made();
    await assistant.hearFromWatch(PCM, { voice: true });
    await vi.waitFor(() => expect(spoken).toHaveLength(2));
    await assistant.chat('typed on the PC');
    expect(done).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(spoken).toHaveLength(4));
    expect(spoken.map((p) => p.to)).toEqual(['watch', 'watch', 'pc', 'pc']);
  });

  it('takes over from a reply on the PC', async () => {
    const { assistant, spoken } = made();
    await assistant.chat('typed on the PC');
    await vi.waitFor(() => expect(spoken).toHaveLength(2));
    const stopped = vi.fn();
    assistant.on('stopSpeak', stopped);
    await assistant.hearFromWatch(PCM, { voice: true });
    expect(stopped).toHaveBeenCalled();
    await vi.waitFor(() => expect(spoken).toHaveLength(4));
    expect(spoken[3]!.to).toBe('watch');
  });

  it('finishes silently when the watch is gone', async () => {
    let more!: () => void;
    const gate = new Promise<void>((r) => (more = r));
    const { assistant, spoken, state } = made({
      brain: async function* () {
        yield { type: 'token', token: REPLY[0]! };
        await gate;
        yield { type: 'token', token: REPLY[1]! };
        yield { type: 'done' };
      },
    });
    const turn = assistant.hearFromWatch(PCM, { voice: true });
    await vi.waitFor(() => expect(spoken).toHaveLength(1));
    assistant.watchGone();
    more();
    await turn;
    await settle();
    expect(spoken).toHaveLength(1);
    const last = assistant.getSnapshot().messages.at(-1)!;
    expect([last.content, last.status]).toEqual([REPLY.join(''), 'complete']);
    expect(state()).toBe('idle');
  });

  it('leaves announcements to the PC afterwards', async () => {
    const { assistant, spoken } = made();
    await assistant.hearFromWatch(PCM, { voice: true });
    await vi.waitFor(() => expect(spoken).toHaveLength(2));
    await settle();
    assistant.playbackIdle('watch');
    assistant.announce({ pluginId: 't', importance: 'info', text: 'Boss fight incoming!', speak: true });
    await vi.waitFor(() => expect(spoken).toHaveLength(3));
    expect(spoken[2]!.to).toBe('pc');
  });
});

describe('talking to the watch next to a listening PC', () => {
  const clip = { bytes: new Uint8Array(10), mimeType: 'audio/webm', durationMs: 1500, source: 'hands-free' };

  it('stops her and ignores the PC microphone until the question has been answered', async () => {
    const { assistant, transcribe, spoken, state } = made();
    await assistant.chat('typed on the PC');
    await vi.waitFor(() => expect(state()).toBe('speaking'));
    assistant.watchListening(true);
    expect(state()).toBe('idle');
    assistant.heardSpeech();
    expect(state()).toBe('idle');
    await assistant.hear(clip);
    expect(transcribe).not.toHaveBeenCalled();

    await assistant.hearFromWatch(PCM, { voice: true });
    await vi.waitFor(() => expect(spoken).toHaveLength(4));
    await assistant.hear(clip); // the PC hearing her voice from the watch
    expect(transcribe).toHaveBeenCalledTimes(1);
    await settle();
    assistant.playbackIdle('watch');
    await assistant.hear(clip);
    expect(transcribe).toHaveBeenCalledTimes(2);
  });

  it('listens again when no question came', async () => {
    const { assistant, transcribe } = made();
    assistant.watchListening(true);
    assistant.watchListening(false);
    await assistant.hear(clip);
    expect(transcribe).toHaveBeenCalledTimes(1);
  });
});

describe('a confirmation shown in two places', () => {
  it('closes everywhere once answered, and says which kind of turn asked', async () => {
    const { assistant } = made();
    const asked: Array<{ id: string; from: string }> = [];
    const closed = vi.fn();
    assistant.on('confirm', (p) => asked.push(p));
    assistant.on('confirmClosed', closed);
    const ask = (assistant as unknown as { askConfirm(m: string): Promise<boolean> }).askConfirm('Sure?');
    expect(asked).toEqual([{ id: expect.any(String), message: 'Sure?', from: 'pc' }]);
    assistant.resolveConfirm(asked[0]!.id, true);
    assistant.resolveConfirm(asked[0]!.id, false);
    expect(await ask).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
