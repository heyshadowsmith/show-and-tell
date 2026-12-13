// An isolated show-and-tell server for one test: its own port, its own home folder (session.json,
// saved pages), its own recordings folder, no native overlay or iPhone bridge (so no global
// hotkeys and no windows), and the test-only hooks on. It never touches a real conversation.
import { spawn, spawnSync, ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(__dirname, '..', '..', '..');
export const SCRIPTS = path.join(ROOT, 'scripts');
export const FIXTURES = path.join(ROOT, 'tests', 'e2e', 'fixtures');
/** Which recorder page the tests run against: the Vue app (the default) or the classic page. */
export const UI = (process.env.SHOW_AND_TELL_UI || 'vue') as 'vue' | 'dev';
const TMP = path.join(ROOT, 'tests', 'e2e', '.tmp');

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

export type Message = {
  id: number; role: 'user' | 'claude'; kind?: string; state?: string; step?: string; text?: string;
  transcript?: { start: number; text: string }[]; shots?: number; duration?: number; video?: boolean;
  output?: string; code?: number; error?: string;
};
export type State = {
  messages: Message[]; status: string; ended: boolean;
  canvas: { version: number; title: string; url?: string } | null;
  points: { version: number; marks: unknown[] }; claudeListening: boolean; hotkey: number;
};

export class Recorder {
  port = 0;
  cdpPort = 0;
  home = '';
  out = '';
  proc: ChildProcess | null = null;
  log = '';

  get url() { return `http://localhost:${this.port}/`; }

  env(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      SHOW_AND_TELL_HOME: this.home,
      SHOW_AND_TELL_PORT: String(this.port),
      SHOW_AND_TELL_CDP_PORT: String(this.cdpPort),
      SHOW_AND_TELL_NO_NATIVE: '1',
      SHOW_AND_TELL_TEST: '1',
      SHOW_AND_TELL_NO_BROWSER: '1',  // never open or relaunch a real Chrome window
      SHOW_AND_TELL_UI: UI,
      SHOW_AND_TELL_NO_TTS: '1',  // Claude's voice (Kokoro) only in the test that asks for it (extraEnv)
      ...(this.recorderDir ? { SHOW_AND_TELL_RECORDER_DIR: this.recorderDir } : {}),
      ...this.extraEnv,
      CLAUDE_CODE_SESSION_ID: '',
    };
  }

  /** Start the server. `like` reuses another server's port, home and CDP port: a restart of the same conversation. */
  recorderDir = '';
  extraEnv: Record<string, string> = {};
  dir = '';

  async start(opts: { keep?: boolean; like?: Recorder; recorderCopy?: boolean; env?: Record<string, string> } = {}) {
    this.extraEnv = opts.env || {};
    fs.mkdirSync(TMP, { recursive: true });
    const dir = this.dir = fs.mkdtempSync(path.join(TMP, 'run-'));
    this.home = opts.like?.home || path.join(dir, 'home');
    this.out = path.join(dir, 'recordings');
    fs.mkdirSync(this.home, { recursive: true });
    this.port = opts.like?.port || await freePort();
    this.cdpPort = opts.like?.cdpPort || await freePort();
    if (opts.recorderCopy) {  // serve a copy of recorder/ that the test may edit
      this.recorderDir = path.join(dir, 'recorder');
      fs.cpSync(path.join(ROOT, 'recorder'), this.recorderDir, { recursive: true, filter: (s) => !s.endsWith('.bak') });
    }
    const args = [path.join(SCRIPTS, 'record.py'), '--serve', '--out-root', this.out];
    if (opts.keep) args.push('--keep');
    this.proc = spawn('python3', args, { env: this.env(), stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc.stdout!.on('data', (d) => { this.log += d; });
    this.proc.stderr!.on('data', (d) => { this.log += d; });
    for (let i = 0; i < 100; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${this.port}/api/ping`);
        if (r.ok) return this;
      } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('server did not start:\n' + this.log);
  }

  async stop() {
    if (!this.proc) return;
    try { await this.post('/api/end', {}); } catch { /* already gone */ }
    const p = this.proc;
    this.proc = null;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => { p.kill('SIGKILL'); resolve(); }, 4000);
      p.once('exit', () => { clearTimeout(t); resolve(); });
    });
    // whisper-server and the pipeline are the server's children; make sure none outlive it
    spawnSync('pkill', ['-f', `--out-root ${this.out}`]);
    // A restarted server (start({ like })) shares this home; whoever started it last cleans up.
    fs.rmSync(path.join(this.dir), { recursive: true, force: true });
  }

  /** The server's own API, as Claude Code's record.py calls it (with the X-Show-And-Tell header). */
  async post(p: string, body: unknown, headers: Record<string, string> = { 'X-Show-And-Tell': '1' }) {
    const r = await fetch(`http://127.0.0.1:${this.port}${p}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const text = await r.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, json, text };
  }

  async get(p: string) {
    const r = await fetch(`http://127.0.0.1:${this.port}${p}`);
    return { status: r.status, headers: r.headers, text: await r.text() };
  }

  async state(): Promise<State> {
    return (await (await fetch(`http://127.0.0.1:${this.port}/api/state`)).json()) as State;
  }

  /** Wait until the server's state satisfies a predicate. */
  async waitFor<T>(pick: (s: State) => T | undefined | null | false, timeout = 15000, what = 'state'): Promise<T> {
    const end = Date.now() + timeout;
    let last: State | null = null;
    while (Date.now() < end) {
      last = await this.state();
      const v = pick(last);
      if (v) return v;
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`timed out waiting for ${what}; last state: ${JSON.stringify(last).slice(0, 1500)}\n--- server log ---\n${this.log.slice(-3000)}`);
  }

  /** What Claude's listener gets: the prompt.md paths that are ready (and claims them). */
  async claim(): Promise<string[]> {
    return (await this.post('/api/claim', { claude_session: '' })).json.prompts;
  }

  async claimOne(timeout = 20000): Promise<string> {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const got = await this.claim();
      if (got.length) return got[0];
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('no prompt arrived\n--- server log ---\n' + this.log.slice(-3000));
  }

  /** Run record.py as Claude does (--reply, --canvas, --point, --status, --save, --end…). */
  cli(args: string[], input?: string) {
    const r = spawnSync('python3', [path.join(SCRIPTS, 'record.py'), ...args], { env: this.env(), input, encoding: 'utf8', timeout: 60000 });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  }

  /** Same, without waiting (the listener blocks until a message arrives). */
  cliAsync(args: string[]) {
    const p = spawn('python3', [path.join(SCRIPTS, 'record.py'), ...args], { env: this.env(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => p.on('exit', (code) => resolve({ code, stdout, stderr })));
    return { proc: p, done };
  }

  /** The session's recordings folder (one per server). */
  sessionDir() {
    const dirs = fs.readdirSync(this.out);
    return path.join(this.out, dirs[0]);
  }
}

/** A scratch folder for Canvas pages a test writes. */
export function scratch(name = 'page'): string {
  fs.mkdirSync(TMP, { recursive: true });
  return fs.mkdtempSync(path.join(TMP, name + '-'));
}

export function writePage(dir: string, html: string, name = 'index.html') {
  const f = path.join(dir, name);
  fs.writeFileSync(f, html);
  return f;
}

export const tmpdir = os.tmpdir;
