/** Speech-to-text through any OpenAI-compatible transcription server. */

import type { LlmConfig, VoiceConfig } from '../../shared/types';

export const MAX_CLIP_BYTES = 10 * 1024 * 1024;
/** Shorter recordings are accidental presses. */
export const MIN_CLIP_MS = 500;

export interface SpeechToTextProvider {
  readonly id: string;
  transcribe(audio: Uint8Array, mimeType: string, signal?: AbortSignal): Promise<string>;
}

/** 16-bit mono sound with the header that makes it a WAV file. */
export function pcmToWav(pcm: Uint8Array, rate: number): Uint8Array {
  const wav = new Uint8Array(44 + pcm.length);
  const view = new DataView(wav.buffer);
  const text = (at: number, value: string) => wav.set(new TextEncoder().encode(value), at);
  text(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // plain PCM
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, pcm.length, true);
  wav.set(pcm, 44);
  return wav;
}

const isOpenAiHost = (url: string): boolean => {
  try {
    return new URL(url).hostname === 'api.openai.com';
  } catch {
    return false;
  }
};

export class OpenAiCompatibleSpeechToText implements SpeechToTextProvider {
  readonly id = 'openai';
  private baseUrl: string;

  constructor(
    baseUrl: string,
    private model: string,
    private apiKey: string,
    private fetchImpl: typeof fetch = fetch,
  ) {
    this.baseUrl = baseUrl.trim().replace(/\/+$/, '');
  }

  async transcribe(audio: Uint8Array, mimeType: string, signal?: AbortSignal): Promise<string> {
    if (!this.apiKey && isOpenAiHost(this.baseUrl)) {
      throw new Error('Speech-to-text needs an OpenAI API key. Add it in Settings → Voice.');
    }
    const form = new FormData();
    form.append('file', new Blob([audio as Uint8Array<ArrayBuffer>], { type: mimeType }), mimeType.startsWith('audio/wav') ? 'speech.wav' : 'speech.webm');
    form.append('model', this.model);
    const response = await this.fetchImpl(`${this.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {},
      body: form,
      signal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => response.statusText);
      throw new Error(`Transcription error ${response.status}: ${detail}`);
    }
    const json = (await response.json()) as { text?: unknown };
    return typeof json.text === 'string' ? json.text.trim() : '';
  }
}

/** The chat key goes only to OpenAI's own server, never to another one. */
export function speechToTextKey(voice: VoiceConfig, llm: LlmConfig): string {
  const own = voice.sttApiKey.trim();
  if (own) return own;
  return llm.provider === 'openai' && isOpenAiHost(voice.sttBaseUrl) ? llm.apiKey.trim() : '';
}

export function createSpeechToTextProvider(voice: VoiceConfig, llm: LlmConfig): SpeechToTextProvider | null {
  if (voice.sttProvider !== 'openai') return null;
  return new OpenAiCompatibleSpeechToText(voice.sttBaseUrl, voice.sttModel, speechToTextKey(voice, llm));
}

export type ClipCheck =
  | { ok: true; bytes: Uint8Array; mimeType: string; durationMs: number }
  | { ok: false; reason: 'too-short' | 'invalid' | 'error'; message: string };

/** A clip arriving from the renderer over IPC: check it before it goes anywhere. */
export function checkClip(clip: unknown): ClipCheck {
  const invalid: ClipCheck = { ok: false, reason: 'invalid', message: 'the recording was not usable' };
  if (!clip || typeof clip !== 'object') return invalid;
  const c = clip as Record<string, unknown>;
  if (typeof c.error === 'string') return { ok: false, reason: 'error', message: c.error };
  if (typeof c.durationMs === 'number' && c.durationMs < MIN_CLIP_MS) {
    return { ok: false, reason: 'too-short', message: 'too short' };
  }
  if (!(c.bytes instanceof Uint8Array) || c.bytes.length === 0 || c.bytes.length > MAX_CLIP_BYTES) return invalid;
  if (typeof c.mimeType !== 'string' || !c.mimeType.startsWith('audio/')) return invalid;
  return { ok: true, bytes: c.bytes, mimeType: c.mimeType, durationMs: typeof c.durationMs === 'number' ? c.durationMs : 0 };
}
