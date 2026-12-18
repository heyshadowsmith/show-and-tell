// The conversation's server (scripts/record.py --serve), kept running for as long as the app is open.
// A conversation that's already open (Claude started it from another terminal) is joined, not replaced.
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOME_DIR = process.env.SHOW_AND_TELL_HOME || path.join(os.homedir(), '.show-and-tell');
const LOG = path.join(HOME_DIR, 'session.log');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The runtime built into the app (scripts/build_dmg.sh): the skill's files, Python with its packages, and
 *  ffmpeg, whisper-server and the Swift helpers. '' when run from source or from a build_app.sh build. */
function runtimeDir() {
  const dir = process.resourcesPath ? path.join(process.resourcesPath, 'runtime') : '';
  return dir && fs.existsSync(path.join(dir, 'python', 'bin', 'python3')) ? dir : '';
}

/** Where the runtime is linked, a path without spaces for Claude's commands (the app's own has "&" in it). */
const LINK = path.join(HOME_DIR, 'app');

/** Point ~/.show-and-tell/app at this app's runtime. Done at every launch: the app may have moved. */
function linkRuntime() {
  const dir = runtimeDir();
  if (!dir) return '';
  fs.mkdirSync(HOME_DIR, { recursive: true });
  let current = '';
  try { current = fs.readlinkSync(LINK); } catch { /* none yet */ }
  if (current !== dir) {
    const tmp = `${LINK}.${process.pid}`;
    fs.rmSync(tmp, { force: true });
    fs.symlinkSync(dir, tmp);
    fs.renameSync(tmp, LINK);  // replaces the old link in one step
  }
  return LINK;
}

/** Where the skill lives: the app's runtime; else written into the app when built (skill.json); else the repo. */
function skillDir() {
  if (runtimeDir()) return LINK;
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'skill.json'), 'utf8')).dir; } catch { return path.dirname(__dirname); }
}

/** The Python that runs record.py: the app's own, or the Mac's. */
function python() {
  return runtimeDir() ? path.join(LINK, 'python', 'bin', 'python3') : 'python3';
}

/** Apps opened from the Dock get a bare PATH, without Homebrew: ask the user's own shell for theirs. */
let pathOnce;
function userPath() {
  return (pathOnce ||= new Promise((resolve) => {
    const fallback = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local/bin'), process.env.PATH].join(':');
    const p = execFile(process.env.SHELL || '/bin/zsh', ['-ilc', 'printf "__ST__%s__ST__" "$PATH"'], { timeout: 8000 }, (_e, out) => {
      const m = /__ST__(.+?)__ST__/s.exec(out || '');
      resolve(m && m[1].includes('/') ? m[1] : fallback);
    });
    p.stdin?.end();
  }));
}

async function call(port, route, body) {
  const r = await fetch(`http://127.0.0.1:${port}${route}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'X-Show-And-Tell': '1' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(2500),
  });
  if (!r.ok) throw new Error(`${route}: ${r.status}`);
  return r.json();
}

/** The open conversation: { port, pid, ended, takes }, or null. */
async function current() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(HOME_DIR, 'session.json'), 'utf8'));
    return { ...(await call(s.port, '/api/ping')), port: s.port };
  } catch { return null; }
}

let ours = null;  // the pid of the server this app started

/** Join the open conversation, or start one. Resolves to its port. */
async function ensure(cdpPort) {
  let s = await current();
  for (let i = 0; s?.ended && i < 60; i++) { await sleep(150); s = await current(); }  // the last one is still closing
  if (s) return s.port;
  fs.mkdirSync(HOME_DIR, { recursive: true });
  const log = fs.openSync(LOG, 'a');
  const env = { ...process.env, PATH: await userPath(), SHOW_AND_TELL_APP: '1', SHOW_AND_TELL_CDP_PORT: String(cdpPort) };
  const out = process.env.SHOW_AND_TELL_OUT_ROOT ? ['--out-root', process.env.SHOW_AND_TELL_OUT_ROOT] : [];
  const child = spawn(python(), [path.join(skillDir(), 'scripts', 'record.py'), '--serve', ...out], { env, stdio: ['ignore', log, log], detached: true });
  fs.closeSync(log);
  let failed = '';
  child.on('error', (e) => { failed = e.message; });
  child.on('exit', (code) => { failed ||= `it stopped (exit code ${code})`; });
  child.unref();
  for (let i = 0; i < 150 && !failed; i++) {
    await sleep(100);
    s = await current();
    if (s && s.pid === child.pid) { ours = child.pid; return s.port; }
  }
  throw new Error(failed || 'it did not answer in time');
}

/** End the conversation, if this app started it. The server deletes its recordings and stops by itself. */
async function end() {
  const s = await current();
  if (s && s.pid === ours) await call(s.port, '/api/end', {}).catch(() => {});
}

/** What quitting now would lose: 'clip', 'take' or ''. */
async function busy() {
  const s = await current();
  if (!s || s.ended) return '';
  if (s.takes) return 'take';
  // Not /api/state: asking for that counts as the page being open.
  return s.recording ? 'clip' : '';
}

module.exports = { ensure, current, end, busy, skillDir, runtimeDir, linkRuntime, python, userPath, HOME_DIR, LOG };
