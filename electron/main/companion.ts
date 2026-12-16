import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  screen,
  Tray,
  type IpcMainEvent,
  type MenuItemConstructorOptions,
} from 'electron';
import type { LylaAssistant } from '../../core/assistant';
import { logger } from '../../core/logging';
import { nowPlaying, type NowPlaying } from '../../core/proactiveRules';
import { IPC, type CompanionConfig, type LylaConfig } from '../../shared/types';
import type { Rect } from '../../vision/types';
import type { MicEntry, WindowInspector } from '../../vision/window/inspector';
import { keepBottomRight, micInUse, overlayPosition, overlaySize, shouldBeQuiet } from './companionRules';

const QUIET_POLL_MS = 3000;
/** Polls between now-playing checks (15 s). */
const MEDIA_EVERY = 5;

export interface CompanionDeps {
  preload: string;
  loadView(win: BrowserWindow, hash?: string): void;
  iconPath: string;
  inspector: WindowInspector;
  assistant: LylaAssistant;
  getConfig(): LylaConfig;
  applyConfig(partial: Partial<LylaConfig>): LylaConfig;
  showMain(): void;
  /** Whether the main window is on screen, so telemetry resumes only if someone can see it. */
  mainVisible(): boolean;
}

export interface Companion {
  /** Settings changed somewhere else: rebuild the tray menu and re-apply overlay visibility. */
  refresh(): void;
  /** Resize the overlay for a size not saved yet, while a Settings slider moves. */
  previewSize(companion: CompanionConfig): void;
  setUpdateReady(version: string): void;
  dispose(): void;
}

/** The overlay window, tray icon, quiet mode, and pausing while the PC is locked. */
export function startCompanion(deps: CompanionDeps): Companion {
  let muted = false;
  let dnd = false;
  let quiet = false;
  let quietReason = '';
  let suspended = false;
  let ready = false;
  let updateVersion: string | null = null;
  let size = overlaySize(deps.getConfig().companion);
  // The size the saved position was last kept in step with.
  let savedSize = size;

  const place = () =>
    overlayPosition(
      deps.getConfig().companion.overlayPosition,
      screen.getAllDisplays().map((d) => d.workArea),
      screen.getPrimaryDisplay().workArea,
      size,
    );

  const overlay = new BrowserWindow({
    ...size,
    ...place(),
    title: 'LYLA overlay',
    frame: false,
    // Without this, Windows can draw a title bar on the frameless overlay.
    thickFrame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    // Never the active window unless typing: Windows draws a title bar on it after it was active.
    focusable: false,
    show: false,
    webPreferences: { preload: deps.preload, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // Above borderless-fullscreen games, for apps on the allow list.
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setIgnoreMouseEvents(true, { forward: true });
  // Alt+F4 on the overlay turns it off (the tray brings it back) instead of destroying it.
  let quitting = false;
  const onBeforeQuit = () => {
    quitting = true;
  };
  app.on('before-quit', onBeforeQuit);
  overlay.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    deps.applyConfig({ companion: { ...deps.getConfig().companion, overlay: false } });
    refresh();
  });
  overlay.once('ready-to-show', () => {
    ready = true;
    applyState();
  });
  deps.loadView(overlay, 'overlay');

  // setBounds, not setPosition: moving between screens with different scaling can resize a window.
  const moveTo = (x: number, y: number) => {
    if (!overlay.isDestroyed()) overlay.setBounds({ x: Math.round(x), y: Math.round(y), ...size });
  };
  const replace = () => {
    const p = place();
    moveTo(p.x, p.y);
  };
  screen.on('display-removed', replace);
  screen.on('display-metrics-changed', replace);

  const fromOverlay = (e: IpcMainEvent) => !overlay.isDestroyed() && e.sender === overlay.webContents;
  const onInteractive = (e: IpcMainEvent, on: unknown) => {
    if (fromOverlay(e) && typeof on === 'boolean') overlay.setIgnoreMouseEvents(!on, { forward: true });
  };
  const onTyping = (e: IpcMainEvent, on: unknown) => {
    if (!fromOverlay(e) || typeof on !== 'boolean') return;
    overlay.setFocusable(on);
    if (on) overlay.focus();
  };
  const onDrag = (e: IpcMainEvent, dx: unknown, dy: unknown) => {
    if (!fromOverlay(e) || typeof dx !== 'number' || typeof dy !== 'number') return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const [x, y] = overlay.getPosition();
    moveTo(x! + dx, y! + dy);
  };
  const onDragEnd = (e: IpcMainEvent) => {
    if (!fromOverlay(e)) return;
    const [x, y] = overlay.getPosition();
    deps.applyConfig({ companion: { ...deps.getConfig().companion, overlayPosition: { x: x!, y: y! } } });
  };
  const onShowMain = (e: IpcMainEvent) => {
    if (fromOverlay(e)) deps.showMain();
  };
  ipcMain.on(IPC.OVERLAY_INTERACTIVE, onInteractive);
  ipcMain.on(IPC.OVERLAY_TYPING, onTyping);
  ipcMain.on(IPC.OVERLAY_DRAG, onDrag);
  ipcMain.on(IPC.OVERLAY_DRAG_END, onDragEnd);
  ipcMain.on(IPC.SHOW_MAIN, onShowMain);

  function applyState(): void {
    deps.assistant.setSilenced(muted || quiet);
    if (!ready || overlay.isDestroyed()) return;
    const want = deps.getConfig().companion.overlay && !quiet;
    // showInactive: appearing must never take focus from a game or a call.
    if (want && !overlay.isVisible()) overlay.showInactive();
    else if (!want && overlay.isVisible()) overlay.hide();
  }

  const icon = nativeImage.createFromPath(deps.iconPath);
  const traySize = Math.round(16 * screen.getPrimaryDisplay().scaleFactor);
  const tray = new Tray(icon.isEmpty() ? icon : icon.resize({ width: traySize, height: traySize }));
  tray.setToolTip('LYLA');
  tray.on('click', () => deps.showMain());

  function rebuildMenu(): void {
    const config = deps.getConfig();
    const items: MenuItemConstructorOptions[] = [
      { label: 'Open LYLA', click: () => deps.showMain() },
      { type: 'separator' },
      {
        label: 'Show overlay',
        type: 'checkbox',
        checked: config.companion.overlay,
        click: (item) => {
          deps.applyConfig({ companion: { ...deps.getConfig().companion, overlay: item.checked } });
          refresh();
        },
      },
      {
        label: 'Mute',
        type: 'checkbox',
        checked: muted,
        click: (item) => {
          muted = item.checked;
          refresh();
        },
      },
      {
        label: 'Pause vision',
        type: 'checkbox',
        checked: config.vision.paused,
        click: (item) => {
          deps.applyConfig({ vision: { ...deps.getConfig().vision, paused: item.checked } });
          refresh();
        },
      },
      {
        label: 'Do Not Disturb',
        type: 'checkbox',
        checked: dnd,
        click: (item) => {
          dnd = item.checked;
          rebuildMenu();
          void poll();
        },
      },
    ];
    if (updateVersion) {
      items.push({ type: 'separator' }, { label: `Update ${updateVersion} ready, installs when you quit`, enabled: false });
    }
    items.push({ type: 'separator' }, { label: 'Quit LYLA', click: () => app.quit() });
    tray.setContextMenu(Menu.buildFromTemplate(items));
  }

  /** Change the window's size without moving what's on screen. */
  function setSize(next: typeof size): void {
    if (overlay.isDestroyed() || (next.width === size.width && next.height === size.height)) return;
    const [x, y] = overlay.getPosition();
    const pos = keepBottomRight({ x: x!, y: y! }, size, next);
    size = next;
    moveTo(pos.x, pos.y);
  }

  /** Orb ↔ 3D character, or her size from Settings. */
  function resize(): void {
    setSize(overlaySize(deps.getConfig().companion));
    if (overlay.isDestroyed() || (size.width === savedSize.width && size.height === savedSize.height)) return;
    savedSize = size;
    // A saved spot is the top-left corner, so it must follow; with none, placement is already bottom-right.
    if (deps.getConfig().companion.overlayPosition) {
      const [x, y] = overlay.getPosition();
      deps.applyConfig({ companion: { ...deps.getConfig().companion, overlayPosition: { x: x!, y: y! } } });
    }
  }

  function refresh(): void {
    resize();
    rebuildMenu();
    applyState();
  }

  let polling = false;
  let media: NowPlaying[] = [];
  let polls = 0;
  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      let foreground = null;
      let mic: MicEntry[] | null = null;
      if (!suspended) {
        [foreground, mic] = await Promise.all([
          deps.inspector.getForegroundWindow().catch(() => null),
          deps.inspector.getMicrophoneUsers?.().catch(() => null) ?? null,
        ]);
      }
      const displayRects: Rect[] = screen.getAllDisplays().flatMap((d) => [
        d.bounds,
        // The helper may report physical pixels when display scaling is on.
        ...(process.platform === 'win32' ? [screen.dipToScreenRect(null, d.bounds)] : []),
      ]);
      const micBusy = micInUse(mic, process.execPath);
      const next = shouldBeQuiet({
        dnd,
        micInUse: micBusy,
        foreground,
        displayRects,
        allowApps: deps.getConfig().companion.allowFullscreenApps,
        ownPid: process.pid,
      });
      const reason = !next ? '' : dnd ? 'Do Not Disturb' : micBusy ? 'microphone in use' : `fullscreen ${foreground?.processName}`;
      if (next !== quiet || reason !== quietReason) {
        logger.info('companion', next ? `Quiet: ${reason}` : 'Quiet mode off');
        quiet = next;
        quietReason = reason;
        applyState();
      }
      // Now-playing every 15 s; window titles only when a player gave no title.
      if (suspended) media = [];
      else if (polls++ % MEDIA_EVERY === 0) {
        const sessions = (await deps.inspector.getNowPlaying?.().catch(() => null)) ?? [];
        const untitled = sessions.some((s) => s.playing && !s.title.trim());
        const windows = untitled ? ((await deps.inspector.listWindows?.().catch(() => null)) ?? null) : null;
        media = nowPlaying(sessions, windows, foreground);
      }
      deps.assistant.observeActivity({
        now: Date.now(),
        media,
        foreground,
        idleMs: powerMonitor.getSystemIdleTime() * 1000,
        locked: suspended,
        ownPid: process.pid,
        quiet: next,
      });
    } finally {
      polling = false;
    }
  }
  const pollTimer = setInterval(() => void poll(), QUIET_POLL_MS);

  const suspend = () => {
    if (suspended) return;
    suspended = true;
    deps.assistant.setVisionSuspended(true);
    deps.assistant.setTelemetryActive(false);
  };
  const resume = () => {
    if (!suspended) return;
    suspended = false;
    deps.assistant.setVisionSuspended(false);
    deps.assistant.setTelemetryActive(deps.mainVisible());
  };
  powerMonitor.on('lock-screen', suspend);
  powerMonitor.on('suspend', suspend);
  powerMonitor.on('unlock-screen', resume);
  powerMonitor.on('resume', resume);

  rebuildMenu();
  void poll();

  return {
    refresh,
    previewSize: (companion) => setSize(overlaySize(companion)),
    setUpdateReady(version) {
      updateVersion = version;
      rebuildMenu();
    },
    dispose() {
      clearInterval(pollTimer);
      app.off('before-quit', onBeforeQuit);
      powerMonitor.off('lock-screen', suspend);
      powerMonitor.off('suspend', suspend);
      powerMonitor.off('unlock-screen', resume);
      powerMonitor.off('resume', resume);
      screen.off('display-removed', replace);
      screen.off('display-metrics-changed', replace);
      ipcMain.off(IPC.OVERLAY_INTERACTIVE, onInteractive);
      ipcMain.off(IPC.OVERLAY_TYPING, onTyping);
      ipcMain.off(IPC.OVERLAY_DRAG, onDrag);
      ipcMain.off(IPC.OVERLAY_DRAG_END, onDragEnd);
      ipcMain.off(IPC.SHOW_MAIN, onShowMain);
      tray.destroy();
      if (!overlay.isDestroyed()) overlay.destroy();
    },
  };
}
