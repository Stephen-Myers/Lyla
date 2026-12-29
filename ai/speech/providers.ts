/** Voice provider abstractions. */

import type { VoiceConfig } from '../../shared/types';

export interface VoiceSynthesizeRequest {
  text: string;
  voiceId?: string;
  speed?: number;
  /** 'pcm16k' is 16 kHz 16-bit mono without a header, for the watch. */
  format?: 'mp3' | 'pcm16k';
  signal?: AbortSignal;
}

export interface SynthesizedAudio {
  mimeType: string;
  bytes: Uint8Array;
}

export interface VoiceProvider {
  readonly id: string;
  synthesize(request: VoiceSynthesizeRequest): Promise<SynthesizedAudio>;
  stop(): Promise<void>;
}

export class NoopVoiceProvider implements VoiceProvider {
  readonly id = 'none';
  async synthesize(): Promise<SynthesizedAudio> {
    return { mimeType: 'audio/mpeg', bytes: new Uint8Array() };
  }
  async stop(): Promise<void> {}
}

export function createVoiceProvider(config: VoiceConfig): VoiceProvider {
  if (!config.enabled || config.ttsProvider === 'none') {
    return new NoopVoiceProvider();
  }
  if (config.ttsProvider === 'elevenlabs') {
    return new ElevenLabsVoiceProvider(config);
  }
  return new NoopVoiceProvider();
}

export class ElevenLabsVoiceProvider implements VoiceProvider {
  readonly id = 'elevenlabs';
  /** Requests in flight. A new one doesn't cancel the others: sentences are made one after another. */
  private inFlight = new Set<AbortController>();

  constructor(private config: VoiceConfig) {}

  async synthesize(request: VoiceSynthesizeRequest): Promise<SynthesizedAudio> {
    const voiceId = (request.voiceId || this.config.voiceId || '').trim();
    const apiKey = this.config.apiKey.trim();
    if (!apiKey) {
      throw new Error('ElevenLabs API key is missing. Add it in Settings → Voice.');
    }
    if (!voiceId) {
      throw new Error('ElevenLabs voice ID is missing. Paste it in Settings → Voice.');
    }

    const abort = new AbortController();
    if (request.signal?.aborted) abort.abort();
    request.signal?.addEventListener('abort', () => abort.abort(), { once: true });
    this.inFlight.add(abort);
    try {
      return await this.request(request.text, voiceId, apiKey, request.format === 'pcm16k', abort.signal);
    } finally {
      this.inFlight.delete(abort);
    }
  }

  private async request(text: string, voiceId: string, apiKey: string, pcm: boolean, signal: AbortSignal): Promise<SynthesizedAudio> {
    const modelId = this.config.modelId || 'eleven_multilingual_v2';
    const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}${pcm ? '?output_format=pcm_16000' : ''}`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: pcm ? 'audio/pcm' : 'audio/mpeg',
      },
      body: JSON.stringify({
        text,
        model_id: modelId,
        voice_settings: {
          stability: 0.45,
          similarity_boost: 0.8,
          style: 0.35,
          use_speaker_boost: true,
        },
      }),
      signal,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => response.statusText);
      throw new Error(`ElevenLabs error ${response.status}: ${detail}`);
    }

    const buffer = new Uint8Array(await response.arrayBuffer());
    return { mimeType: pcm ? 'audio/pcm;rate=16000' : 'audio/mpeg', bytes: buffer };
  }

  async stop(): Promise<void> {
    for (const abort of this.inFlight) abort.abort();
    this.inFlight.clear();
  }
}

/** Strip markdown / UI noise so TTS sounds natural. */
export function textForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/[#*_~>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
