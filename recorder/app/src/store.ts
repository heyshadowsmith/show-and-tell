// The recorder's state, in one place. `server` mirrors /api/state (polled every second); `ui` is what
// the page itself is doing. Components only read these and call the actions in composables/.
import { reactive } from 'vue';

export type Transcript = { start: number; text: string };
export type Step = { t: number; text: string };
export type Message = {
  id: number; role: 'user' | 'claude'; kind?: string; state?: string; step?: string; text?: string; created: number;
  transcript?: Transcript[]; steps?: Step[]; shots?: number; duration?: number; video?: boolean; thumb?: boolean; take?: boolean;
  output?: string; code?: number; error?: string; stop?: boolean; discard?: boolean;
};
export type Canvas = { version: number; title: string; url?: string | null; kind?: string };
export type Mark = { selector?: string; x?: number; y?: number; label?: string };
export type ServerState = {
  messages: Message[]; status: string; progress: Step[]; ended: boolean; canvas: Canvas | null;
  points: { version: number; marks: Mark[] }; claudeListening: boolean; hotkey: number;
  claudeAway?: boolean;  // no Claude has listened for minutes, or ever
  spotlight?: { version: number; label: string; note: string } | null;
  editKey?: { n: number; down: boolean } | null;
  voice?: string;  // 'elevenlabs' or 'kokoro' when the server can speak for Claude (else the Mac's voices)
};

export const server = reactive<ServerState>({
  messages: [], status: '', progress: [], ended: false, canvas: null, points: { version: 0, marks: [] }, claudeListening: false, hotkey: 0,
});

export const ui = reactive({
  loaded: false,          // the first /api/state has arrived
  step: 1 as 1 | 2 | 3,   // 1: share a screen, 2: ready to record, 3: recording
  shared: false,
  busy: false,
  sending: false,         // a clip is being sent: Record waits until it's done
  ended: false,           // the conversation is over (endUI ran)
  endedShow: false,       // nothing came back: show the "ended" screen
  timer: '00:00',
  recordingId: null as number | null,
  editing: false,
  screenPicker: { open: false },
  screenName: '',  // what's shared through the screen bridge  // the clip recording is a quick edit (⌥E)
  take: { on: false, time: '00:00', counting: false, countdown: 0 },
  claudeSpeaking: false,  // a reply is being read aloud
  pushing: false,         // Space is held: talking, walkie-talkie style
  cam: { on: false, phone: false, phoneSrc: '', name: '', busy: false },
  camMenu: { open: false, rows: [] as { icon: 'phone' | 'cam'; name: string; note: string; value: string; checked: boolean }[], tip: '' },
  marking: null as null | 'markup' | 'sketch',
  focus: false,
  toast: { text: '', show: false, n: 0 },
  alert: { title: '', text: '' },
  clearConfirm: false,
  saved: false,
  switcher: { open: false, items: [] as SavedItem[], filter: '', sel: 0, confirm: '' as string },
  canvas: { now: null as Canvas | null, version: 0, tab: 'preview' as 'preview' | 'code', hasSource: false, swapping: false, keys: false },
  composer: '',
  pinned: true,
  unread: 0,
  officialSpark: false,
});

export type SavedItem = { id: string; title: string; url?: string; file?: string; saved: number };

export const HDR = { 'X-Show-And-Tell': '1' };

/** POST JSON to the server. Resolves to the parsed JSON, or null if it failed. */
export async function post<T = any>(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T | null> {
  try {
    const r = await fetch(path, { method: 'POST', headers, body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body) });
    if (!r.ok) return null;
    return (await r.json().catch(() => ({}))) as T;
  } catch { return null; }
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function pageToast(text: string) {
  ui.toast.text = text; ui.toast.show = true; ui.toast.n++;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { ui.toast.show = false; }, 2200);
}
/** A notice: the native overlay shows it in the screen's corner when it's running, else the page does. */
export function toast(text: string) {
  fetch('/api/toast', { method: 'POST', body: JSON.stringify({ text }) })
    .then((r) => r.json()).then((j) => { if (!j.overlay) pageToast(text); }).catch(() => pageToast(text));
}
export function alertMsg(title = '', text = '') { ui.alert.title = title; ui.alert.text = text; }

export const fmt = (s: number) => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(Math.floor(s % 60)).padStart(2, '0');
export const clock = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// ---- polling: everything the server knows arrives here, and the handlers react to it.
type Listener = (s: ServerState, prev: { hotkey: number; editKey: number }) => void;
const listeners: Listener[] = [];
export const onState = (fn: Listener) => listeners.push(fn);

let pollTimer: ReturnType<typeof setTimeout> | undefined, failures = 0, lastHotkey: number | null = null, lastEditKey: number | null = null;
export const conn = reactive({ lost: false, live: false });
/** The Canvas page's latest text, as the server pushed it (only while the live stream is up). */
export const page = reactive({ version: 0, text: '', at: 0 });

function apply(s: ServerState) {
  failures = 0; conn.lost = false;
  const prev = { hotkey: lastHotkey ?? s.hotkey ?? 0, editKey: lastEditKey ?? s.editKey?.n ?? 0 };
  lastHotkey = s.hotkey || 0;
  lastEditKey = s.editKey?.n || 0;
  Object.assign(server, s);
  ui.loaded = true;
  for (const fn of listeners) fn(s, prev);
}

/** Frames the live stream has applied. A fetch that was in flight while one arrived may hold an older
 *  state, so it's dropped: the stream sends every change, so it already has (or will send) anything newer. */
let liveFrames = 0;

/** Fetch the state now (after an action, so it shows at once). While the live stream is up, that's all;
 *  without it (an older server, or the stream dropped), keep polling once a second as before. */
export async function poll() {
  clearTimeout(pollTimer);
  if (ui.ended) return;
  const frames = liveFrames;
  try {
    const s = (await (await fetch('/api/state')).json()) as ServerState;
    if (!(conn.live && liveFrames !== frames)) apply(s);
    else { failures = 0; conn.lost = false; }
  }
  catch { if (++failures >= 3) conn.lost = true; }
  if (!conn.live) pollTimer = setTimeout(poll, document.hidden ? 2500 : 1000);
}

/** Push instead of poll: the server sends the state the moment it changes (server-sent events). */
export function live() {
  if (!('EventSource' in window)) return poll();
  const es = new EventSource('/api/events');
  es.onopen = () => { conn.live = true; clearTimeout(pollTimer); };
  es.onmessage = (e) => { try { apply(JSON.parse(e.data)); liveFrames++; } catch { /* a bad frame: the next one fixes it */ } };
  // The Canvas page's text, pushed the moment its file changes (see canvas.ts and OpenUICanvas.vue).
  es.addEventListener('page', (e) => { try { const p = JSON.parse((e as MessageEvent).data); page.version = p.version; page.text = p.text; page.at = Date.now(); } catch { /* skip */ } });
  es.onerror = () => {  // dropped (a restart, sleep): poll meanwhile; EventSource reconnects by itself
    if (conn.live) { conn.live = false; poll(); }
    if (ui.ended) es.close();
  };
  poll();
}
