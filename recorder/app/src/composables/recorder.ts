// Recording: sharing the screen, clips (Space, ⌥R, ⌥Space, the buttons), Send and Discard, demo takes,
// and hands-free. Ported from the classic page; streams are plain variables (not reactive) on purpose.
import { watch } from 'vue';
import { ui, server, post, toast, alertMsg, fmt, poll, onState } from '../store';
import { inApp } from './terminal';

export let screenStream: MediaStream | null = null;
export let micStream: MediaStream | null = null;
export const media = { camStream: null as MediaStream | null };

type Rec = MediaRecorder & { done?: Promise<unknown> };
type Take = { id: string; recs: Rec[]; queue: Promise<unknown>; started: number; tick?: ReturnType<typeof setInterval> };
type Clip = { id: number; recorders: (MediaRecorder & { done?: Promise<unknown> })[]; uploads: Record<string, Promise<void>>; failed: boolean; discarded: boolean; surface: string; t0?: number; edit?: boolean };
let editDownAt = 0;
let clip: Clip | null = null;
let startedAt = 0, tick: ReturnType<typeof setInterval> | undefined;
export const isRecording = () => !!clip;
// The screen bridge (screen.swift through record.py): a screen or window shared without Chrome's picker.
// The server records it (screen.mkv), so the page only records the mic (and camera) for a clip.
export let native: { url: string; name: string; kind: string } | null = null;
export const hasScreen = () => !!screenStream || !!native;
/** Share a picked screen or window through the bridge, in place: no relaunch, no Chrome picker. */
export async function useNative(src: { url: string; name: string; kind: string }) {
  if (screenStream) { screenStream.getTracks().forEach((t) => t.stop()); screenStream = null; }
  native = src;
  if (!micStream) {
    try { micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (e: any) { alertMsg('The microphone was blocked.', e.message + '. You can still record the screen.'); }
  }
  ui.shared = true; ui.screenName = src.name;
  setStep(2);
}

// Energy: the shared screen is captured at most 1920 wide and at 1 fps while idle; a clip raises it
// to 15, a demo take to 30, and it drops back as soon as they stop.
const CAPTURE_FPS = { idle: 1, clip: 15, take: 30 };
const captureConstraints = (fps: number) => ({ width: { max: 1920 }, height: { max: 1920 }, frameRate: { max: fps } });
let busySent: boolean | null = null;
export async function syncCapture() {
  const busy = !!(take || clip);
  if (busy !== busySent) { busySent = busy; (window as any).showAndTellApp?.busy?.(busy); }
  const track = screenStream?.getVideoTracks()[0] as (MediaStreamTrack & { _fps?: number }) | undefined;
  if (!track) return;
  const fps = take ? CAPTURE_FPS.take : clip ? CAPTURE_FPS.clip : CAPTURE_FPS.idle;
  if (track._fps === fps) return;
  track._fps = fps;
  await track.applyConstraints(captureConstraints(fps)).catch(() => {});
}
export function pickMime() {  // H.264 first: Chrome encodes it with the Mac's hardware encoder
  const types = ['video/webm;codecs=h264', 'video/webm;codecs=avc1', 'video/mp4;codecs=avc1', 'video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm', 'video/mp4'];
  return types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
}
const audioMime = () => ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t)) || '';

export function setStep(n: 1 | 2 | 3) {
  ui.step = n;
}

export async function setup(auto?: boolean) {
  alertMsg();
  // The screen bridge first: what you picked last time is shared again at once (zero clicks); nothing
  // picked yet opens our picker. Without the bridge, Chrome's own sharing as before.
  const def = await fetch('/api/screen/default').then((r) => r.json()).catch(() => null);
  if (def?.url) { await useNative({ url: def.url, name: def.name || 'Screen', kind: def.kind || 'display' }); return; }
  if (def && def.none !== 'no screen bridge') { ui.screenPicker.open = true; return; }   // pick one (or allow the helper)
  await browserShare(auto);
}
/** Share through the browser's own picker (macOS's picker, in the app). */
async function browserShare(auto?: boolean) {
  try {
    screenStream = await navigator.mediaDevices.getDisplayMedia({
      video: { ...captureConstraints(CAPTURE_FPS.idle), displaySurface: 'monitor', cursor: 'always' } as MediaTrackConstraints, audio: false,
      // @ts-expect-error Chrome-only options
      systemAudio: 'exclude', selfBrowserSurface: 'exclude', monitorTypeSurfaces: 'include',
    });
  } catch (e: any) {
    if (auto !== true) alertMsg('Screen sharing was not started.', e.message);
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e: any) {
    alertMsg('The microphone was blocked.', e.message + '. You can still record the screen.');
  }
  syncCapture();
  const t = screenStream.getVideoTracks()[0], st = t.getSettings() as any;
  post<any>('/api/capture-source', { label: t.label, surface: st.displaySurface }).then((j) => {
    if (j?.picked) toast(j.default ? `Got it: “${j.default}” is your default now` : 'Shared. Chrome will ask again next time');
  });
  ui.shared = true;
  t.addEventListener('ended', async () => { if (clip) await stop(); changeScreen(); });
  setStep(2);
}

function stopStreams() {
  [screenStream, micStream].forEach((s) => s?.getTracks().forEach((t) => t.stop()));
  screenStream = micStream = null;
  if (native) { native = null; ui.screenName = ''; post('/api/screen/stop'); }
}
/** Back to step 1: the share stopped (or ended). */
export function changeScreen() {
  stopStreams();
  ui.shared = false;
  setStep(1);
}
/** Change screen: Chrome reopens with its picker; what you pick becomes the default next time. */
export async function reopenWithPicker() {
  ui.screenPicker.open = true;   // our own picker (the screen bridge); it offers Chrome's picker too
}
/** Chrome's picker: the recorder's Chrome picks the saved source by itself, so it reopens with its picker. */
export async function chromePicker() {
  if (inApp) {  // the app's picker can open any time: no restart
    if (clip || take) return toast('Stop recording first, then change the screen');
    ui.screenPicker.open = false;
    changeScreen();
    return browserShare();
  }
  toast('Reopening so you can pick a screen or window…');
  await post('/api/change-screen');
}

function upload(c: Clip, kind: string, blob: Blob) {
  c.uploads[kind] = (c.uploads[kind] || Promise.resolve()).then(async () => {
    if (c.discarded) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { if ((await fetch(`/api/chunk?id=${c.id}&kind=${kind}`, { method: 'POST', body: blob })).ok) return; } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    c.failed = true;
  });
}
function makeRecorder(c: Clip, kind: string, stream: MediaStream, mime: string) {
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined) as MediaRecorder & { done?: Promise<unknown> };
  rec.ondataavailable = (e) => { if (e.data?.size) upload(c, kind, e.data); };
  rec.done = new Promise((res) => (rec.onstop = res));
  c.recorders.push(rec);
}

export async function start(quiet?: boolean, mode?: 'edit') {
  if (ui.busy || clip || !hasScreen() || ui.ended) return;
  ui.busy = true;
  alertMsg();
  let id: number, overlay = false;
  const q = [mode ? 'mode=' + mode : '', native ? 'native=1' : ''].filter(Boolean).join('&');
  try { ({ id, overlay } = await (await fetch('/api/clip' + (q ? '?' + q : ''), { method: 'POST' })).json()); }
  catch { ui.busy = false; setStep(2); alertMsg('Could not reach the assistant.', 'Is the conversation still running?'); return; }
  const surface = native ? (native.kind === 'window' ? 'window' : 'monitor') : (screenStream!.getVideoTracks()[0].getSettings() as any).displaySurface || '';
  const c: Clip = clip = { id, recorders: [], uploads: {}, failed: false, discarded: false, surface, edit: mode === 'edit' };
  ui.editing = mode === 'edit';
  await syncCapture();
  if (screenStream) makeRecorder(c, 'screen', screenStream, pickMime());
  if (micStream) makeRecorder(c, 'mic', micStream, audioMime());
  if (media.camStream) makeRecorder(c, 'camera', media.camStream, pickMime());  // the Mac's camera, in full
  c.recorders.forEach((r) => r.start(1000));
  startedAt = Date.now();
  c.t0 = startedAt / 1000;
  ui.recordingId = id;
  if (mode === 'edit') toast('Point at it and say the change. Let go of ⌥E to send');
  else if (overlay && !quiet) toast('Recording. ⌥Space sends, ⌥D draws on screen');
  document.body.toggleAttribute('data-rec-window', !overlay);
  ui.timer = '00:00';
  tick = setInterval(() => { ui.timer = fmt((Date.now() - startedAt) / 1000); }, 250);
  setStep(3);
  ui.busy = false;
  if (overlay) reportDock();
  poll();
}

/** Tell the overlay where Discard and Send are on screen, so its floating copies sit right on top. */
export function reportDock() {
  if (!clip) return;
  const d = document.querySelector('#btnDiscard > button'), s = document.querySelector('#btnStop > button');
  if (!d || !s) return;
  // Full screen (focus mode), the page is in front by definition: no floating copies, so the buttons
  // never show twice (a copy a few pixels off reads as a second layer).
  if (document.fullscreenElement) { const id = clip.id; post('/api/dock?id=' + id, [0, 0, 0, 0, 0, 0, 0, 0]); return; }
  const top = screenY + (outerHeight - innerHeight);
  const rect = (b: Element) => { const r = b.getBoundingClientRect(); return [screenX + r.left, top + r.top, r.width, r.height]; };
  const id = clip.id;
  requestAnimationFrame(() => { post('/api/dock?id=' + id, [...rect(d), ...rect(s)]); });
}

async function endClip() {
  const c = clip!;
  clip = null; ui.recordingId = null; ui.editing = false;
  clearInterval(tick);
  c.recorders.forEach((r) => r.state !== 'inactive' && r.stop());
  await Promise.all(c.recorders.map((r) => r.done));
  syncCapture();
  return c;
}

export async function stop() {
  if (!clip || ui.busy) return;
  ui.busy = true; ui.sending = true;
  ui.pinned = true;
  const duration = (Date.now() - startedAt) / 1000;
  setStep(hasScreen() ? 2 : 1);
  const c = await endClip();
  await Promise.all(Object.values(c.uploads));
  await post(`/api/finish?id=${c.id}`, { duration, t0: c.t0, surface: c.surface });
  if (c.failed) alertMsg('Some of the clip failed to upload,', 'so it may have gaps.');
  ui.busy = false; ui.sending = false;
  if (hasScreen()) { setStep(2); toast('Sent'); }
  poll();
}

export async function discard(quiet = false) {
  if (!clip || ui.busy) return;
  ui.busy = true;
  const c = await endClip();
  c.discarded = true;
  await post(`/api/discard?id=${c.id}`);
  ui.busy = false;
  setStep(hasScreen() ? 2 : 1);
  if (!quiet) toast('Clip discarded');
  poll();
}

/** Space, ⌥R, ⌥Space: start a clip, or send the one recording (or share first). */
export function toggleRecording() {
  if (clip) stop(); else if (hasScreen()) start(); else setup();
}

// ---- the demo take: one long recording that keeps going while you send clips; it never goes to Claude.
let take: Take | null = null;
export async function toggleTake() {
  if (take) {
    const t = take; take = null;
    clearInterval(t.tick); ui.take.on = false;
    t.recs.forEach((r) => r.state !== 'inactive' && r.stop());
    await Promise.all(t.recs.map((r) => r.done)); await t.queue;
    syncCapture();
    toast('Preparing your demo video…');
    const j = await post<any>('/api/take/stop?id=' + t.id, { duration: (Date.now() - t.started) / 1000 });
    if (!j?.id) alertMsg('The demo video could not be made.', j?.error || 'failed');
    else { toast('Your demo is in the conversation'); ui.pinned = true; poll(); }
    return;
  }
  if (!hasScreen() || ui.take.counting) return;
  ui.take.counting = true;
  const { overlay } = (await post<any>('/api/countdown')) || {};
  if (!overlay) {
    for (const n of [3, 2, 1]) { ui.take.countdown = n; await new Promise((r) => setTimeout(r, 800)); }
    ui.take.countdown = 0;
  } else await new Promise((r) => setTimeout(r, 2400));
  ui.take.counting = false;
  const { id } = (await post<any>('/api/take/start' + (native ? '?native=1' : ''))) || {};
  const t: Take = take = { id, recs: [], queue: Promise.resolve(), started: Date.now() };
  await syncCapture();
  const add = (kind: string, stream: MediaStream, mime: string) => {
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined) as MediaRecorder & { done?: Promise<unknown> };
    rec.ondataavailable = (e) => { if (e.data?.size) t.queue = t.queue.then(() => fetch(`/api/take/chunk?id=${id}&kind=${kind}`, { method: 'POST', body: e.data }).catch(() => {})); };
    rec.done = new Promise((res) => (rec.onstop = res));
    t.recs.push(rec); rec.start(1000);
  };
  if (screenStream) add('screen', screenStream, pickMime());
  if (micStream) add('mic', micStream, audioMime());
  ui.take.on = true; ui.take.time = '00:00';
  t.tick = setInterval(() => { ui.take.time = fmt((Date.now() - t.started) / 1000); }, 250);
  toast('Demo recording. Keep sending clips; stop it here when you’re done');
}
export const takeRunning = () => !!take;

// ---- hold Space to talk (walkie-talkie): held, it records and sends when you let go. A quick tap still
// starts a clip, and a second tap sends.
let pushAt = 0, pushStarted = false;
export function pushStart() {
  pushAt = Date.now();
  ui.pushing = true;
  pushStarted = !clip;
  toggleRecording();
}
export function pushEnd() {
  const held = Date.now() - pushAt > 350;
  ui.pushing = false;
  if (held && pushStarted && clip) stop();
  pushStarted = false;
}
// Opened by record.py as its own Chrome app window (?auto=1): that window picks the screen by itself,
// so share at once: the page is ready to record the moment it opens.
if (new URLSearchParams(location.search).has('auto')) setTimeout(() => setup(true), 0);

// ---- what the server says: the overlay's ⌥R and floating Discard, and ⌥Space from any app.
onState((s, prev) => {
  if (clip && s.messages.some((m) => m.id === clip!.id && m.stop)) stop();
  if (clip && s.messages.some((m) => m.id === clip!.id && m.discard)) discard();
  // ⌥E (point, say, done): held, it records while you point and talk and sends when you let go. A quick tap
  // starts it and a second tap sends, for anyone who'd rather not hold a key.
  if ((s.editKey?.n || 0) > prev.editKey) {
    if (s.editKey!.down) {
      if (clip?.edit) stop();
      else if (!clip && hasScreen()) { editDownAt = Date.now(); start(true, 'edit'); }
      else if (!hasScreen()) toast('Share your screen first, then hold ⌥E');
    } else if (clip?.edit && Date.now() - editDownAt > 600) stop();
    // pressed and let go between two updates: a tap, so start (or send) as a tap would
    else if (s.editKey!.n - prev.editKey >= 2) {
      if (clip?.edit) stop();
      else if (!clip && hasScreen()) { editDownAt = Date.now(); start(true, 'edit'); }
    }
  }
  if ((s.hotkey || 0) > prev.hotkey) {
    if (clip) stop(); else if (hasScreen()) start(); else toast('Share your screen first, then ⌥Space records');
  }
});

/** The conversation ended: stop everything. */
export function stopAll() {
  if (clip) endClip();
  changeScreen();
}

export function screenTrack() { return screenStream?.getVideoTracks()[0] || null; }
// A handle for the e2e tests (and the console): what's being shared.
(window as any).__showAndTell = { screenTrack };
void server;
