import type { CompanionConfig } from '../../shared/types';
import type { Rect } from '../../vision/types';
import type { ForegroundWindow, MicEntry } from '../../vision/window/inspector';

// No Electron import here, so the decisions can be unit tested.

const EDGE_TOLERANCE_PX = 2;
const OVERLAY_MARGIN_PX = 24;

/**
 * True when the window lines up with a whole display. A maximized window sticks
 * out 8 px on each side, so "covers" isn't enough; the edges must match.
 */
export function isFullscreen(win: Rect, displayRects: Rect[]): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) <= EDGE_TOLERANCE_PX;
  return displayRects.some(
    (d) =>
      near(win.x, d.x) &&
      near(win.y, d.y) &&
      near(win.x + win.width, d.x + d.width) &&
      near(win.y + win.height, d.y + d.height),
  );
}

/** Another program is using the microphone. LYLA's own use doesn't count. */
export function micInUse(entries: MicEntry[] | null, ownExePath: string): boolean {
  if (!entries) return false;
  const own = ownExePath.toLowerCase();
  return entries.some(
    (e) => e.stop === 0 && e.start > 0 && e.app.replace(/#/g, '\\').toLowerCase() !== own,
  );
}

export interface QuietInput {
  dnd: boolean;
  micInUse: boolean;
  foreground: ForegroundWindow | null;
  displayRects: Rect[];
  allowApps: string[];
  ownPid: number;
}

const stripExe = (name: string) => name.trim().toLowerCase().replace(/\.exe$/, '');

export function shouldBeQuiet(input: QuietInput): boolean {
  if (input.dnd || input.micInUse) return true;
  const fg = input.foreground;
  if (!fg?.bounds) return false;
  if (fg.processId === input.ownPid) return false;
  const name = stripExe(fg.processName);
  // Clicking the desktop puts Explorer's screen-sized window in front.
  if (name === 'explorer') return false;
  if (input.allowApps.some((app) => stripExe(app) === name)) return false;
  return isFullscreen(fg.bounds, input.displayRects);
}

/** The saved spot if the overlay's centre is still on a screen, else bottom-right of the primary. */
export function overlayPosition(
  saved: { x: number; y: number } | null,
  workAreas: Rect[],
  primaryWorkArea: Rect,
  size: { width: number; height: number },
): { x: number; y: number } {
  if (saved) {
    const cx = saved.x + size.width / 2;
    const cy = saved.y + size.height / 2;
    const onScreen = workAreas.some(
      (a) => cx >= a.x && cx < a.x + a.width && cy >= a.y && cy < a.y + a.height,
    );
    if (onScreen) return saved;
  }
  return {
    x: primaryWorkArea.x + primaryWorkArea.width - size.width - OVERLAY_MARGIN_PX,
    y: primaryWorkArea.y + primaryWorkArea.height - size.height - OVERLAY_MARGIN_PX,
  };
}

type Size = { width: number; height: number };

/** The orb's window, or the 3D character plus room for the speech bubble and text box. */
export function overlaySize(c: Pick<CompanionConfig, 'avatar' | 'avatarWidth' | 'avatarHeight'>): Size {
  return c.avatar === 'vrm'
    ? { width: Math.max(360, c.avatarWidth + 180), height: c.avatarHeight + 220 }
    : { width: 340, height: 260 };
}

/** The overlay's content sits in its bottom-right corner, so a resize keeps that corner still. */
export function keepBottomRight(pos: { x: number; y: number }, from: Size, to: Size): { x: number; y: number } {
  return { x: pos.x + from.width - to.width, y: pos.y + from.height - to.height };
}
