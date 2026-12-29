// Opens the hidden window that draws her. Started by render.mjs, with the job as JSON.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const job = JSON.parse(process.env.WATCH_HEAD_JOB);
app.setPath('userData', path.join(path.dirname(job.pack), 'head-render', 'profile'));

let ended = false;
function end(ok, text) {
  if (ended) return;
  ended = true;
  (ok ? process.stdout : process.stderr).write(`${text}\n`, () => app.exit(ok ? 0 : 1));
}

app.whenReady().then(() => {
  // A model must hold everything it needs. One that asks for a file or an address could be after something else.
  const work = path.join(path.dirname(job.pack), 'head-render');
  const own = ['page.html', 'page.js'].map((name) => pathToFileURL(path.join(work, name)).href);
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, ({ url }, reply) => {
    const cancel = !own.includes(url) && !/^(blob|data):/.test(url);
    reply({ cancel });
    if (cancel) end(false, `Stopped: this model asks for something outside its own file: ${url}`);
  });
  const window = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
  });
  ipcMain.on('ready', () => window.webContents.send('job', job));
  ipcMain.on('say', (_event, text) => process.stdout.write(`${text}\n`));
  ipcMain.on('end', (_event, ok, text) => end(ok, text));
  window.webContents.on('render-process-gone', (_event, details) => end(false, `Drawing stopped: ${details.reason}`));
  window.loadFile(path.join(work, 'page.html'));
});
