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

/** A visible top-level app window; `window` is its handle. */
export interface AppWindow {
  window: number;
  process: string;
  processId: number;
  title: string;
  minimized: boolean;
}

/** One app in Windows' now-playing list (the media panel by the volume control). */
export interface MediaSession {
  /** App id, e.g. Spotify.exe or Chrome; Firefox reports a hash. */
  app: string;
  playing: boolean;
  title: string;
  artist: string;
}

export type WindowAction = 'minimize' | 'restore' | 'close';
export type WindowActionResult = { ok: true } | { ok: false; error: string };

/** A control on the page showing in the browser. `index` is its place in page order, good until the page changes. */
export interface PageElement {
  index: number;
  role: string;
  name: string;
  offscreen: boolean;
  password: boolean;
}

export interface BrowserPage {
  window: number;
  browser: string;
  title: string;
  elements: PageElement[];
}

/** `index` and `name` must still agree when the helper acts, or it refuses: the page changed. */
export type PageAction =
  | { window: number; action: 'scroll'; direction: 'down' | 'up' | 'top' | 'bottom' }
  | { window: number; action: 'click' | 'scrollto'; index: number; name: string }
  | { window: number; action: 'type'; index: number; name: string; text: string; submit: boolean };

export interface WindowInspector {
  readonly id: string;
  getForegroundWindow(): Promise<ForegroundWindow | null>;
  /** Apps in Windows' microphone privacy record; null when unavailable. */
  getMicrophoneUsers?(): Promise<MicEntry[] | null>;
  /** Open tabs in every browser window; null when they can't be read. */
  listBrowserTabs?(): Promise<BrowserTab[] | null>;
  /** Switch to the tab and bring its browser window forward; null when the helper failed. */
  selectBrowserTab?(tab: BrowserTab): Promise<TabSwitch | null>;
  /** Visible app windows, without the taskbar or desktop; null when they can't be read. */
  listWindows?(): Promise<AppWindow[] | null>;
  /** Close is a normal close request (like clicking X), never a force-quit. */
  setWindow?(window: number, action: WindowAction): Promise<WindowActionResult | null>;
  closeBrowserTab?(tab: BrowserTab): Promise<WindowActionResult | null>;
  /** Controls on the page showing in the frontmost browser window. */
  readPage?(): Promise<BrowserPage | { error: string } | null>;
  /** Typing and scrolling bring the browser forward and send keys only while it stays in front. */
  actOnPage?(action: PageAction): Promise<WindowActionResult | null>;
  /** What apps report playing; null when unavailable. Titles only, never a screenshot. */
  getNowPlaying?(): Promise<MediaSession[] | null>;
  /** Release background resources such as helper processes. */
  dispose?(): void;
}

export class StubWindowInspector implements WindowInspector {
  readonly id = 'stub';

  async getForegroundWindow(): Promise<ForegroundWindow | null> {
    return null;
  }
}
