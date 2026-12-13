/**
 * Hands-free listening: turns microphone loudness readings into events.
 * open  - first sound: start recording locally (so the first syllable isn't lost); nothing is sent.
 * start - sound has lasted 500 ms: it's speech, so interrupt her.
 * end   - 800 ms of silence after speech: send the recording.
 * drop  - silence before speech was confirmed (a cough, a click): discard it, nothing was sent.
 * Pure (no audio APIs), so Vitest can test it; the renderer feeds it every ~50 ms.
 */

/** Sensitivity 0..1 → speech threshold in dBFS: higher sensitivity hears quieter speech. */
export function thresholdDb(sensitivity: number): number {
  const s = Math.min(1, Math.max(0, Number.isFinite(sensitivity) ? sensitivity : 0.55));
  return -30 - 30 * s;
}

export type GateEvent = 'open' | 'start' | 'end' | 'drop';

export function createSpeechGate(opts: { silenceMs?: number; minSpeechMs?: number; maxMs?: number } = {}) {
  const { silenceMs = 800, minSpeechMs = 500, maxMs = 60_000 } = opts;
  let phase: 'idle' | 'pending' | 'speaking' | 'capped' = 'idle';
  let firstLoud = 0;
  let quietSince: number | null = null;

  return {
    push(levelDb: number, threshold: number, now: number): GateEvent | null {
      const loud = levelDb >= threshold;
      if (phase === 'capped') {
        if (!loud) phase = 'idle';
        return null;
      }
      if (phase === 'idle') {
        if (!loud) return null;
        phase = 'pending';
        firstLoud = now;
        quietSince = null;
        return 'open';
      }
      if (phase === 'speaking' && now - firstLoud >= maxMs) {
        // Wait for a quiet reading before listening again, so constant noise can't loop.
        phase = 'capped';
        return 'end';
      }
      if (loud) {
        quietSince = null;
        if (phase === 'pending' && now - firstLoud >= minSpeechMs) {
          phase = 'speaking';
          return 'start';
        }
        return null;
      }
      quietSince ??= now;
      if (now - quietSince < silenceMs) return null;
      const event = phase === 'speaking' ? 'end' : 'drop';
      phase = 'idle';
      return event;
    },
    reset(): void {
      phase = 'idle';
      quietSince = null;
    },
  };
}
