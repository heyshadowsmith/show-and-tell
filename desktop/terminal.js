// The terminal: one login shell in a pty. It belongs to the app, not the page, so it survives a page
// reload (the page gets the recent output back). Typing `claude` in it starts a connected session: see shell/.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pty = require('node-pty');

const KEEP = 400_000;  // characters of output kept for a reload
const SHIM = path.join(__dirname, 'shell');
const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

class Terminal {
  /** send(channel, payload) reaches the page; dataDir is the app's own folder. */
  /** In the app's own build, python is its Python and plugin the folder Claude loads Show & Tell from. */
  constructor({ send, dataDir, skillDir, cdpPort, python = '', plugin = '', approveSock = '' }) {
    Object.assign(this, { send, skillDir, cdpPort, python, plugin, approveSock, pidFile: path.join(dataDir, 'claude.pid') });
    this.proc = null; this.buffer = ''; this.seq = 0; this.size = { cols: 80, rows: 24 }; this.claude = false; this.launching = 0;
    fs.rmSync(this.pidFile, { force: true });
    this.timer = setInterval(() => this.check(), 700);
  }

  env() {
    const env = { ...process.env };
    // Opened from inside a Claude Code session (say, while developing)? A new session isn't nested in it.
    for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_|ELECTRON_|npm_)/.test(k)) delete env[k];
    Object.assign(env, {
      TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'ShowAndTell', LANG: env.LANG || 'en_US.UTF-8',
      SHOW_AND_TELL_APP: '1', SHOW_AND_TELL_CDP_PORT: String(this.cdpPort),
      ST_SKILL_DIR: this.skillDir, ST_CLAUDE_PID: this.pidFile, ST_SHIM: SHIM,
    });
    if (this.python) env.ST_PY = this.python;
    if (this.plugin) env.ST_PLUGIN = this.plugin;
    if (this.approveSock) env.ST_APPROVE_SOCK = this.approveSock;  // permission requests go to the window
    return env;
  }

  start(cwd) {
    if (this.proc) return;
    const env = this.env(), shell = process.env.SHELL || '/bin/zsh', name = path.basename(shell);
    let args = ['-l'];
    if (name === 'zsh') {  // our startup files run the user's own, then add the `claude` function
      if (env.ZDOTDIR) env.ST_ZDOTDIR = env.ZDOTDIR;
      env.ZDOTDIR = path.join(SHIM, 'zsh');
      args = ['-il'];
    } else if (name === 'bash') args = ['--rcfile', path.join(SHIM, 'bashrc'), '-i'];
    this.buffer = ''; this.atPrompt = false; this.born = this.heard = Date.now();
    const proc = this.proc = pty.spawn(shell, args, { name: 'xterm-256color', ...this.size, cwd: cwd && fs.existsSync(cwd) ? cwd : os.homedir(), env });
    this.shell = name;
    proc.onData((data) => {
      if (this.proc !== proc) return;
      this.buffer = (this.buffer + data).slice(-KEEP);
      this.heard = Date.now();
      if (!this.atPrompt && this.buffer.includes('\x1b[?2004h')) this.atPrompt = true;  // the shell's line editor is up
      this.send('term:data', { seq: ++this.seq, data });
    });
    proc.onExit(() => { if (this.proc === proc) { this.proc = null; this.buffer = ''; this.send('term:exit', {}); this.check(); } });
  }

  open(size, cwd) { this.resize(size); this.start(cwd); return { seq: this.seq, buffer: this.buffer, claude: this.claude, starting: !!this.launching }; }
  write(data) { this.proc?.write(data); }
  resize({ cols, rows } = {}) {
    if (!(cols > 1 && rows > 1 && cols < 1000 && rows < 1000)) return;
    this.size = { cols: Math.floor(cols), rows: Math.floor(rows) };
    this.proc?.resize(this.size.cols, this.size.rows);
  }

  /** Something other than the shell's prompt has the terminal. */
  busy() { return !!this.proc && path.basename(this.proc.process || '').replace(/^-/, '') !== this.shell; }

  /** A new shell is still running its startup files (which can look like a busy terminal, and drop what's
   *  typed): wait for its first prompt. A shell that doesn't announce one counts once it goes quiet. */
  async settled() {
    while (this.proc && !this.atPrompt && Date.now() - this.born < 15000) {
      if (this.shell !== 'zsh' && this.buffer && !this.busy() && Date.now() - this.heard > 400) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    this.atPrompt = true;
  }

  /** Start a connected Claude in a folder. False if something is already running in the terminal. */
  async startClaude(folder) {
    this.markStarting();
    this.start(folder);
    await this.settled();
    if (this.busy()) { this.launching = 0; this.check(); return false; }
    // Ctrl+U first: a half-typed command must not run together with ours.
    this.write(`\x15cd ${quote(folder)} && ${this.shell === 'zsh' || this.shell === 'bash' ? 'claude' : quote(path.join(SHIM, 'st-claude'))}\r`);
    return true;
  }

  /** Claude is on its way (the page shows "Starting Claude…"), until it's up or 30 s go by. */
  markStarting() { if (!this.launching) { this.launching = Date.now(); this.send('term:starting', true); } }

  /** End the connected Claude: Ctrl+C twice, as you would, then a plain kill if it's still there. */
  async stopClaude() {
    if (!this.claude) return false;
    const pid = Number(fs.readFileSync(this.pidFile, 'utf8'));
    this.write('\x03'); await new Promise((r) => setTimeout(r, 250)); this.write('\x03');
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 100));
      try { process.kill(pid, 0); } catch { this.check(); return true; }
    }
    try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
    this.check();
    return true;
  }

  check() {  // st-claude leaves its process id; Claude Code keeps it (exec), so it's running while that is
    let on = false;
    try { const pid = Number(fs.readFileSync(this.pidFile, 'utf8')); on = pid > 1 && !!this.proc && process.kill(pid, 0); } catch { /* none */ }
    if (on !== this.claude) { this.claude = on; this.send('term:claude', on); }
    if (this.launching && (on || !this.proc || Date.now() - this.launching > 30000)) { this.launching = 0; this.send('term:starting', false); }
  }

  stop() { clearInterval(this.timer); const p = this.proc; this.proc = null; try { p?.kill(); } catch { /* gone */ } }
}
module.exports = { Terminal };
