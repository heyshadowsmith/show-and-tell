// Recording: sharing the screen, clips (Space, ⌥R, ⌥Space, the buttons), Send and Discard, demo takes,
// and hands-free. Ported from the classic page; streams are plain variables (not reactive) on purpose.
import { watch } from 'vue';
import { ui, server, post, toast, alertMsg, fmt, poll, onState } from '../store';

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
export const hasScreen = () => !!screenStream;

// Energy: the shared screen is captured at most 1920 wide and at 1 fps while idle; a clip raises it
// to 15, a demo take to 30, and it drops back as soon as they stop.
const CAPTURE_FPS = { idle: 1, clip: 15, take: 30 };
const captureConstraints = (fps: number) => ({ width: { max: 1920 }, height: { max: 1920 }, frameRate: { max: fps } });
export async function syncCapture() {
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
  if (n !== 2) ui.recMenu.open = false;
}

export async function setup(auto?: boolean) {
  alertMsg();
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
}
/** Back to step 1: the share stopped (or ended). */
export function changeScreen() {
  stopStreams();
  ui.shared = false;
  setStep(1);
}
/** Change screen: Chrome reopens with its picker; what you pick becomes the default next time. */
export async function reopenWithPicker() {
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

export async function start(quiet?: boolean, mode?: 'edit' | 'hands-free') {
  if (ui.busy || clip || !screenStream || ui.ended) return;
  ui.busy = true;
  alertMsg();
  let id: number, overlay = false;
  try { ({ id, overlay } = await (await fetch('/api/clip' + (mode ? '?mode=' + mode : ''), { method: 'POST' })).json()); }
  catch { ui.busy = false; setStep(2); alertMsg('Could not reach the assistant.', 'Is the conversation still running?'); return; }
  const surface = (screenStream.getVideoTracks()[0].getSettings() as any).displaySurface || '';
  const c: Clip = clip = { id, recorders: [], uploads: {}, failed: false, discarded: false, surface, edit: mode === 'edit' };
  ui.editing = mode === 'edit';
  await syncCapture();
  makeRecorder(c, 'screen', screenStream, pickMime());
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
  setStep(screenStream ? 2 : 1);
  const c = await endClip();
  await Promise.all(Object.values(c.uploads));
  await post(`/api/finish?id=${c.id}`, { duration, t0: c.t0, surface: c.surface });
  if (c.failed) alertMsg('Some of the clip failed to upload,', 'so it may have gaps.');
  ui.busy = false; ui.sending = false;
  if (screenStream) { setStep(2); toast('Sent'); }
  poll();
}

export async function discard(quiet = false) {
  if (!clip || ui.busy) return;
  ui.busy = true;
  const c = await endClip();
  c.discarded = true;
  await post(`/api/discard?id=${c.id}`);
  ui.busy = false;
  setStep(screenStream ? 2 : 1);
  if (!quiet) toast('Clip discarded');
  if (!quiet && ui.handsFree) setHandsFree(false);  // discarding a hands-free clip turns it off
  poll();
}

/** Space, ⌥R, ⌥Space: start a clip, or send the one recording (or share first). */
export function toggleRecording() {
  if (clip) stop(); else if (screenStream) start(); else setup();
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
  if (!screenStream || ui.take.counting) return;
  ui.take.counting = true;
  const { overlay } = (await post<any>('/api/countdown')) || {};
  if (!overlay) {
    for (const n of [3, 2, 1]) { ui.take.countdown = n; await new Promise((r) => setTimeout(r, 800)); }
    ui.take.countdown = 0;
  } else await new Promise((r) => setTimeout(r, 2400));
  ui.take.counting = false;
  const { id } = (await post<any>('/api/take/start')) || {};
  const t: Take = take = { id, recs: [], queue: Promise.resolve(), started: Date.now() };
  await syncCapture();
  const add = (kind: string, stream: MediaStream, mime: string) => {
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined) as MediaRecorder & { done?: Promise<unknown> };
    rec.ondataavailable = (e) => { if (e.data?.size) t.queue = t.queue.then(() => fetch(`/api/take/chunk?id=${id}&kind=${kind}`, { method: 'POST', body: e.data }).catch(() => {})); };
    rec.done = new Promise((res) => (rec.onstop = res));
    t.recs.push(rec); rec.start(1000);
  };
  add('screen', screenStream!, pickMime());
  if (micStream) add('mic', micStream, audioMime());
  ui.take.on = true; ui.take.time = '00:00';
  t.tick = setInterval(() => { ui.take.time = fmt((Date.now() - t.started) / 1000); }, 250);
  toast('Demo recording. Keep sending clips; stop it here when you’re done');
}
export const takeRunning = () => !!take;

// ---- hands-free: a clip is always recording; it sends itself once you've spoken and then paused,
// and clips with only silence are quietly thrown away and restarted.
const HF_PAUSE = 1000, HF_MIN_SPEECH = 400, HF_IDLE = 30000;  // a 1 s pause sends (was 1.5 s)
let hfCtx: AudioContext | null = null, hfAnalyser: (AnalyserNode & { stream?: MediaStream }) | null = null, hfData: Float32Array | null = null;
let hfTimer: ReturnType<typeof setInterval> | undefined, hfFloor = 0.01, hfSpeech = 0, hfLastVoice = 0, hfClip: Clip | null = null;
export function setHandsFree(on: boolean) {
  if (on && !micStream && screenStream) { toast('Hands-free needs the microphone'); on = false; }
  ui.handsFree = on;
  localStorage.setItem('st-hands-free', on ? '1' : '');
  clearInterval(hfTimer); hfTimer = undefined; ui.hearing = false;
  if (!on) {  // off: send what you said, or quietly drop a clip that's only silence
    if (clip && hfClip === clip) {
      if (hfSpeech >= HF_MIN_SPEECH && Date.now() - hfLastVoice < HF_PAUSE * 4) stop();
      else { discard(true); toast('Hands-free off'); }
    }
    return;
  }
  toast(screenStream ? 'Hands-free on: just talk. A pause sends it' : 'Hands-free is on. Share a screen to start');
  hfTimer = setInterval(hfTick, 100);
}
function hfListen() {
  if (hfAnalyser && hfAnalyser.stream === micStream) return true;
  if (!micStream) return false;
  hfCtx = hfCtx || new AudioContext();
  hfCtx.resume();
  hfAnalyser = hfCtx.createAnalyser(); hfAnalyser.fftSize = 1024; hfAnalyser.stream = micStream;
  hfCtx.createMediaStreamSource(micStream).connect(hfAnalyser);
  hfData = new Float32Array(hfAnalyser.fftSize);
  return true;
}
function hfTick() {
  if (!ui.handsFree || ui.ended) return;
  if (!screenStream || !hfListen()) return;
  if (!clip) { if (!ui.busy && !take) { hfSpeech = 0; hfLastVoice = 0; start(true, 'hands-free'); } return; }
  if (hfClip !== clip) { hfClip = clip; hfSpeech = 0; hfLastVoice = 0; }
  hfAnalyser!.getFloatTimeDomainData(hfData! as Float32Array<ArrayBuffer>);
  let sum = 0; for (const v of hfData!) sum += v * v;
  const rms = Math.sqrt(sum / hfData!.length), now = Date.now();
  // While Claude is speaking, the mic hears it too (echo cancellation takes most of it out): only clearly
  // louder speech counts, and that's you cutting in (voice.ts stops talking when it sees it).
  // (and for a moment after, while the room's echo dies down)
  const echo = ui.claudeSpeaking || now - spokeUntil < 800;
  const loud = echo ? Math.max(0.05, hfFloor * 8) : Math.max(0.015, hfFloor * 3);
  const voice = ui.pushing || rms > loud;
  if (!voice && !echo) hfFloor = hfFloor * 0.97 + rms * 0.03;  // the noise floor follows the room, only while quiet
  ui.hearing = voice;
  if (voice) { hfSpeech += 100; hfLastVoice = now; }
  if (ui.pushing) return;  // held Space: it sends when you let go, not on a pause
  if (hfSpeech >= HF_MIN_SPEECH && now - hfLastVoice > HF_PAUSE) stop();
  else if (hfSpeech < HF_MIN_SPEECH && now - startedAt > HF_IDLE) discard(true);
}
if (localStorage.getItem('st-hands-free')) setTimeout(() => setHandsFree(true), 500);
// A hands-free clip that ran while Claude spoke, with nothing from you in it, is only Claude's voice: drop it
// quietly and start fresh, so it never gets sent.
let spokeUntil = 0;
watch(() => ui.claudeSpeaking, (on) => {
  if (!on) spokeUntil = Date.now();
  if (!on && ui.handsFree && clip && hfClip === clip && hfSpeech < HF_MIN_SPEECH) discard(true);
});

// ---- hold Space to talk (walkie-talkie): held, it records (or, hands-free, counts as speech whatever the
// mic level) and sends when you let go. A quick tap still starts a clip, and a second tap sends.
let pushAt = 0, pushStarted = false;
export function pushStart() {
  pushAt = Date.now();
  if (ui.handsFree) { ui.pushing = true; return; }
  pushStarted = !clip;
  toggleRecording();
}
export function pushEnd() {
  const held = Date.now() - pushAt > 350;
  if (ui.handsFree) { ui.pushing = false; if (clip && held) stop(); return; }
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
      else if (!clip && screenStream) { editDownAt = Date.now(); start(true, 'edit'); }
      else if (!screenStream) toast('Share your screen first, then hold ⌥E');
    } else if (clip?.edit && Date.now() - editDownAt > 600) stop();
    // pressed and let go between two updates: a tap, so start (or send) as a tap would
    else if (s.editKey!.n - prev.editKey >= 2) {
      if (clip?.edit) stop();
      else if (!clip && screenStream) { editDownAt = Date.now(); start(true, 'edit'); }
    }
  }
  if ((s.hotkey || 0) > prev.hotkey) {
    if (clip) stop(); else if (screenStream) start(); else toast('Share your screen first, then ⌥Space records');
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
