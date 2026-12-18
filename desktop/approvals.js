// Claude's permission requests, answered in the window instead of the terminal. Claude Code runs
// shell/st-approve as its PermissionRequest hook; that connects to this socket, sends the request as one
// JSON line, and waits for one line back: { behavior: 'allow' | 'deny' }, or {} to let the terminal ask.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

class Approvals {
  /** send(channel, payload) reaches the page. */
  constructor({ send, dataDir }) {
    this.send = send; this.open = new Map(); this.n = 0;
    this.sock = path.join(dataDir, 'approve.sock');
    fs.rmSync(this.sock, { force: true });
    this.server = net.createServer((c) => this.accept(c));
    this.server.on('error', (e) => console.error('approvals:', e.message));
    this.server.listen(this.sock, () => { try { fs.chmodSync(this.sock, 0o600); } catch { /* fine */ } });
  }

  accept(c) {
    let buf = '';
    c.setEncoding('utf8');
    c.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0 || c.reqId) return;
      let req;
      try { req = JSON.parse(buf.slice(0, nl)); } catch { c.end('{}\n'); return; }
      const id = c.reqId = `a${++this.n}`;
      const ask = { id, tool: String(req.tool_name || ''), input: req.tool_input || {}, cwd: String(req.cwd || ''), at: Date.now() };
      this.open.set(id, { c, ask });
      this.send('approval:ask', ask);
    });
    // Claude gave up waiting (it timed out, or was interrupted): take the card away.
    c.on('close', () => { if (c.reqId && this.open.delete(c.reqId)) this.send('approval:gone', c.reqId); });
    c.on('error', () => {});
  }

  /** The user's answer: 'allow', 'deny', or 'terminal' (let Claude Code ask in the terminal as usual). */
  answer(id, choice) {
    const c = this.open.get(id)?.c;
    if (!c) return false;
    this.open.delete(id);
    const out = choice === 'allow' || choice === 'deny' ? { behavior: choice } : {};
    c.end(JSON.stringify(out) + '\n');
    return true;
  }

  /** The requests still waiting, for a page that (re)loads. */
  pending() { return [...this.open.values()].map((o) => o.ask); }

  stop() { for (const { c } of this.open.values()) c.end('{}\n'); this.open.clear(); this.server.close(); fs.rmSync(this.sock, { force: true }); }
}
module.exports = { Approvals };
