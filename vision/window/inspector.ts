import type { Rect } from '../types';

export interface ForegroundWindow {
  title: string;
  processName: string;
  processId: number | null;
  exePath: string | null;
  bounds: Rect | null;
}

/** One app in Windows' microphone privacy record. `stop` is 0 while the app is using the mic. */
export interface MicEntry {
  app: string;
  start: number;
  stop: number;
}

export interface WindowInspector {
  readonly id: string;
  getForegroundWindow(): Promise<ForegroundWindow | null>;
  /** Apps in Windows' microphone privacy record; null when unavailable. */
  getMicrophoneUsers?(): Promise<MicEntry[] | null>;
  /** Release background resources such as helper processes. */
  dispose?(): void;
}

export class StubWindowInspector implements WindowInspector {
  readonly id = 'stub';

  async getForegroundWindow(): Promise<ForegroundWindow | null> {
    return null;
  }
}
