import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Opens URLs and applications for LYLA's tools. Injected so tests never launch anything. */
export interface Launcher {
  openUrl(url: string): Promise<void>;
  openApp(name: string): Promise<void>;
}

/**
 * App names reach `cmd /c start`, and cmd treats characters such as & | < > ^ %
 * as syntax, so only plain names get through: letters, digits, spaces, and . _ + -.
 */
const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,63}$/;

/** Scripts and installers run code rather than open an app, so they are refused by name. */
const RUNNABLE_FILE = /\.(bat|cmd|com|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|msi|msp|scr|lnk|reg|cpl|pif)$/i;

/** Returns why the name cannot be launched, or null when it is safe to pass to `start`. */
export function appNameProblem(name: string): string | null {
  if (!APP_NAME.test(name)) {
    return `"${name}" is not a plain application name. Use letters, numbers, spaces, dots, or dashes.`;
  }
  if (RUNNABLE_FILE.test(name)) {
    return `"${name}" is a script or installer, not an application.`;
  }
  return null;
}

/** Parses a web address. Only http and https are opened; other schemes can start arbitrary handlers. */
export function parseWebUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export const windowsLauncher: Launcher = {
  async openUrl(url) {
    // Hands the URL to the default browser without any shell parsing it.
    await execFileAsync('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true });
  },
  async openApp(name) {
    // `start` finds registered apps such as chrome or msedge. Callers check the
    // name with appNameProblem first.
    await execFileAsync('cmd.exe', ['/d', '/c', 'start', '', name], { windowsHide: true });
  },
};
