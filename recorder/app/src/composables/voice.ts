// I talk back: with Voice on (Record ▾), each reply of mine is read aloud in the best voice the Mac has,
// while you keep your eyes on the screen. The words being spoken light up in a caption under the reply.
// Code isn't read out (it says it's in the chat). It stops the moment you start recording, so you can
// talk over it, and Esc or the caption's Stop silences it.
import { reactive, watch } from 'vue';
import { HDR, server, ui } from '../store';

export const voice = reactive({
  on: !!localStorage.getItem('st-voice'),
  speakingId: null as number | null,
  /** The caption: the sentence being spoken, split around the current word. */
  before: '', word: '', after: '',
});

export function setVoice(on: boolean) {
  voice.on = on;
  if (on) localStorage.setItem('st-voice', '1'); else { localStorage.removeItem('st-voice'); hush(); }
}

/** What to say for a reply written in Markdown: prose only, no symbols. */
export function speakable(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' (The code is in the chat.) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/^\s*(\d+)\.\s+/gm, '$1. ')
    .replace(/(\*\*|__|\*|_)(\S[\s\S]*?\S|\S)\1/g, '$2')
    .replace(/\s*·\s*/g, ', ')
    .replace(/[→←]/g, ' to ')
    .replace(/[|>#]/g, ' ')
    .replace(/([^.!?:,;)\s])[ \t]*\n/g, '$1. ')  // a line (a list item, a paragraph) ends with a pause
    .replace(/\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/(\.\s*){2,}/g, '. ')
    .trim();
}

let chosen: SpeechSynthesisVoice | null = null;
function pickVoice(): SpeechSynthesisVoice | null {
  if (chosen) return chosen;
  const all = speechSynthesis.getVoices().filter((v) => /^en[-_]/i.test(v.lang));
  const rank = (v: SpeechSynthesisVoice) =>
    (/premium/i.test(v.name) ? 40 : /enhanced/i.test(v.name) ? 30 : 0)
    + (/^(Ava|Zoe|Allison|Samantha|Evan|Nathan|Serena|Daniel)\b/.test(v.name) ? 10 : 0)
    + (/en[-_]US/i.test(v.lang) ? 3 : 0) + (v.localService ? 1 : 0);
  chosen = all.sort((a, b) => rank(b) - rank(a))[0] || null;
  return chosen;
}
if (typeof speechSynthesis !== 'undefined') speechSynthesis.addEventListener?.('voiceschanged', () => { chosen = null; });

function caption(text: string, at: number, len: number) {
  const start = Math.max(text.lastIndexOf('. ', at - 1) + 2, text.lastIndexOf('? ', at - 1) + 2, text.lastIndexOf('! ', at - 1) + 2, 0);
  const ends = ['. ', '? ', '! '].map((p) => text.indexOf(p, at + len)).filter((i) => i >= 0);
  const end = ends.length ? Math.min(...ends) + 1 : text.length;
  if (!len) len = (/^\S+/.exec(text.slice(at)) || [''])[0].length;
  voice.before = text.slice(start, at); voice.word = text.slice(at, at + len); voice.after = text.slice(at + len, end);
}

// ---- Kokoro (the server's own voice, when it's set up): one sentence at a time as WAV, the next one
// fetched while the current one plays, so speech starts after the first sentence is made (well under a
// second) instead of after the whole reply. The caption follows the audio's progress.
let gen = 0, audio: HTMLAudioElement | null = null;
export function sentences(text: string): string[] {
  const out: string[] = [];
  for (const s of text.match(/[^.!?]+(?:[.!?]+["')\]]*|$)/g) || [text]) {
    const t = s.trim();
    if (!t) continue;
    // keep tiny fragments ("Done.") with their neighbour, and split very long ones at a comma
    if (out.length && (t.length < 12 || out[out.length - 1].length < 12)) out[out.length - 1] += ' ' + t;
    else out.push(t);
  }
  return out.flatMap((s) => (s.length > 260 ? s.split(/(?<=[,;:])\s+/) : [s]));
}
async function clip(text: string, prev = '', next = ''): Promise<string | null> {
  try {
    // prev/next: the sentences around this one, so a voice that takes context (ElevenLabs) keeps the reply's flow
    const q = new URLSearchParams({ voice: 'af_heart', text, prev, next });
    const r = await fetch('/api/tts?' + q, { headers: HDR });
    return r.ok ? URL.createObjectURL(await r.blob()) : null;
  } catch { return null; }
}
async function speakKokoro(id: number, text: string): Promise<boolean> {
  const mine = ++gen;
  const parts = sentences(text);
  const around = (i: number) => [parts.slice(Math.max(0, i - 2), i).join(' '), parts.slice(i + 1, i + 3).join(' ')] as const;
  let next = clip(parts[0], ...around(0));
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    const url = await next;
    if (mine !== gen) { if (url) URL.revokeObjectURL(url); return true; }
    if (!url) return i > 0;  // the voice isn't there: the Mac's voice takes over (only before it began)
    if (i + 1 < parts.length) next = clip(parts[i + 1], ...around(i + 1));
    const sentence = parts[i], at = text.indexOf(sentence, offset);
    offset = at >= 0 ? at + sentence.length : offset;
    voice.speakingId = id;
    await new Promise<void>((done) => {
      const a = audio = new Audio(url);
      const words = [...sentence.matchAll(/\S+/g)];
      a.ontimeupdate = () => {
        if (!a.duration || !words.length) return;
        const w = words[Math.min(words.length - 1, Math.floor((a.currentTime / a.duration) * words.length))];
        voice.before = sentence.slice(0, w.index); voice.word = w[0]; voice.after = sentence.slice(w.index! + w[0].length);
      };
      a.onplay = () => { voice.before = ''; voice.word = words[0]?.[0] || ''; voice.after = sentence.slice(voice.word.length); };
      a.onended = a.onerror = () => { URL.revokeObjectURL(url); done(); };
      (a as any).__stop = () => { a.pause(); URL.revokeObjectURL(url); done(); };
      a.play().catch(() => done());
    });
    if (mine !== gen) return true;
  }
  if (mine === gen) { voice.speakingId = null; voice.before = voice.word = voice.after = ''; }
  return true;
}

export async function speak(id: number, md: string) {
  const text = speakable(md);
  if (!text) return;
  hush();
  voice.speakingId = id;
  if (server.voice && await speakKokoro(id, text)) return;
  if (typeof speechSynthesis === 'undefined') { voice.speakingId = null; return; }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice();
  if (v) { u.voice = v; u.lang = v.lang; }
  u.rate = 1.04;
  u.onstart = () => { voice.speakingId = id; caption(text, 0, 0); };
  u.onboundary = (e) => { if (e.name === 'word' || !e.name) caption(text, e.charIndex, e.charLength || 0); };
  u.onend = u.onerror = () => { if (voice.speakingId === id) { voice.speakingId = null; voice.before = voice.word = voice.after = ''; } };
  voice.speakingId = id;
  speechSynthesis.speak(u);
}

export function hush() {
  gen++;
  if (audio) { (audio as any).__stop?.(); audio = null; }
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
  voice.speakingId = null; voice.before = voice.word = voice.after = '';
}

// A clip playing in the thread has its own voice: never talk over it. Playing one hushes me, and a reply
// that arrives meanwhile waits until the clip is paused or done.
const clipPlaying = () => [...document.querySelectorAll('video')].some((v) => v.id !== 'screen' && !v.paused && !v.ended && !v.muted);
let waiting: { id: number; text: string } | null = null;
addEventListener('play', (e) => { if (e.target instanceof HTMLVideoElement && e.target.id !== 'screen' && !e.target.muted) hush(); }, true);
const resume = () => setTimeout(() => {
  if (!waiting || clipPlaying()) return;
  const w = waiting; waiting = null;
  if (voice.on && ui.step !== 3 && !ui.pushing) speak(w.id, w.text);
}, 0);
addEventListener('pause', resume, true);
addEventListener('ended', resume, true);

// New replies (not the ones already there when the page opened) are spoken, if Voice is on.
let seen: number | null = null;
watch(() => [ui.loaded, server.messages.length, server.messages[server.messages.length - 1]?.text] as const, () => {
  if (!ui.loaded) return;
  const claude = server.messages.filter((m) => m.role === 'claude' && m.text && !m.video);
  const last = claude[claude.length - 1];
  if (seen === null) { seen = last?.id ?? 0; return; }
  if (!last || last.id <= seen) return;
  seen = last.id;
  if (!voice.on || ui.step === 3 || ui.pushing) return;
  if (clipPlaying()) waiting = { id: last.id, text: last.text || '' };
  else speak(last.id, last.text || '');
});
// You talk, I stop: starting a clip (or a quick edit) or holding Space silences me at once.
watch(() => ui.step, (s) => { if (s === 3) hush(); });
watch(() => ui.pushing, (talking) => { if (talking && voice.speakingId !== null) hush(); });
watch(() => voice.speakingId, (id) => { ui.claudeSpeaking = id !== null; });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && voice.speakingId !== null) hush(); });
