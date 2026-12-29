// Opens the hidden window that draws her. Started by render.mjs, with the job as JSON.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('node:path');

const job = JSON.parse(process.env.WATCH_HEAD_JOB);
app.setPath('userData', path.join(path.dirname(job.pack), 'head-render', 'profile'));

function end(ok, text) {
  (ok ? process.stdout : process.stderr).write(`${text}\n`, () => app.exit(ok ? 0 : 1));
}

app.whenReady().then(() => {
  // A model file has no business fetching anything.
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, reply) => reply({ cancel: true }));
  const window = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
  });
  ipcMain.on('ready', () => window.webContents.send('job', job));
  ipcMain.on('say', (_event, text) => process.stdout.write(`${text}\n`));
  ipcMain.on('end', (_event, ok, text) => end(ok, text));
  window.webContents.on('render-process-gone', (_event, details) => end(false, `Drawing stopped: ${details.reason}`));
  window.loadFile(path.join(path.dirname(job.pack), 'head-render', 'page.html'));
});
