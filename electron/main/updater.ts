import { app } from 'electron';
import electronUpdater from 'electron-updater';
import { logger } from '../../core/logging';

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Installed builds check GitHub Releases at startup and every 6 hours, download
 * in the background, and install when LYLA quits.
 */
export function startUpdater(onReady: (version: string) => void): void {
  if (!app.isPackaged) return;
  // electron-updater is CommonJS; its named exports aren't visible to ESM.
  const { autoUpdater } = electronUpdater;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', (info) => {
    logger.info('updater', `Update ${info.version} downloaded; it installs when LYLA quits`);
    onReady(info.version);
  });
  autoUpdater.on('error', (error) => logger.warn('updater', 'Update check failed', String(error)));
  const check = () => void autoUpdater.checkForUpdates().catch(() => undefined);
  check();
  setInterval(check, CHECK_INTERVAL_MS).unref();
}
