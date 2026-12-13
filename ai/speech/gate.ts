/**
 * Hands-free listening: turns microphone loudness readings into start / end / drop.
 * Pure (no audio APIs), so Vitest can test it; the renderer feeds it every ~50 ms.
 */

/** Sensitivity 0..1 → speech threshold in dBFS: higher sensitivity hears quieter speech. */
export function thresholdDb(sensitivity: number): number {
  const s = Math.min(1, Math.max(0, Number.isFinite(sensitivity) ? sensitivity : 0.55));
  return -30 - 30 * s;
}

export type GateEvent = 'start' | 'end' | 'drop';

export function createSpeechGate(opts: { startMs?: number; silenceMs?: number; minSpeechMs?: number; maxMs?: number } = {}) {
  const { startMs = 150, silenceMs = 800, minSpeechMs = 500, maxMs = 60_000 } = opts;
  let phase: 'idle' | 'pending' | 'speaking' | 'capped' = 'idle';
  let firstLoud = 0;
  let lastLoud = 0;
  let startedAt = 0;
  let quietSince: number | null = null;

  return {
    push(levelDb: number, threshold: number, now: number): GateEvent | null {
      const loud = levelDb >= threshold;
      switch (phase) {
        case 'idle':
          if (loud) {
            phase = 'pending';
            firstLoud = now;
          }
          return null;
        case 'pending':
          if (!loud) {
            phase = 'idle';
            return null;
          }
          if (now - firstLoud < startMs) return null;
          phase = 'speaking';
          startedAt = lastLoud = now;
          quietSince = null;
          return 'start';
        case 'speaking':
          if (now - startedAt >= maxMs) {
            // Wait for a quiet reading before listening again, so constant noise can't loop.
            phase = 'capped';
            return 'end';
          }
          if (loud) {
            lastLoud = now;
            quietSince = null;
            return null;
          }
          quietSince ??= now;
          if (now - quietSince < silenceMs) return null;
          phase = 'idle';
          return lastLoud - firstLoud < minSpeechMs ? 'drop' : 'end';
        case 'capped':
          if (!loud) phase = 'idle';
          return null;
      }
    },
    reset(): void {
      phase = 'idle';
      quietSince = null;
    },
  };
}
