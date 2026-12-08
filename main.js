/* RSIS-AICD Telemetry - desktop shell (Electron main process).
 *
 * The operator app itself is the same web app that the robot serves on :8080 (web/), bundled here and loaded
 * from disk. It talks to the robot exactly like the browser version:
 *   - rosbridge v2 WebSocket   ws://rsis.local:9090   (live telemetry, commands, services)
 *   - rsis_telemetry server    http://rsis.local:8080 (/media photos, /api ops, /api/download zips; CORS *)
 * Both addresses can be changed in the app (Connect dialog, key M). Mock mode needs no robot.
 *
 * What the desktop shell adds:
 *   - every download (run zips, logs, session export, CSV, snapshots) is saved without a dialog into one
 *     folder, by default Documents\RSIS-AICD Telemetry, and the app shows where it went;
 *   - a menu: open that folder, change it, switch mock / real robot, full screen, zoom;
 *   - photos and files opened from the Results tab open in their own window;
 *   - one instance only; window size and position are remembered;
 *   - updates from GitHub Releases: Help ▸ Check for updates, then Download, then Restart and install.
 * Security: contextIsolation on, nodeIntegration off, sandbox on, the main window cannot navigate away from
 * the bundled app, and only http(s) links can open windows.
 */
'use strict';
const { app, BrowserWindow, Menu, shell, dialog, session, screen } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');

const APP_NAME = 'RSIS-AICD Telemetry';
app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId('edu.emu.rsis-aicd.telemetry');

if (!app.requestSingleInstanceLock()) { app.quit(); }

// ------------------------------------------------------------------ settings (userData/settings.json)
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = {};
function loadSettings() {
  try { settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) || {}; } catch (_) { settings = {}; }
  if (!settings.saveDir) settings.saveDir = path.join(app.getPath('documents'), APP_NAME);
}
function saveSettings() {
  try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch (_) { /* not fatal */ }
}

// ------------------------------------------------------------------ main window
let win = null;
const INDEX = path.join(__dirname, 'web', 'index.html');

function load(query) { return win.loadFile(INDEX, query ? { query } : undefined); }

function createWindow() {
  let b = settings.bounds || {};
  const onScreen = (r) => r && Number.isFinite(r.x) && screen.getAllDisplays().some((d) => {
    const a = d.workArea; return r.x + 100 > a.x && r.y + 50 > a.y && r.x + 100 < a.x + a.width && r.y + 50 < a.y + a.height; });
  if (b.x !== undefined && !onScreen(b)) b = { width: b.width, height: b.height };
  win = new BrowserWindow({
    width: b.width || 1440, height: b.height || 900, x: b.x, y: b.y,
    minWidth: 1024, minHeight: 640, show: false, backgroundColor: '#0B0B0C', title: APP_NAME,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, backgroundThrottling: false },
  });
  if (settings.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  setTimeout(() => { if (win && !win.isDestroyed() && !win.isVisible()) win.show(); }, 8000);   // never stay invisible
  const remember = () => { if (!win.isMaximized() && !win.isFullScreen()) settings.bounds = win.getBounds(); settings.maximized = win.isMaximized(); };
  win.on('resize', remember); win.on('move', remember);
  win.on('close', () => { remember(); saveSettings(); });
  win.on('closed', () => { win = null; });

  const wc = win.webContents;
  // the operator app keeps a live link: keep timers running when the window is in the background
  const indexUrl = pathToFileURL(INDEX).href;
  wc.on('will-navigate', (e, url) => { if (url.split(/[?#]/)[0] !== indexUrl) { e.preventDefault(); openExternalSafe(url); } });
  wc.setWindowOpenHandler(({ url }) => {
    if (!/^https?:\/\//i.test(url)) return { action: 'deny' };
    return { action: 'allow', overrideBrowserWindowOptions: {
      width: 1100, height: 800, autoHideMenuBar: true, backgroundColor: '#0B0B0C', title: APP_NAME,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } } };
  });
  win.on('unresponsive', () => {
    dialog.showMessageBox(win, { type: 'warning', title: APP_NAME, message: 'The app is not responding.', detail: 'Wait, or reload the view. The robot keeps running; its own watchdog stops the motors if commands stop.', buttons: ['Wait', 'Reload'], defaultId: 0, cancelId: 0 })
      .then((r) => { if (r.response === 1 && win) wc.forcefullyCrashRenderer(); });
  });
  let crashes = [];
  wc.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit' || !win) return;
    crashes = crashes.filter((t) => Date.now() - t < 60000).concat(Date.now());
    if (crashes.length > 3) { dialog.showErrorBox(APP_NAME, 'The app view crashed ' + crashes.length + ' times in a minute (' + d.reason + '). Please restart the app.'); return; }
    dialog.showMessageBox(win, { type: 'error', title: APP_NAME, message: 'The app view stopped (' + d.reason + ').', detail: 'It will reload now. The robot keeps running; its own watchdog stops the motors if commands stop.', buttons: ['Reload'] })
      .then(() => { if (win && !win.isDestroyed()) load(); });
  });
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => { if (isMain && code !== -3) setTimeout(() => { if (win && !win.isDestroyed()) load(); }, 1500); });
  load(process.argv.includes('--mock') ? { mock: '1' } : process.argv.includes('--live') ? { live: '1' } : undefined);
}

function openExternalSafe(url) { if (/^https?:\/\//i.test(url)) shell.openExternal(url); }

// ------------------------------------------------------------------ downloads: no dialog, one folder
function uniquePath(dir, name) {
  const safe = (name || 'download').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 180);
  const ext = path.extname(safe), base = safe.slice(0, safe.length - ext.length);
  let p = path.join(dir, safe), i = 1;
  while (fs.existsSync(p)) p = path.join(dir, `${base} (${i++})${ext}`);
  return p;
}
function toast(text, kind) {
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript(`window.RSIS && RSIS.toast && RSIS.toast(${JSON.stringify(text)}, ${JSON.stringify(kind || '')})`).catch(() => {});
}
function hookDownloads(ses) {
  ses.on('will-download', (_e, item) => {
    try { fs.mkdirSync(settings.saveDir, { recursive: true }); } catch (_) { /* reported on failure below */ }
    const target = uniquePath(settings.saveDir, item.getFilename());
    item.setSavePath(target);
    toast('Saving ' + path.basename(target) + ' …');
    item.once('done', (_ev, state) => {
      if (state === 'completed') toast('Saved: ' + target);
      else toast('Download ' + state + ': ' + path.basename(target) + (state === 'interrupted' ? ' (robot unreachable or stopped sending)' : ''), 'err');
    });
  });
}


// ------------------------------------------------------------------ updates (GitHub Releases, electron-updater)
// A release is made by pushing a tag vX.Y.Z to the GitHub repo: the GitHub Actions workflow builds the Windows
// installer and publishes it with latest.yml. The installed app checks that file 5 s after start and every 6 h,
// and the user clicks Download, then Restart and install. Nothing is downloaded or installed without a click.
// The portable .exe cannot replace itself: it only offers to open the release page.
let autoUpdater = null;
try { ({ autoUpdater } = require('electron-updater')); } catch (_) { autoUpdater = null; }
const PKG = require('./package.json');
const RELEASES_URL = (PKG.homepage || 'https://github.com/MerchTheMech/rsis-aicd-telemetry') + '/releases/latest';
const isPortable = !!process.env.PORTABLE_EXECUTABLE_DIR;
const upd = { state: 'idle', version: null, pct: 0, manual: false };
const UPD_TEST = process.env.RSIS_UPDATE_TEST_ANSWER;   // test hook: '0' or '1' auto-answers the update dialogs

let asking = null;
function ask(opts) {
  if (asking) return asking.then(() => ask(opts));
  const p = askNow(opts); asking = p.finally(() => { asking = null; }); return p;
}
function askNow(opts) {
  if (UPD_TEST !== undefined) { console.log('[update-dialog] ' + opts.message); return Promise.resolve({ response: Number(UPD_TEST) }); }
  return dialog.showMessageBox(win, { type: 'info', title: APP_NAME, noLink: true, ...opts });
}
// the robot must not be driving or on a mission when the app closes for the update
function robotBusy() {
  if (!win) return Promise.resolve(false);
  return win.webContents.executeJavaScript(`(() => { const s = window.RSIS_APP && RSIS_APP.store; if (!s) return false;
    const m = s.mission && !['IDLE', 'DONE', 'ABORTED'].includes(s.mission.state);
    const armed = s.base && s.base.state_name === 'ARMED'; return !!(m || armed); })()`).catch(() => false);
}
function setUpd(state, extra) { Object.assign(upd, { state }, extra || {}); buildMenu(); }

function setupUpdater() {
  if (!autoUpdater || (!app.isPackaged && !process.env.RSIS_UPDATE_FORCE_DEV)) return;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;     // install only when the user says so
  autoUpdater.allowDowngrade = false;
  if (process.env.RSIS_UPDATE_FEED) autoUpdater.setFeedURL({ provider: 'generic', url: process.env.RSIS_UPDATE_FEED });  // tests
  if (process.env.RSIS_UPDATE_FORCE_DEV) autoUpdater.forceDevUpdateConfig = true;
  autoUpdater.on('update-available', async (info) => {
    setUpd('available', { version: info.version });
    toast('Update ' + info.version + ' is available (Help ▸ Update).');
    if (isPortable) {
      const r = await ask({ message: 'RSIS-AICD Telemetry ' + info.version + ' is available.', detail: 'You are using the portable version, which cannot update itself. Open the download page?', buttons: ['Open download page', 'Later'], defaultId: 0, cancelId: 1 });
      if (r.response === 0) openExternalSafe(RELEASES_URL);
      return;
    }
    const r = await ask({ message: 'RSIS-AICD Telemetry ' + info.version + ' is available (you have ' + app.getVersion() + ').',
      detail: 'Download it now? It downloads in the background (about 100 MB) and you keep working.', buttons: ['Download', 'Later'], defaultId: 0, cancelId: 1 });
    if (r.response === 0) startDownload();
  });
  autoUpdater.on('update-not-available', () => {
    setUpd('latest');
    if (upd.manual) ask({ message: 'You have the latest version (' + app.getVersion() + ').', buttons: ['OK'] });
  });
  autoUpdater.on('download-progress', (p) => {
    const pct = Math.round(p.percent || 0), step = Math.floor(pct / 10) !== Math.floor(upd.pct / 10); upd.pct = pct;
    if (step) buildMenu();
    if (win && !win.isDestroyed()) { win.setProgressBar((p.percent || 0) / 100); win.setTitle(APP_NAME + ' — downloading update ' + upd.pct + ' %'); }
  });
  autoUpdater.on('update-downloaded', (info) => {
    if (win) { win.setProgressBar(-1); win.setTitle(APP_NAME); }
    setUpd('ready', { version: info.version });
    promptInstall();
  });
  autoUpdater.on('error', (e) => {
    if (win) { win.setProgressBar(-1); win.setTitle(APP_NAME); }
    const was = upd.state; setUpd('error');
    // offline (no internet on the robot's Wi-Fi) is normal: only report it when the user asked
    if (upd.manual || was === 'downloading') ask({ type: 'warning', message: 'Update failed.', detail: String((e && e.message) || e).split('\n')[0] + '\n\nThe robot Wi-Fi usually has no internet: connect the laptop to the internet and try Help ▸ Check for updates again.', buttons: ['OK'] });
  });
  setTimeout(() => checkUpdates(false), 5000);
  setInterval(() => checkUpdates(false), 6 * 3600 * 1000);
}
function checkUpdates(manual) {
  if (!autoUpdater || (!app.isPackaged && !process.env.RSIS_UPDATE_FORCE_DEV)) {
    if (manual) ask({ message: 'Updates work only in the installed app.', buttons: ['OK'] });
    return;
  }
  if (upd.state === 'downloading' || upd.state === 'checking') return;
  if (upd.state === 'available' && !manual) return;   // already offered; the menu keeps the Download item
  if (upd.state === 'ready') { promptInstall(); return; }
  upd.manual = manual; setUpd('checking');
  autoUpdater.checkForUpdates().catch(() => { /* reported by the error event */ });
}
function startDownload() {
  setUpd('downloading', { pct: 0 });
  toast('Downloading update ' + upd.version + ' …');
  autoUpdater.downloadUpdate().catch(() => { /* reported by the error event */ });
}
async function promptInstall() {
  const busy = await robotBusy();
  const r = await ask({ message: 'Update ' + upd.version + ' is ready to install.',
    detail: (busy ? 'The robot is ARMED or on a mission. Stop and disarm it first: the app closes for about 10 s while it updates, and the robot stops when the link drops.\n\n' : 'The app closes for about 10 s and opens again. Your settings, PIN and saved files are kept.\n\n') + 'Restart and install now?',
    buttons: ['Restart and install', 'Later'], defaultId: busy ? 1 : 0, cancelId: 1 });
  if (r.response === 0) { if (UPD_TEST !== undefined) console.log('[update-install] quitAndInstall'); autoUpdater.quitAndInstall(true, true); }
}
function updateMenuItem() {
  const label = { available: 'Download update ' + upd.version, downloading: 'Downloading update … ' + upd.pct + ' %', ready: 'Restart and install update ' + upd.version, checking: 'Checking for updates …' }[upd.state] || 'Check for updates';
  return { label, enabled: upd.state !== 'downloading' && upd.state !== 'checking',
    click: () => (upd.state === 'available' ? (isPortable ? openExternalSafe(RELEASES_URL) : startDownload()) : checkUpdates(true)) };
}

// ------------------------------------------------------------------ menu
async function chooseSaveDir() {
  const r = await dialog.showOpenDialog(win, { title: 'Folder for saved runs, logs and exports', defaultPath: settings.saveDir, properties: ['openDirectory', 'createDirectory'] });
  if (!r.canceled && r.filePaths[0]) { settings.saveDir = r.filePaths[0]; saveSettings(); toast('Saving to ' + settings.saveDir); buildMenu(); }
}
function openSaveDir() { fs.mkdirSync(settings.saveDir, { recursive: true }); shell.openPath(settings.saveDir); }

function buildMenu() {
  const t = [
    { label: 'File', submenu: [
      { label: 'Open saved files folder', accelerator: 'CmdOrCtrl+O', click: openSaveDir },
      { label: 'Change save folder…', click: chooseSaveDir },
      { label: 'Saving to: ' + settings.saveDir, enabled: false },
      { type: 'separator' },
      { role: 'quit', label: 'Exit' } ] },
    { label: 'Robot', submenu: [
      { label: 'Connect to the real robot', click: () => load({ live: '1' }) },
      { label: 'Use the mock robot (simulated, no hardware)', click: () => load({ mock: '1' }) },
      { type: 'separator' },
      { label: 'Open robot web page in browser', click: () => win && win.webContents.executeJavaScript('JSON.parse(localStorage.getItem("rsis.tlm")||"{}").mediaBase').then((m) => openExternalSafe(m || 'http://rsis.local:8080')).catch(() => openExternalSafe('http://rsis.local:8080')) } ] },
    { label: 'View', submenu: [
      { role: 'reload' }, { role: 'forceReload' }, { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
      { role: 'togglefullscreen' }, { role: 'toggleDevTools' } ] },
    { label: 'Help', submenu: [
      { label: 'Keys: W A S D drive (hold), Space stop, arrows head, C capture, M connect, R robot menu, ? help', enabled: false },
      { type: 'separator' },
      updateMenuItem(),
      { label: 'Release notes and downloads', click: () => openExternalSafe(RELEASES_URL) },
      { type: 'separator' },
      { label: 'About', click: () => dialog.showMessageBox(win, { type: 'info', title: APP_NAME, message: APP_NAME + ' ' + app.getVersion(),
        detail: 'Operator app for the RSIS-AICD wall and floor inspection robot (Group 4).\nRobot link: rosbridge v2 (port 9090) and the rsis_telemetry web server (port 8080).\nElectron ' + process.versions.electron + ', Chromium ' + process.versions.chrome + '.' }) } ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(t));
}

// ------------------------------------------------------------------ lifecycle
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  loadSettings();
  // no camera, microphone, location or notification prompts: the app needs none of them
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  hookDownloads(session.defaultSession);
  buildMenu();
  createWindow();
  setupUpdater();
});
app.on('window-all-closed', () => app.quit());
