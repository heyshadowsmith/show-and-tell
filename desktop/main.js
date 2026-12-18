// Show & Tell, the Mac app: the recorder page in its own window, the conversation's server behind it, and
// a terminal where Claude Code starts already connected. No Claude session is needed to open it; messages
// sent before one connects wait in line.
const { app, BrowserWindow, Menu, desktopCapturer, dialog, ipcMain, nativeTheme, screen, session, shell, systemPreferences } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const server = require('./server');
const { Terminal } = require('./terminal');
const { Approvals } = require('./approvals');
const firstRun = require('./first-run');

if (process.env.SHOW_AND_TELL_APP_DATA) app.setPath('userData', process.env.SHOW_AND_TELL_APP_DATA);  // the e2e tests
// record.py reads the page (what's under the pointer, demos) through DevTools, on 127.0.0.1 only. Not
// 9223, the recorder's own Chrome, so the two never collide; session.json says which one to use.
const CDP_PORT = Number(process.env.SHOW_AND_TELL_CDP_PORT) || 9224;
app.commandLine.appendSwitch('remote-debugging-port', String(CDP_PORT));
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');  // replies read aloud
nativeTheme.themeSource = 'dark';

let win = null, term = null, approvals = null, origin = '', leaving = false, asking = false;
// Claude runs while the app is open: started at launch, started again when it ends, stopped on quit.
let autoClaude = true, claudeSince = 0, quickEnds = 0;
const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');
const prefs = () => { try { return JSON.parse(fs.readFileSync(prefsFile(), 'utf8')); } catch { return {}; } };
const savePrefs = (p) => fs.writeFileSync(prefsFile(), JSON.stringify({ ...prefs(), ...p }));
const folder = () => { const f = prefs().folder; return f && fs.existsSync(f) ? f : os.homedir(); };
const send = (channel, v) => { if (win && !win.isDestroyed()) win.webContents.send(channel, v); };
const originOf = (u) => { try { return new URL(u).origin; } catch { return ''; } };

async function connect() {
  const port = await server.ensure(CDP_PORT);
  const next = `http://localhost:${port}`;
  if (next !== origin) { origin = next; await win.loadURL(`${origin}/?auto=1`).catch(() => {}); }
}
/** The terminal reports Claude starting or ending. One that ends is started again, unless it ended within
 *  20 s twice in a row (not logged in, say): then the session panel offers a retry instead of looping. */
function claudeChanged(on) {
  if (on) { claudeSince = Date.now(); return; }
  if (leaving || !autoClaude) return;
  quickEnds = Date.now() - claudeSince < 20000 ? quickEnds + 1 : 0;
  if (quickEnds >= 2) { autoClaude = false; return; }
  term.markStarting();
  setTimeout(() => { if (!leaving && autoClaude && !term.claude) term.startClaude(folder()).catch(() => {}); }, 1500);
}
function startClaude() { autoClaude = true; quickEnds = 0; return term.startClaude(folder()); }
/** A new folder: Claude moves there (stopped, then started in it). */
async function moveClaude() {
  if (!term.claude) return;
  autoClaude = false;
  try { await term.stopClaude(); } finally { await startClaude().catch(() => {}); }
}

/** Ended or crashed (Claude ran --end, say): start the next one. The page rejoins it by itself. */
async function keepAlive() {
  let misses = 0;
  while (!leaving) {
    await new Promise((r) => setTimeout(r, 1500));
    misses = (await server.current()) ? 0 : misses + 1;
    if (misses < 2 || leaving) continue;
    try { await connect(); misses = 0; } catch (e) { console.error(e); await new Promise((r) => setTimeout(r, 5000)); }
  }
}

function createWindow() {
  const saved = prefs().bounds, area = screen.getPrimaryDisplay().workArea;
  const seen = saved && screen.getAllDisplays().some((d) => saved.x < d.bounds.x + d.bounds.width - 80 && saved.x + saved.width > d.bounds.x + 80
    && saved.y >= d.bounds.y && saved.y < d.bounds.y + d.bounds.height - 80);
  win = new BrowserWindow({
    ...(seen ? saved : area), minWidth: 900, minHeight: 560, title: 'Show & Tell', backgroundColor: '#0b0d12',
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 31 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      backgroundThrottling: true },  // Energy: throttled in the background; off only while a clip or take records (app:busy)
  });
  const wc = win.webContents;
  // The window only ever shows the recorder. Links open in the user's browser.
  wc.on('will-navigate', (e, url) => { if (originOf(url) !== origin) { e.preventDefault(); openOutside(url); } });
  wc.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
  wc.on('will-prevent-unload', (e) => { if (leaving) e.preventDefault(); });  // the page objects mid-clip; we already asked
  win.on('close', (e) => { if (!leaving) { e.preventDefault(); app.quit(); return; } savePrefs({ bounds: win.getNormalBounds() }); });
  win.on('closed', () => { win = null; });
}
function openOutside(url) { if (/^(https?|mailto):/.test(url)) shell.openExternal(url); }

function permissions() {
  const s = session.defaultSession;
  const mine = (u) => !!origin && originOf(u) === origin;
  const anyFrame = new Set(['fullscreen', 'pointerLock']);  // games on the Canvas
  const recorder = new Set(['media', 'display-capture', 'clipboard-read', 'clipboard-sanitized-write', 'speaker-selection']);
  s.setPermissionCheckHandler((_wc, p, from) => anyFrame.has(p) || (recorder.has(p) && mine(from)));
  s.setPermissionRequestHandler(async (_wc, p, done, d) => {
    if (anyFrame.has(p)) return done(true);
    if (!recorder.has(p) || !mine(d.requestingUrl)) return done(false);
    if (p === 'media' && process.platform === 'darwin' && !process.env.SHOW_AND_TELL_TEST) {  // macOS asks once, for the app
      for (const [type, kind] of [['audio', 'microphone'], ['video', 'camera']])
        if (d.mediaTypes?.includes(type) && !(await systemPreferences.askForMediaAccess(kind))) return done(false);
    }
    done(true);
  });
  // Only when the screen helper isn't available: macOS's own picker, or the whole screen without it.
  s.setDisplayMediaRequestHandler(async (_req, done) => {
    const [first] = await desktopCapturer.getSources({ types: ['screen'] }).catch(() => []);
    done(first ? { video: first } : {});
  }, { useSystemPicker: !process.env.SHOW_AND_TELL_TEST });
}

function ipc() {
  const ok = (e) => !!win && e.senderFrame === win.webContents.mainFrame && originOf(e.senderFrame.url) === origin;
  const handle = (ch, fn) => ipcMain.handle(ch, (e, v) => { if (!ok(e)) throw new Error('not allowed'); return fn(v); });
  handle('term:open', (size) => term.open(size, folder()));
  handle('folder:get', () => folder());
  handle('folder:choose', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Which folder should it work in?', buttonLabel: 'Choose', defaultPath: folder(), properties: ['openDirectory', 'createDirectory'] });
    if (!r.canceled && r.filePaths[0] && r.filePaths[0] !== folder()) { savePrefs({ folder: r.filePaths[0] }); moveClaude(); }
    return folder();
  });
  handle('claude:start', () => startClaude());
  handle('claude:stop', () => { autoClaude = false; return term.stopClaude(); });
  handle('approval:pending', () => approvals.pending());
  handle('approval:answer', (v) => approvals.answer(String(v?.id || ''), String(v?.choice || '')));
  ipcMain.on('app:busy', (e, busy) => { if (ok(e) && win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(!busy); });
  ipcMain.on('term:write', (e, d) => { if (ok(e) && typeof d === 'string') term.write(d); });
  ipcMain.on('term:resize', (e, s) => { if (ok(e)) term.resize(s || {}); });
}

function menu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Terminal', accelerator: 'Ctrl+`', click: () => send('term:toggle') }, { type: 'separator' },
      { role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
      { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
    { role: 'windowMenu' },
  ]));
}

/** Ask before quitting would lose something. */
async function mayQuit() {
  if (process.env.SHOW_AND_TELL_TEST) return true;
  const rec = await server.busy();
  const what = rec === 'take' ? 'A demo is recording. Quitting stops it and deletes it.'
    : rec === 'clip' ? 'A clip is recording. Quitting throws it away.'
    : term.busy() && !term.claude ? 'Something is still running in the terminal. Quitting stops it.' : '';
  if (!what) return true;
  const { response } = await dialog.showMessageBox(win, { type: 'warning', message: 'Quit Show & Tell?', detail: what, buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1 });
  return response === 0;
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  app.on('activate', () => win?.show());
  app.on('before-quit', async (e) => {
    if (leaving || !term) return;
    e.preventDefault();
    if (asking) return;
    asking = true;
    const yes = await mayQuit().catch(() => true);
    asking = false;
    if (!yes) return;
    leaving = true;
    await term.stopClaude().catch(() => {});  // closing the app turns Claude off, cleanly
    await server.end().catch(() => {});
    term.stop(); approvals?.stop();
    app.quit();
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(async () => {
    const own = !!server.runtimeDir();  // the one-download build: everything it runs is inside the app
    if (own) server.linkRuntime();
    approvals = new Approvals({ send, dataDir: app.getPath('userData') });
    const termSend = (channel, v) => { send(channel, v); if (channel === 'term:claude') claudeChanged(v); };
    term = new Terminal({ send: termSend, dataDir: app.getPath('userData'), skillDir: server.skillDir(), cdpPort: CDP_PORT, approveSock: approvals.sock,
      python: own ? server.python() : '', plugin: own ? server.skillDir() : '' });
    menu(); permissions(); ipc(); createWindow();
    if (own) await firstRun.run(win, server.python(), path.join(server.skillDir(), 'scripts', 'fetch_models.py'));
    try { await connect(); } catch (e) {
      const help = own ? 'Quit and open Show & Tell again. If it happens again, the log says why.'
        : `If this is a new Mac, run the skill's setup first: ${path.join(server.skillDir(), 'scripts', 'setup.sh')}`;
      dialog.showErrorBox("Show & Tell couldn't start", `The recorder's server didn't start: ${e.message}.\n\nIts log: ${server.LOG}\n${help}`);
      leaving = true; term.stop(); app.quit(); return;
    }
    keepAlive();
    if (!process.env.SHOW_AND_TELL_NO_AUTO_CLAUDE) startClaude().catch((e) => console.error(e));  // opening the app turns Claude on
  });
}
