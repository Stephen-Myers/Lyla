import { useEffect } from 'react';
import type { SpeakPayload } from '@shared/types';

/** Plays spoken sentences from the main process in order, and says when the queue runs dry. */
export function useVoicePlayback() {
  useEffect(() => {
    const api = window.lyla;
    if (!api) return;
    const queue: SpeakPayload[] = [];
    let audio: HTMLAudioElement | null = null;
    let url: string | null = null;

    const release = () => {
      if (audio) {
        audio.onended = null;
        audio.onerror = null;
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
        const bytes = Uint8Array.from(atob(next.base64), (c) => c.charCodeAt(0));
        url = URL.createObjectURL(new Blob([bytes], { type: next.mimeType || 'audio/mpeg' }));
        const el = new Audio(url);
        audio = el;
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
      queue.push(payload);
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
