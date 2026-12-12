/**
 * The talk key: press to start recording, press again to send, Esc to cancel.
 * Global shortcuts only report key presses, never releases, so this toggles
 * instead of holding. No Electron import, so Vitest can test it.
 */

export const MAX_LISTEN_MS = 60_000;

export interface PushToTalkDeps {
  canListen(): boolean;
  /** Speech-to-text isn't set up: bring up the window to type instead. */
  fallback(): void;
  start(): void;
  finish(action: 'stop' | 'cancel'): void;
  /** Esc is a global shortcut only while recording, so it isn't taken from other apps. */
  armEscape(on: boolean): void;
}

export function createPushToTalk(deps: PushToTalkDeps) {
  let timer: ReturnType<typeof setTimeout> | null = null;

  const finish = (action: 'stop' | 'cancel') => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    deps.armEscape(false);
    deps.finish(action);
  };

  return {
    press(): void {
      if (timer) return finish('stop');
      if (!deps.canListen()) return deps.fallback();
      deps.start();
      deps.armEscape(true);
      timer = setTimeout(() => finish('stop'), MAX_LISTEN_MS);
    },
    escape(): void {
      finish('cancel');
    },
    /** The recording ended on its own (mic error, headset unplugged): forget it, send nothing. */
    reset(): void {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      deps.armEscape(false);
    },
    dispose(): void {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
