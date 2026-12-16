import { useEffect } from 'react';
import type { SpeakPayload } from '@shared/types';
import { gestureFromText, LEVEL_FRAME_MS, loudnessLevels, moodFromText } from '@shared/avatar';

interface Clip {
  payload: SpeakPayload;
  bytes: Uint8Array<ArrayBuffer>;
  /** Mouth movement, decoded as soon as the clip arrives; null if it can't be decoded. */
  levels: Promise<number[] | null>;
}

let decoder: OfflineAudioContext | null = null;

/** Decoding needs no running audio or animation frames, so it works while this window is minimized. */
function decodeLevels(bytes: Uint8Array<ArrayBuffer>): Promise<number[] | null> {
  decoder ??= new OfflineAudioContext(1, 1, 16000);
  return decoder
    .decodeAudioData(bytes.slice().buffer)
    .then((buffer) => loudnessLevels(buffer.getChannelData(0), buffer.sampleRate, LEVEL_FRAME_MS))
    .catch(() => null);
}

/** Plays spoken sentences from the main process in order, and says when the queue runs dry. */
export function useVoicePlayback() {
  useEffect(() => {
    const api = window.lyla;
    if (!api) return;
    const queue: Clip[] = [];
    let audio: HTMLAudioElement | null = null;
    let url: string | null = null;

    const release = () => {
      if (audio) {
        audio.onended = null;
        audio.onerror = null;
        audio.onplaying = null;
        audio.pause();
        audio.src = '';
        audio = null;
      }
      if (url) {
        URL.revokeObjectURL(url);
        url = null;
      }
    };

    const playNext = () => {
      release();
      const next = queue.shift();
      if (!next) {
        // Also reached after a clip fails, so she never stays "speaking" with nothing playing.
        api.playbackIdle();
        return;
      }
      try {
        url = URL.createObjectURL(new Blob([next.bytes], { type: next.payload.mimeType || 'audio/mpeg' }));
        const el = new Audio(url);
        audio = el;
        // Both avatars (here and in the overlay) get the clip's mouth movement through the main process.
        el.onplaying = () => {
          void next.levels.then((levels) => {
            if (audio !== el || !levels) return;
            const text = next.payload.text;
            api.avatarCue({ levels, frameMs: LEVEL_FRAME_MS, atMs: el.currentTime * 1000, mood: moodFromText(text), gesture: gestureFromText(text) });
          });
        };
        // ended, error and a rejected play() can overlap: only the first moves on.
        const done = () => {
          if (audio === el) playNext();
        };
        el.onended = done;
        el.onerror = done;
        void el.play().catch(done);
      } catch {
        playNext();
      }
    };

    const unSpeak = api.onSpeak((payload: SpeakPayload) => {
      try {
        const bytes = Uint8Array.from(atob(payload.base64), (c) => c.charCodeAt(0));
        queue.push({ payload, bytes, levels: decodeLevels(bytes) });
      } catch {
        // Unreadable clip: skipped. Falling through still reports idle if nothing else is playing.
      }
      if (!audio) playNext();
    });

    const unStop = api.onStopSpeak(() => {
      queue.length = 0;
      release();
    });

    return () => {
      unSpeak();
      unStop();
      queue.length = 0;
      release();
    };
  }, []);
}
