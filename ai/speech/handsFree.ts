/**
 * Hands-free recording logic, without audio APIs so Vitest can drive it with a fake recorder.
 * The renderer hook supplies MediaRecorder and loudness readings.
 */
import type { VoiceClip } from '../../shared/types';
import { createSpeechGate } from './gate';

export interface RecorderLike {
  state: string;
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  start(): void;
  stop(): void;
}

export interface HandsFreeDeps {
  makeRecorder(): RecorderLike | null;
  /** Speech confirmed: show she is listening (it interrupts her only once it holds words). */
  speechStart(): void;
  /** A confirmed utterance went nowhere: take her out of listening. */
  speechDrop(): void;
  sendClip(clip: VoiceClip): void;
  now(): number;
}

export function createHandsFree(deps: HandsFreeDeps, startPaused = false) {
  const gate = createSpeechGate();
  let paused = startPaused;
  let recorder: RecorderLike | null = null;
  let startedAt = 0;
  let confirmed = false;

  /** Stops the current recording; `send` decides whether its audio goes to LYLA. */
  const finish = (send: boolean) => {
    const rec = recorder;
    const wasConfirmed = confirmed;
    recorder = null;
    confirmed = false;
    if (!rec) return;
    if (rec.state === 'inactive') {
      if (send || wasConfirmed) deps.speechDrop();
      return;
    }
    if (!send) {
      rec.onstop = null;
      rec.ondataavailable = null;
      rec.stop();
      if (wasConfirmed) deps.speechDrop();
      return;
    }
    const durationMs = deps.now() - startedAt;
    rec.onstop = async () => {
      const mimeType = rec.mimeType || 'audio/webm';
      const blob = new Blob(chunksOf.get(rec) ?? [], { type: mimeType });
      deps.sendClip({ bytes: new Uint8Array(await blob.arrayBuffer()), mimeType, durationMs, source: 'hands-free' });
    };
    rec.stop();
  };

  // Each recorder keeps its own audio: MediaRecorder delivers the last chunk after stop().
  const chunksOf = new WeakMap<RecorderLike, Blob[]>();

  return {
    level(levelDb: number, threshold: number): void {
      if (paused) return;
      const event = gate.push(levelDb, threshold, deps.now());
      if (event === 'open') {
        const rec = deps.makeRecorder();
        if (!rec) return;
        const chunks: Blob[] = [];
        chunksOf.set(rec, chunks);
        rec.ondataavailable = (e) => {
          if (e.data.size) chunks.push(e.data);
        };
        recorder = rec;
        startedAt = deps.now();
        rec.start();
      } else if (event === 'start') {
        if (!recorder) return;
        confirmed = true;
        deps.speechStart();
      } else if (event === 'end') finish(true);
      else if (event === 'drop') finish(false);
    },
    /** Push-to-talk is recording (true) or done (false). */
    pause(on: boolean): void {
      if (on) finish(false);
      gate.reset();
      paused = on;
    },
    dispose(): void {
      finish(false);
    },
  };
}
