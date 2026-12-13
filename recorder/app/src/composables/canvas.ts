// The Canvas: pages Claude shows. HTML pages run in a sandboxed frame (streamed and patched in place
// when they load board.js); OpenUI pages render natively in the stage (canvas/OpenUICanvas.vue).
// Also: messages from the frame (Pick buttons, feedback boxes, ⌘K), rings (pointing), Preview/Code.
import { watch } from 'vue';
import { ui, server, post, poll, onState, conn, page, type Canvas } from '../store';
import { openSwitcher } from './saved';
import { markReset } from './markup';

let frame: HTMLIFrameElement | null = null;
export function bindFrame(f: HTMLIFrameElement | null) { frame = f; }
export const frameWindow = () => frame?.contentWindow || null;

export const isOpenUI = (c: Canvas | null) => !!c && c.kind === 'openui';
export const canvasSrc = () => {
  const c = ui.canvas.now;
  if (!c) return '';
  if (c.url) return c.url;
  return ui.canvas.tab === 'code' ? '/canvas/source.html?v=' + c.version : '/canvas/?v=' + c.version;
};

let first = true;
function renderCanvas(c: Canvas | null) {
  if (!c) {
    if (ui.canvas.now) { ui.canvas.now = null; ui.canvas.version = 0; ui.saved = false; }
    ui.canvas.keys = false;
    first = false;
    return;
  }
  if (c.version === ui.canvas.version) { first = false; return; }
  const wasShown = !!ui.canvas.now && !first;
  if (!ui.canvas.now || c.version !== ui.canvas.now.version) ui.saved = false;  // a new page: not saved yet
  markReset();  // marks belong to the page they were drawn on
  ui.canvas.tab = 'preview';
  ui.canvas.hasSource = false;
  if (wasShown && !isOpenUI(c)) {  // cross-fade: out, swap, back in once it has loaded
    ui.canvas.swapping = true;
    ui.canvas.keys = false;  // a new page: it says again if it wants the keys
    setTimeout(() => { ui.canvas.now = c; ui.canvas.version = c.version; }, 200);
    setTimeout(() => { ui.canvas.swapping = false; }, 2500);  // never stay hidden
  } else { ui.canvas.now = c; ui.canvas.version = c.version; }
  if (!c.url && !isOpenUI(c)) streamCanvas(c.version);
  checkSource();
  first = false;
}
export function frameLoaded() {
  requestAnimationFrame(() => { ui.canvas.swapping = false; });
  sendCanvasMarks();
  // text pushed before the frame had loaded was lost: send the latest again
  const c = ui.canvas.now;
  if (c && !c.url && page.version === c.version && page.text) frameWindow()?.postMessage({ showAndTell: 'stream', html: page.text, done: /<\/html>\s*$/i.test(page.text) }, '*');
}

// Streaming and live patches for HTML pages that load board.js: while the file grows, send its text
// every tick (a message that arrives before the page has loaded is lost); once it's finished, poll
// slowly and send only when it changes. Stops when another page is shown; pauses while hidden.
// Pushed (the normal case): send the page its new text the moment the file changes.
watch(() => [page.version, page.text] as const, ([v, t]) => {
  const c = ui.canvas.now;
  if (!c || c.url || isOpenUI(c) || v !== c.version || !t) return;
  frameWindow()?.postMessage({ showAndTell: 'stream', html: t, done: /<\/html>\s*$/i.test(t) }, '*');
});

function streamCanvas(version: number) {
  let last: string | null = null, still = 0, settled = false;
  const tickFn = async () => {
    if (ui.canvas.version !== version && ui.canvas.now?.version !== version) return;
    if (conn.live && page.version === version) { setTimeout(tickFn, 1500); return; }  // pushed instead
    if (document.hidden) return void setTimeout(tickFn, 2000);
    let text = last;
    try { const r = await fetch('/canvas/?v=' + version, { cache: 'no-store' }); if (r.ok) text = await r.text(); } catch { /* try again */ }
    if (server.canvas?.version !== version) return;
    const done = !!text && /<\/html>\s*$/i.test(text);
    const changed = text !== last;
    still = changed ? 0 : still + 1;
    last = text;
    if (text && (!settled || changed)) frameWindow()?.postMessage({ showAndTell: 'stream', html: text, done }, '*');
    if (done && still >= 3) settled = true;
    setTimeout(tickFn, settled ? 1500 : 350);
  };
  setTimeout(tickFn, 350);
}

async function checkSource() {
  const c = ui.canvas.now;
  if (!c || c.url || isOpenUI(c)) return;
  try { if ((await fetch('/canvas/source.html', { method: 'HEAD', cache: 'no-store' })).ok) ui.canvas.hasSource = true; } catch { /* none */ }
}
export function setTab(tab: 'preview' | 'code') { ui.canvas.tab = tab; }

// Pointing: selector rings go to the page (kit.js draws them); x/y rings are drawn over the stage.
let pointsVersion = 0, canvasMarks: unknown[] = [];
export function sendCanvasMarks() {
  if (ui.canvas.now && !ui.canvas.now.url) frameWindow()?.postMessage({ showAndTell: 'point', marks: canvasMarks }, '*');
}

onState((s) => {
  renderCanvas(s.canvas);
  if (s.points && s.points.version !== pointsVersion) {
    pointsVersion = s.points.version;
    canvasMarks = s.points.marks.filter((m) => m.selector);
    sendCanvasMarks();
  }
});

/** Clicks in a Canvas page (Pick buttons, feedback boxes) go to Claude as your message. Only from
 *  pages Claude wrote, never from a live URL like your app, whose content Claude doesn't control. */
export async function sendFromCanvas(text: string) {
  const c = ui.canvas.now;
  if (!c || c.url) return;
  const where = c.title ? `From the Canvas (${c.title})` : 'From the Canvas';
  await post('/api/text', { text: `${where}: ${text}` });
  poll();
}
addEventListener('message', (e) => {
  if (!frame || e.source !== frame.contentWindow || !ui.canvas.now || ui.canvas.now.url) return;
  if (e.data?.showAndTell === 'cmdk') return void openSwitcher();
  if (e.data?.showAndTell === 'keys') { ui.canvas.keys = true; return; }
  const text = e.data?.showAndTell === 'send' && String(e.data.text || '').trim();
  if (text) sendFromCanvas(text);
});

/** The Canvas page's window, for handing it keys (page.ts). */
export function canvasWindow() { return frame?.contentWindow || null; }
