import { useEffect } from 'react';
import type { ListenCommand } from '@shared/types';

interface Recording {
  recorder: MediaRecorder | null;
  chunks: Blob[];
  startedAt: number;
  /** Set when stop or cancel arrives, possibly before the mic has opened. */
  ended: 'stop' | 'cancel' | null;
}

/** Whether push-to-talk is recording, for hands-free to stand aside. */
let pttActive = false;
const pttListeners = new Set<(on: boolean) => void>();
const setPtt = (on: boolean) => {
  if (on === pttActive) return;
  pttActive = on;
  pttListeners.forEach((cb) => cb(on));
};
export const isPushToTalkActive = () => pttActive;
export function onPushToTalk(cb: (on: boolean) => void): () => void {
  pttListeners.add(cb);
  return () => pttListeners.delete(cb);
}

export const closeMic = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

export async function openMic(deviceId: string | null): Promise<MediaStream> {
  if (deviceId) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId } } });
    } catch (error) {
      const name = (error as DOMException).name;
      // The chosen microphone is gone: fall back to the default one.
      if (name !== 'OverconstrainedError' && name !== 'NotFoundError') throw error;
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: true });
}

/** Push-to-talk recording. The mic is open only between the main process's start and stop or cancel. */
export function useMicrophone() {
  useEffect(() => {
    const api = window.lyla;
    if (!api) return;
    let current: Recording | null = null;

    const end = (how: 'stop' | 'cancel') => {
      if (!current) return;
      current.ended = how;
      setPtt(false);
      if (current.recorder && current.recorder.state !== 'inactive') current.recorder.stop();
      current = null;
    };

    const start = (deviceId: string | null) => {
      end('cancel');
      const rec: Recording = { recorder: null, chunks: [], startedAt: 0, ended: null };
      current = rec;
      setPtt(true);
      openMic(deviceId)
        .then((stream) => {
          if (rec.ended) {
            closeMic(stream);
            // Stopped before the mic opened: main drops this as too short and goes idle.
            if (rec.ended === 'stop') void api.voiceClip({ bytes: new Uint8Array(0), mimeType: 'audio/webm', durationMs: 0 });
            return;
          }
          let recorder: MediaRecorder;
          try {
            recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
          } catch (error) {
            closeMic(stream);
            throw error;
          }
          rec.recorder = recorder;
          recorder.ondataavailable = (event) => {
            if (event.data.size) rec.chunks.push(event.data);
          };
          recorder.onstop = async () => {
            closeMic(stream);
            if (rec.ended === null) {
              // Stopped on its own, e.g. the headset was unplugged.
              if (current === rec) current = null;
              setPtt(false);
              void api.voiceClip({ error: 'the microphone stopped' });
              return;
            }
            if (rec.ended !== 'stop') return;
            const mimeType = recorder.mimeType || 'audio/webm';
            const blob = new Blob(rec.chunks, { type: mimeType });
            void api.voiceClip({
              bytes: new Uint8Array(await blob.arrayBuffer()),
              mimeType,
              durationMs: Date.now() - rec.startedAt,
            });
          };
          // An unplugged mic ends its track but leaves the recorder running; stop it so onstop reports it.
          // (Our own track.stop() calls don't fire 'ended'.)
          for (const track of stream.getAudioTracks()) {
            track.addEventListener('ended', () => {
              if (recorder.state !== 'inactive') recorder.stop();
            });
          }
          rec.startedAt = Date.now();
          recorder.start();
        })
        .catch((error: unknown) => {
          if (current === rec) current = null;
          setPtt(false);
          if (rec.ended === 'cancel') return;
          void api.voiceClip({ error: error instanceof Error ? error.message : String(error) });
        });
    };

    const off = api.onVoiceListen((command: ListenCommand) => {
      if (command.action === 'start') start(command.deviceId);
      else end(command.action);
    });

    return () => {
      off();
      end('cancel');
    };
  }, []);
}
