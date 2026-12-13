// Claude's voice: with Kokoro set up (setup.sh), replies are spoken by the server's own model, sentence
// by sentence, instead of the Mac's voices. Skipped where Kokoro isn't installed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as base, expect } from './helpers/fixtures';
import { Recorder } from './helpers/recorder';

const MODEL = path.join(os.homedir(), '.show-and-tell/models/kokoro/kokoro-v1.0.int8.onnx');
const test = base.extend<{ rec: Recorder }>({
  rec: async ({}, use) => {
    const rec = await new Recorder().start({ env: { SHOW_AND_TELL_NO_TTS: '' } });
    await use(rec);
    await rec.stop();
  },
});
test.skip(!fs.existsSync(MODEL), 'needs Kokoro (setup.sh)');

test('Kokoro speaks replies: /api/tts makes a WAV, and the page plays it sentence by sentence', async ({ recorder, page, rec }) => {
  test.setTimeout(90_000);
  await expect.poll(async () => (await rec.state() as any).voice, { timeout: 30_000 }).toBe('kokoro');
  const r = await fetch(rec.url + 'api/tts?text=' + encodeURIComponent('Hello there.'));
  expect(r.status).toBe(200);
  expect(r.headers.get('content-type')).toBe('audio/wav');
  expect(Buffer.from(await r.arrayBuffer()).subarray(0, 4).toString()).toBe('RIFF');

  // the page: Kokoro's audio, not the Mac's voice
  await page.addInitScript(() => {
    (window as any).__macSaid = [];
    Object.defineProperty(window, 'speechSynthesis', { value: { getVoices: () => [], addEventListener() {}, cancel() {}, speak(u: any) { (window as any).__macSaid.push(u.text); } } });
    const played: string[] = [];
    (window as any).__played = played;
    HTMLMediaElement.prototype.play = function () { played.push(this.src); setTimeout(() => this.dispatchEvent(new Event('ended')), 300); return Promise.resolve(); };
  });
  await page.reload();
  await recorder.share();
  await page.locator('#btnRecMenu').click();
  await page.getByRole('menuitemcheckbox', { name: 'Read replies aloud' }).click();
  await page.keyboard.press('Escape');
  rec.cli(['--reply', 'First sentence here. And a second one, a bit longer.']);
  await expect.poll(() => page.evaluate(() => (window as any).__played.length), { timeout: 20_000 }).toBe(2);
  expect(await page.evaluate(() => (window as any).__macSaid.length)).toBe(0);
});

test('narrated proof: with my voice up, --proof --before then --proof makes one clip, before then after, with a sound track', async ({ recorder, page, rec }) => {
  test.setTimeout(240_000);
  await expect.poll(async () => (await rec.state() as any).voice, { timeout: 30_000 }).toBe('kokoro');
  await recorder.share();
  const { scratch, writePage } = await import('./helpers/recorder');
  const dir = scratch();
  const app = (v: string) => `<!DOCTYPE html><html><body style="background:#111;color:#eee;font:18px system-ui;padding:40px"><button id="buy" onclick="document.getElementById('total').textContent='${v}'">Pay</button> <b id="total">-</b><script src="/kit.js"></script></body></html>`;
  const file = writePage(dir, app('$10'));
  recorder.showCanvas(file, 'Shop');
  await expect(recorder.canvas.locator('#buy')).toBeVisible();
  const steps = (await import('node:path')).join(dir, 'p.json');
  const fs = await import('node:fs');
  fs.writeFileSync(steps, JSON.stringify({ claim: 'tax', steps: [{ click: '#buy', say: 'I press Pay.' }, { expect: '#total', text: '$12', say: 'Twelve dollars.' }] }));
  expect(rec.cli(['--proof', steps, '--before']).code).toBe(0);
  fs.writeFileSync(file, app('$12'));
  recorder.showCanvas(file, 'Shop');
  await expect(recorder.canvas.locator('#total')).toHaveText('-');
  const t0 = Date.now();
  const r = rec.cli(['--proof', steps]);
  const wall = (Date.now() - t0) / 1000;
  expect(r.code, r.stderr).toBe(0);
  await expect(page.locator('#thread .msg.claude').last().locator('.bubble')).toContainText('Before, then after, narrated.');
  const s = await rec.state();
  const m = s.messages.filter((x) => x.role === 'claude').at(-1)!;
  const mp4 = (await import('node:child_process')).spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', '-i', `${rec.url}media/video?id=${m.id}`], { encoding: 'utf8' });
  expect(mp4.stdout.trim()).toBe('audio');
  // picture and voice on one clock: the after half can't be longer than the time it took to record it
  const dur = (await import('node:child_process')).spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', '-i', `${rec.url}media/video?id=${m.id}`], { encoding: 'utf8' });
  expect(Number(dur.stdout.trim())).toBeLessThan(wall * 2 + 5);
});

test('narration lines up with the picture: the line spoken with a click starts when the page changes', async ({ recorder, rec }) => {
  test.setTimeout(240_000);
  await expect.poll(async () => (await rec.state() as any).voice, { timeout: 30_000 }).toBe('kokoro');
  await recorder.share();
  const { scratch, writePage } = await import('./helpers/recorder');
  const path = await import('node:path'), fs = await import('node:fs'), cp = await import('node:child_process');
  const dir = scratch();
  // busy enough to make lots of frames (the case that used to drift): a spinner, then the click turns it red
  writePage(dir, `<!DOCTYPE html><html><body style="margin:0;background:#000;height:100vh"><button id="b" style="position:fixed;left:20px;top:20px" onclick="document.body.style.background='#f00'">Go</button>
<canvas id="c" width="300" height="300" style="position:fixed;right:20px;bottom:20px"></canvas>
<script>const x=document.getElementById('c').getContext('2d');(function f(t){x.clearRect(0,0,300,300);x.fillStyle='#888';x.fillRect(150+100*Math.cos(t/90),150+100*Math.sin(t/90),20,20);requestAnimationFrame(f)})(0)</script>
<script src="/kit.js"></script></body></html>`);
  recorder.showCanvas(path.join(dir, 'index.html'), 'Sync');
  await expect(recorder.canvas.locator('#b')).toBeVisible();
  const steps = path.join(dir, 'd.json');
  fs.writeFileSync(steps, JSON.stringify({ intro: 'This is a timing test with a fairly long opening line so frames pile up.', steps: [
    { say: 'Wait', voice: 'Nothing happens yet, I am just talking for a few seconds here.', wait: 500 },
    { click: '#b', say: 'Red', voice: 'Red.', zoom: false }] }));
  expect(rec.cli(['--demo', steps]).code).toBe(0);
  const m = (await rec.state()).messages.filter((x) => x.role === 'claude').at(-1)!;
  const mp4 = path.join(dir, 'clip.mp4');
  fs.writeFileSync(mp4, Buffer.from(await (await fetch(`${rec.url}media/video?id=${m.id}`)).arrayBuffer()));
  // when the picture turns red: first frame whose average is red
  const red = cp.spawnSync('ffmpeg', ['-i', mp4, '-vf', 'crop=40:40:iw/2:ih/2,scale=1:1,format=rgb24', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26 }).stdout as Buffer;
  const fpsOut = cp.spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', mp4], { encoding: 'utf8' }).stdout.trim();
  const [a, b] = fpsOut.split('/').map(Number); const fps = a / (b || 1);
  let redAt = -1; for (let i = 0; i + 2 < red.length; i += 3) if (red[i] > 150 && red[i + 1] < 80) { redAt = i / 3 / fps; break; }
  // when the last line ("Red.") starts: the last stretch of sound after a silence
  const sil = cp.spawnSync('ffmpeg', ['-i', mp4, '-af', 'silencedetect=n=-40dB:d=0.4', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  const dur = Number(cp.spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4], { encoding: 'utf8' }).stdout.trim());
  const ends = [...sil.matchAll(/silence_end: ([\d.]+)/g)].map((x) => Number(x[1])).filter((t) => t < dur - 0.1);  // not the end of the file
  const lastLine = ends.at(-1)!;
  expect(redAt).toBeGreaterThan(0);
  expect(Math.abs(lastLine - redAt), `red at ${redAt}s, "Red." at ${lastLine}s`).toBeLessThan(1.5);
});
