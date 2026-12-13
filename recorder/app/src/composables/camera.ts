// The camera: off by default. On, your iPhone (through the camera bridge, when it's nearby) or one of
// Chrome's cameras shows in the tile, and the Mac's camera is recorded with every clip.
import { ui, post, toast, alertMsg, HDR } from '../store';
import { media } from './recorder';

const camChoice = () => localStorage.getItem('st-cam-src');
export const camName = (l?: string) => (l || 'Camera').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '');
let preview: HTMLVideoElement | null = null;
export function bindPreview(v: HTMLVideoElement | null) { preview = v; if (v) v.srcObject = media.camStream; }

/** The camera's name for the menus: iPhone, the Chrome camera's label, or Off. */
export function camLabel() {
  return ui.cam.phone ? 'iPhone' : media.camStream ? camName(media.camStream.getVideoTracks()[0]?.label) : 'Off';
}

async function openCam(id?: string | null): Promise<boolean> {
  const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
  let s: MediaStream;
  try {
    s = await navigator.mediaDevices.getUserMedia({ video: id ? { ...size, deviceId: { exact: id } } : { ...size, facingMode: 'user' }, audio: false });
  } catch (e: any) {
    if (id) { toast('That camera isn’t connected. Using the Mac’s camera'); return openCam(null); }
    alertMsg('The camera was blocked.', e.message); return false;
  }
  media.camStream?.getTracks().forEach((t) => t.stop());
  media.camStream = s;
  if (preview) preview.srcObject = s;
  ui.cam.on = true; ui.cam.name = camName(s.getVideoTracks()[0]?.label);
  return true;
}

async function camOn(chromeToo = true): Promise<string | null> {
  const choice = camChoice();
  if (choice && choice !== 'iphone') return chromeToo && (await openCam(choice)) ? 'on' : null;
  const slow = setTimeout(() => toast('Connecting to your iPhone…'), 600);
  const r = (await post<any>('/api/camera/start', undefined, HDR)) || { none: 'unreachable' };
  clearTimeout(slow);
  if (!r.url && choice === 'iphone') toast('Your iPhone isn’t nearby. Using the Mac’s camera');
  if (r.url) {
    ui.cam.phoneSrc = r.url + '?t=' + Date.now(); ui.cam.phone = true; ui.cam.on = true; ui.cam.name = r.name || 'iPhone';
    return r.name || 'iPhone';
  }
  return chromeToo && (await openCam()) ? 'on' : null;
}

export function camOff() {
  if (media.camStream) { media.camStream.getTracks().forEach((t) => t.stop()); media.camStream = null; if (preview) preview.srcObject = null; }
  if (ui.cam.phone) { ui.cam.phone = false; ui.cam.phoneSrc = ''; post('/api/camera/stop', undefined, HDR); }
  ui.cam.on = false; ui.cam.name = '';
}

export async function toggleCam() {
  if (ui.cam.busy) return;  // still connecting: a second click would start it twice
  ui.cam.busy = true;
  try {
    if (media.camStream || ui.cam.phone) { camOff(); toast('Camera off'); localStorage.removeItem('st-cam'); return; }
    const on = await camOn();
    if (!on) return;
    toast(on === 'on' ? 'Camera on' : `Camera on: ${on}`);
    localStorage.setItem('st-cam', '1');
  } finally { ui.cam.busy = false; }
}

async function chromeCams() {
  let cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  if (cams.length && !cams.some((d) => d.label)) {  // no names until Chrome may use the camera: ask once
    try { (await navigator.mediaDevices.getUserMedia({ video: true })).getTracks().forEach((t) => t.stop()); } catch { /* blocked */ }
    cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  }
  return cams;
}

export function closeCamMenu() { ui.camMenu.open = false; }
/** The camera sources, for Record ▾ › Camera: your iPhone (through the bridge) and Chrome's cameras. */
export async function loadCams() {
  const [phones, cams] = await Promise.all([
    post<any>('/api/camera/list', undefined, HDR).then((j) => (j?.phones || []) as string[]),
    chromeCams(),
  ]);
  const cur = ui.cam.phone ? 'iphone' : media.camStream ? media.camStream.getVideoTracks()[0]?.getSettings().deviceId : camChoice();
  ui.camMenu.rows = [
    ...phones.map((n) => ({ icon: 'phone' as const, name: n.replace(/\s*Camera$/, ''), note: 'Continuity Camera', value: 'iphone', checked: cur === 'iphone' })),
    ...cams.map((d, i) => ({ icon: 'cam' as const, name: camName(d.label) || `Camera ${i + 1}`, note: '', value: d.deviceId, checked: cur === d.deviceId })),
  ];
  ui.camMenu.tip = phones.length ? 'The iPhone works best on a stand, in landscape, with the screen locked.'
    : 'Don’t see your iPhone? Bring it close with Wi-Fi and Bluetooth on, on the same Apple Account. It shows up here by itself.';
}

export async function pickCam(value: string, name: string) {
  if (ui.cam.busy) return;
  const wasOn = media.camStream || ui.cam.phone;
  const same = (ui.cam.phone && value === 'iphone') || (media.camStream && media.camStream.getVideoTracks()[0]?.getSettings().deviceId === value);
  localStorage.setItem('st-cam-src', value);
  if (wasOn && same) return;
  ui.cam.busy = true;
  try {
    if (wasOn) camOff();
    const on = await camOn();
    if (on) { localStorage.setItem('st-cam', '1'); toast(`Camera: ${name}`); } else localStorage.removeItem('st-cam');
  } finally { ui.cam.busy = false; }
}

// The camera stays on across reloads: if it was on and Chrome already allows it, turn it back on.
if (localStorage.getItem('st-cam')) {
  navigator.permissions?.query({ name: 'camera' as PermissionName }).then(async (p) => {
    if (!media.camStream && !ui.cam.phone) await camOn(p.state === 'granted');
  }).catch(() => {});
}
