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

/** A tab in a browser window's tab strip; `window` is the window's handle. */
export interface BrowserTab {
  window: number;
  browser: string;
  title: string;
  selected: boolean;
}

/** `previous` is the tab that window was on; `front` says whether Windows let the browser come forward. */
export type TabSwitch = { ok: true; previous: string | null; front: boolean } | { ok: false; error: string };

export interface WindowInspector {
  readonly id: string;
  getForegroundWindow(): Promise<ForegroundWindow | null>;
  /** Apps in Windows' microphone privacy record; null when unavailable. */
  getMicrophoneUsers?(): Promise<MicEntry[] | null>;
  /** Open tabs in every browser window; null when they can't be read. */
  listBrowserTabs?(): Promise<BrowserTab[] | null>;
  /** Switch to the tab and bring its browser window forward; null when the helper failed. */
  selectBrowserTab?(tab: BrowserTab): Promise<TabSwitch | null>;
  /** Release background resources such as helper processes. */
  dispose?(): void;
}

export class StubWindowInspector implements WindowInspector {
  readonly id = 'stub';

  async getForegroundWindow(): Promise<ForegroundWindow | null> {
    return null;
  }
}
