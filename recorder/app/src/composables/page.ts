// Page-wide behaviour: keys, focus mode, Clear, the composer, run/copy buttons in replies, the tab's
// icon and title, ending and rejoining, and picking up a new build of the app.
import { ui, server, post, toast, pageToast, poll, onState, HDR } from '../store';
import { isRecording, takeRunning, toggleRecording, stopAll, pushStart, pushEnd } from './recorder';
import { toggleSwitcher, closeSwitcher } from './saved';
import { markStop, markSend } from './markup';
import { CHECK_ICON, COPY_ICON } from '../lib/markdown';
import { canvasWindow } from './canvas';

// ---- focus mode: the Canvas fills the screen; the conversation shrinks to the Record button.
export function setFocus(on: boolean) { ui.focus = on; document.body.toggleAttribute('data-focus', on); }
export function toggleFocus() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().then(() => setFocus(true)).catch(() => setFocus(!ui.focus));
}
// Only the whole page going full screen is focus mode. A video's own full-screen button (a clip or demo in
// the thread) just plays that video full screen, and leaving it doesn't touch focus mode.
document.addEventListener('fullscreenchange', () => {
  const el = document.fullscreenElement;
  if (el === document.documentElement) setFocus(true);
  else if (!el && ui.focus) setFocus(false);
});

// ---- Clear: "Sure?" first, then empty the thread and the Canvas.
let clearTimer: ReturnType<typeof setTimeout> | undefined;
export async function clearConversation() {
  if (isRecording()) return toast('Send or discard the clip first');
  if (!ui.clearConfirm) {
    ui.clearConfirm = true;
    clearTimeout(clearTimer);
    clearTimer = setTimeout(() => { ui.clearConfirm = false; }, 3000);
    return;
  }
  clearTimeout(clearTimer);
  ui.clearConfirm = false;
  document.getElementById('thread')?.setAttribute('data-clearing', '');
  await new Promise((r) => setTimeout(r, 230));
  if (await post('/api/clear')) { toast('Cleared. Fresh start.'); await poll(); } else toast('Could not clear');
  document.getElementById('thread')?.removeAttribute('data-clearing');
}

// ---- typing: Enter sends, Shift+Enter is a new line.
export async function sendText(text = ui.composer) {
  text = text.trim();
  if (!text) return;
  ui.composer = '';
  ui.pinned = true;
  if (!(await post('/api/text', { text }))) { ui.composer = text; return toast('Could not send that'); }
  poll();
}

// ---- code blocks in replies: copy, or run (a "!" block, or /cost).
document.addEventListener('click', async (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.copy');
  if (!btn) return;
  const code = btn.parentElement!.querySelector('code')!.textContent || '';
  if (btn.classList.contains('run')) {
    if (btn.disabled) return;
    btn.disabled = true;
    const command = code.trim().replace(/^!\s*/, '');
    if (!(await post('/api/run', { command }, HDR))) { btn.disabled = false; return toast('Could not run the command'); }
    btn.innerHTML = CHECK_ICON; btn.dataset.done = ''; btn.setAttribute('aria-label', 'Ran'); btn.title = 'Ran';
    poll();
    return;
  }
  try { await navigator.clipboard.writeText(code); } catch { return toast('Could not copy'); }
  btn.innerHTML = CHECK_ICON; btn.dataset.done = ''; btn.setAttribute('aria-label', 'Copied');
  clearTimeout((btn as any)._t);
  (btn as any)._t = setTimeout(() => { btn.innerHTML = COPY_ICON; delete btn.dataset.done; btn.setAttribute('aria-label', 'Copy'); }, 1500);
});

// ---- keys
document.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); toggleSwitcher(); return; }
  if (e.key === 'Escape') {
    if (ui.switcher.open) { e.preventDefault(); closeSwitcher(); return; }
  }
  if (ui.marking) {
    const typing = t.closest?.('textarea, input, [contenteditable]');
    if (e.key === 'Escape' && !typing) { e.preventDefault(); markStop(); }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); markSend(); }
  }
  if (e.altKey && e.code === 'KeyR' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); toggleRecording(); return; }
  // Space: tap to start a clip and tap again to send it, or hold it while you talk and let go to send
  // (walkie-talkie). Hands-free, holding it means "I'm talking" until you let go.
  if (gameKey(e)) return;
  if (e.code !== 'Space' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  if (document.body.hasAttribute('data-marking')) return;  // drawing: Space is Quickdraw's (pan)
  if (t.closest?.('input, textarea, select, [contenteditable], video, audio')) return;
  e.preventDefault();
  if (e.repeat) return;
  spaceDown = true;
  pushStart();
});
let spaceDown = false;
// A game on the Canvas (its page has <meta name="show-and-tell:keys">) keeps Space, the arrows and WASD
// even when the recorder has focus (after a click on the conversation, say): they go to the game, so
// playing never starts a clip. ⌥Space still records; typing in the message box is untouched.
// Space, the arrows and every letter key (no modifiers): the recorder itself uses none of them bare.
const GAME_KEYS = { has: (code: string) => code === 'Space' || code.startsWith('Arrow') || /^Key[A-Z]$/.test(code) };
function gameKey(e: KeyboardEvent) {
  if (!ui.canvas.keys || e.metaKey || e.ctrlKey || e.altKey || !GAME_KEYS.has(e.code)) return false;
  if ((e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]')) return false;
  const w = canvasWindow();
  if (!w) return false;
  e.preventDefault();
  w.postMessage({ showAndTell: 'key', type: e.type, key: e.key, code: e.code }, '*');
  return true;
}
document.addEventListener('keyup', (e) => {
  if (gameKey(e)) return;
  if (e.code !== 'Space' || !spaceDown) return;
  spaceDown = false;
  pushEnd();
});
addEventListener('beforeunload', (e) => { if (isRecording()) e.preventDefault(); });
// A reload polls again within seconds and keeps the conversation; a closed tab ends it.
addEventListener('pagehide', () => { if (!ui.ended) navigator.sendBeacon('/api/bye'); });

// ---- the tab: a red dot while recording, bouncing bars while Claude works, unread count when hidden.
const favLink = () => document.querySelector<HTMLLinkElement>('link[rel="icon"]')!;
let favStill = '', favTimer: ReturnType<typeof setInterval> | undefined;
function favFrame(t: number) {
  const h = [0, 1, 2].map((i) => 4 + 8 * (0.5 + 0.5 * Math.sin(t * [7, 9, 6][i] + i * 1.7)));
  const bars = h.map((v, i) => `<rect x="${10.4 + i * 4.4}" y="${16 - v / 2}" width="2.4" height="${v}" rx="1.2"/>`).join('');
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0b0d12"/><path d="M6 12V6h6M20 6h6v6M26 20v6h-6M12 26H6v-6" fill="none" stroke="#c4f141" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><g fill="#c4f141">${bars}</g></svg>`);
}
const REC_ICON = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0b0d12"/><path d="M6 12V6h6M20 6h6v6M26 20v6h-6M12 26H6v-6" fill="none" stroke="#c4f141" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="16" cy="16" r="5.5" fill="#e5484d"/></svg>');
export function updateFavicon(recording: boolean, working: boolean) {
  favStill ||= favLink().href;
  if (recording) { clearInterval(favTimer); favTimer = undefined; favLink().href = REC_ICON; return; }
  if (working && !favTimer) favTimer = setInterval(() => { favLink().href = favFrame(performance.now() / 1000); }, 333);
  if (!working) { clearInterval(favTimer); favTimer = undefined; favLink().href = favStill; }
}
let lastClaudeCount = -1;
document.addEventListener('visibilitychange', () => { if (!document.hidden) { ui.unread = 0; document.title = 'Show & Tell'; } });
onState((s) => {
  const working = s.messages.some((m) => m.state === 'claimed');
  document.body.toggleAttribute('data-working', working);
  document.body.toggleAttribute('data-processing', s.messages.some((m) => m.kind === 'video' && ['queued', 'processing'].includes(m.state || '')));
  updateFavicon(ui.step === 3, working);
  const n = s.messages.filter((m) => m.role === 'claude').length;
  if (lastClaudeCount >= 0 && n > lastClaudeCount && document.hidden) { ui.unread += n - lastClaudeCount; document.title = `(${ui.unread}) New reply`; }
  lastClaudeCount = n;
  if (s.ended) endUI();
});

// ---- the end: when Claude restarts the conversation it comes back on the same address within a
// few seconds; rejoin it here. Only if nothing comes back does the "ended" screen appear.
let serverPid: number | null = null;
fetch('/api/ping').then((r) => r.json()).then((p) => { serverPid = p.pid; }).catch(() => {});
export function endUI() {
  if (ui.ended) return;
  ui.ended = true;
  stopAll();
  const oldPid = serverPid, endedAt = Date.now();
  setInterval(async () => {
    try {
      const p = await (await fetch('/api/ping', { cache: 'no-store' })).json();
      if (p.ok && p.pid !== oldPid) { sessionStorage.setItem('rejoined', '1'); location.reload(); return; }
    } catch { /* not back yet */ }
    if (Date.now() - endedAt > 8000) ui.endedShow = true;
  }, 1000);
}
if (sessionStorage.getItem('rejoined')) {
  sessionStorage.removeItem('rejoined');
  setTimeout(() => toast('The session restarted. Earlier clips were cleared.'), 600);
}

// ---- a new build of the app: reload, but never mid-clip or mid-demo. (In development, Vite's hot
// reload swaps components in place instead, and the screen share keeps going.)
if (!import.meta.env.DEV) {
  let pageHTML: string | null = null, pending = false, told = false;
  const watch = async () => {
    try {
      const html = await (await fetch('/', { cache: 'no-store' })).text();
      if (pageHTML === null) pageHTML = html;
      else if (html !== pageHTML) { pending = true; pageHTML = html; }
      if (pending && takeRunning() && !told) { told = true; toast('The page was updated; it refreshes when your demo stops'); }
      if (pending && !isRecording() && !takeRunning() && !ui.busy && !ui.ended) {
        sessionStorage.setItem('liveReload', JSON.stringify({ shared: ui.shared }));
        location.reload();
        return;
      }
    } catch { /* busy or gone */ }
    if (!ui.ended) setTimeout(watch, 1500);
  };
  watch();
}
{
  const saved = JSON.parse(sessionStorage.getItem('liveReload') || 'null');
  if (saved) {
    sessionStorage.removeItem('liveReload');
    setTimeout(() => toast(saved.shared ? 'The page was updated. Share your screen again' : 'The page was updated'), 300);
  }
}

{ const probe = new Image(); probe.onload = () => { ui.officialSpark = true; document.body.setAttribute('data-official-spark', ''); }; probe.src = '/claude-spark.png'; }
void server; void pageToast;

// ---- "I know what's on": tell the server what the page is doing whenever it changes, so each
// message Claude picks up says what your setup was (see setup_line in record.py).
import { watch } from 'vue';
import { camLabel } from './camera';
import { voice } from './voice';
let uiTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => ({
  shared: ui.shared, recording: ui.step === 3, take: ui.take.on, cameraOn: ui.cam.on, camera: ui.cam.on ? camLabel() : '',
  voice: voice.on, focus: ui.focus, marking: ui.marking || '', canvas: ui.canvas.now?.title || '',
}), (s) => {
  clearTimeout(uiTimer);
  uiTimer = setTimeout(() => { post('/api/ui-state', s); }, 150);
}, { immediate: true, deep: true });

// Energy: mark the page "away" while it's hidden (minimized, covered, another Space), so looping
// animations pause. Not on blur: demos and proofs play and record while another app has focus.
const away = () => { document.documentElement.toggleAttribute('data-away', document.hidden); };
document.addEventListener('visibilitychange', away);
away();
