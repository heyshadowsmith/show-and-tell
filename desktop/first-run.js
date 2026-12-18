// First launch of the one-download build: fetch the speech and voice models (~270 MB) into
// ~/.show-and-tell/models, with a progress screen. Later launches find them and skip this in a moment.
// A model that won't download is skipped: transcripts then use faster-whisper and replies the Mac's voices.
const { spawn, execFile } = require('node:child_process');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:#0b0d12;color:#e7e9ee;font:15px -apple-system,system-ui,sans-serif}
  main{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px;-webkit-app-region:drag}
  h1{font-size:28px;margin:0;font-weight:700} p{margin:0;color:#8b91a1;max-width:440px;text-align:center;line-height:1.5}
  .row{width:420px} .label{display:flex;justify-content:space-between;font-size:13px;color:#b6bac6;margin-bottom:6px}
  .bar{height:8px;border-radius:4px;background:#1c202b;overflow:hidden} .fill{height:100%;width:0;background:#c6f432;transition:width .2s}
  .err{color:#ff8a7a}
</style></head><body><main>
  <h1>Setting up Show &amp; Tell</h1>
  <p>Downloading speech recognition and Claude's voice. This happens once and takes a minute or two.</p>
  <div id="rows"></div><p id="note"></p>
</main><script>
  const rows = {};
  window.progress = (m) => {
    if (m.ok !== undefined) { document.getElementById('note').textContent = m.ok ? 'Done.' : 'Some downloads failed. Show & Tell still works: you can try again on the next launch.'; return; }
    let r = rows[m.file];
    if (!r) {
      r = rows[m.file] = document.createElement('div'); r.className = 'row';
      r.innerHTML = '<div class="label"><span></span><span></span></div><div class="bar"><div class="fill"></div></div>';
      r.querySelector('span').textContent = m.label + ' · ' + m.file.split('/').pop();
      document.getElementById('rows').append(r);
    }
    const [, right] = r.querySelectorAll('span');
    if (m.error) { right.textContent = 'failed'; right.className = 'err'; return; }
    const pct = m.total ? Math.floor(m.done * 100 / m.total) : 0;
    r.querySelector('.fill').style.width = pct + '%';
    right.textContent = (m.done / 1048576).toFixed(0) + (m.total ? ' of ' + (m.total / 1048576).toFixed(0) : '') + ' MB';
  };
</script></body></html>`;

/** Resolves once the models are there (or have failed); shows progress in win meanwhile. */
async function run(win, python, script) {
  const missing = await new Promise((resolve) => execFile(python, [script, '--check'], (err) => resolve(!!err)));
  if (!missing || !win || win.isDestroyed()) return;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`).catch(() => {});
  await new Promise((resolve) => {
    const child = spawn(python, [script, '--json'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n'); buf = lines.pop();
      for (const line of lines) {
        if (!line.trim() || !win || win.isDestroyed()) continue;
        win.webContents.executeJavaScript(`window.progress(${line})`).catch(() => {});
      }
    });
    child.on('error', resolve);
    child.on('exit', (code) => setTimeout(resolve, code ? 4000 : 600));  // time to read a failure
  });
}

module.exports = { run };
