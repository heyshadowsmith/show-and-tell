// The conversation's lifecycle (closing, reloading, ending, restarting), Claude showing a demo back
// (--demo), and process_video.py on an existing video.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { test, expect } from './helpers/fixtures';
import { Recorder, FIXTURES, SCRIPTS, scratch, writePage } from './helpers/recorder';

const alive = async (rec: Recorder) => { try { return (await fetch(`http://127.0.0.1:${rec.port}/api/ping`)).ok; } catch { return false; } };

test.describe('session lifecycle', () => {
  test('closing the tab ends the conversation (after a grace period) and deletes its recordings', async ({ recorder, page, rec }) => {
    test.setTimeout(60_000);
    await recorder.share();
    await recorder.type('something');
    const dir = rec.sessionDir();
    await page.close({ runBeforeUnload: false });
    await expect.poll(() => alive(rec), { timeout: 30_000, intervals: [1000] }).toBe(false);
    await expect.poll(() => fs.existsSync(dir)).toBe(false);
  });

  test('a reload keeps the conversation', async ({ recorder, page, rec }) => {
    test.setTimeout(60_000);
    await recorder.share();
    await recorder.type('before the reload');
    await page.reload();
    await expect(page.locator('#thread .msg.user .bubble')).toHaveText('before the reload');
    await page.waitForTimeout(12_000);  // longer than the close grace period
    expect(await alive(rec)).toBe(true);
  });

  test('when the conversation ends, the page says so; a restart on the same address rejoins', async ({ recorder, page, rec }) => {
    test.setTimeout(90_000);
    await recorder.share();
    rec.cli(['--end']);
    await expect(page.locator('#ended')).toHaveAttribute('data-show', '', { timeout: 20_000 });
    await expect(recorder.button('btnSetup')).toBeVisible();  // sharing stopped
    // Claude restarts the session on the same port: the open page rejoins by itself
    const again = await new Recorder().start({ like: rec });
    try {
      await expect(page.locator('#toast')).toContainText('The session restarted', { timeout: 20_000 });
      await expect(page.locator('#ended')).not.toHaveAttribute('data-show', '');
    } finally { await again.stop(); }
  });
});

test.describe('Claude shows it back (--demo)', () => {
  test('plays steps in the Canvas and posts the recording as a reply', async ({ recorder, page, rec }) => {
    test.setTimeout(120_000);
    await recorder.share();
    const dir = scratch();
    recorder.showCanvas(writePage(dir, `<!DOCTYPE html><html><body style="background:#111;color:#eee;font:18px system-ui;padding:40px">
<input id="text" placeholder="Add an item"><button id="add" onclick="const li=document.createElement('li');li.textContent=document.getElementById('text').value;document.getElementById('list').append(li)">Add</button>
<ul id="list"></ul><script src="/kit.js"></script></body></html>`), 'Todo');
    await expect(recorder.canvas.locator('#add')).toBeVisible();
    const steps = path.join(dir, 'steps.json');
    fs.writeFileSync(steps, JSON.stringify({
      steps: [
        { say: '1 · Type an item' }, { type: 'Milk', into: '#text' },
        { click: '#add', say: '2 · Click Add' }, { wait: 600 },
      ],
      reply: 'Here is how adding works.',
    }));
    const r = rec.cli(['--demo', steps]);
    expect(r.code, r.stderr + r.stdout).toBe(0);
    await expect(recorder.canvas.locator('#list li')).toHaveText(['Milk']);  // it really clicked and typed
    const reply = page.locator('#thread .msg.claude').last();
    await expect(reply.locator('.bubble')).toHaveText('Here is how adding works.');
    await expect(reply.locator('.demo-clip video')).toHaveAttribute('src', /\/media\/video\?id=\d+/);
    const s = await rec.state();
    const m = s.messages.find((x) => x.role === 'claude')!;
    const v = await rec.get(`/media/video?id=${m.id}`);
    expect(v.status).toBe(200);
    expect(v.headers.get('content-type')).toBe('video/mp4');
  });
});

test('replay proof: --proof --before, then --proof posts a before/after clip with a ✓/✗ checklist', async ({ recorder, page, rec }) => {
  test.setTimeout(180_000);
  await recorder.share();
  const dir = scratch();
  const app = (label: string) => `<!DOCTYPE html><html><body style="background:#111;color:#eee;font:18px system-ui;padding:40px">
<button id="buy" onclick="document.getElementById('total').textContent='${label}'">Buy</button> <b id="total">$0</b>
<script src="/kit.js"></script></body></html>`;
  const page1 = writePage(dir, app('$10'));                       // the bug: it should say $12
  recorder.showCanvas(page1, 'Shop');
  await expect(recorder.canvas.locator('#buy')).toBeVisible();
  const steps = path.join(dir, 'proof.json');
  fs.writeFileSync(steps, JSON.stringify({
    claim: 'Buy shows the total with tax',
    steps: [{ click: '#buy', say: 'Click Buy' }, { expect: '#total', text: '$12', say: 'The total includes tax' }],
  }));
  const before = rec.cli(['--proof', steps, '--before']);
  expect(before.code, before.stderr + before.stdout).toBe(0);
  expect(await page.locator('#thread .msg.claude').count()).toBe(0);  // kept, not posted

  fs.writeFileSync(page1, app('$12'));                            // the fix
  recorder.showCanvas(page1, 'Shop');
  await expect(recorder.canvas.locator('#total')).toHaveText('$0');
  const after = rec.cli(['--proof', steps]);
  expect(after.code, after.stderr + after.stdout).toBe(0);
  const reply = page.locator('#thread .msg.claude').last();
  await expect(reply.locator('.bubble')).toContainText('✓ Verified: Buy shows the total with tax');
  await expect(reply.locator('.bubble')).toContainText('Before on the left, after on the right.');
  await expect(reply.locator('.bubble li')).toHaveText(['✓ The total includes tax']);
  await expect(reply.locator('.demo-clip video')).toHaveAttribute('src', /\/media\/video\?id=\d+/);

  // a failing check says what it saw, and exits 1
  fs.writeFileSync(steps, JSON.stringify({ claim: 'Buy says $99', steps: [{ click: '#buy' }, { expect: '#total', text: '$99' }] }));
  const bad = rec.cli(['--proof', steps]);
  expect(bad.code).toBe(1);
  await expect(page.locator('#thread .msg.claude').last().locator('.bubble')).toContainText('✗ Not verified yet: Buy says $99');
  await expect(page.locator('#thread .msg.claude').last().locator('.bubble li')).toHaveText(['✗ #total shows “$99” (it shows “$12”)']);
});

test.describe('process_video.py', () => {
  test('turns a video file into screenshots and a transcript', async () => {
    test.setTimeout(180_000);
    const dir = scratch('video');
    const video = path.join(dir, 'demo.mp4');
    // 8 s: a test pattern that changes halfway (two screens), with the spoken sentence
    const ff = spawnSync('ffmpeg', ['-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=10:duration=4',
      '-f', 'lavfi', '-i', 'smptebars=size=1280x720:rate=10:duration=4',
      '-i', path.join(FIXTURES, 'speech.wav'),
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1[v]', '-map', '[v]', '-map', '2:a', '-shortest',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', video], { encoding: 'utf8' });
    expect(ff.status, ff.stderr).toBe(0);
    const py = path.join(os.homedir(), '.show-and-tell', 'venv', 'bin', 'python');
    const r = spawnSync(fs.existsSync(py) ? py : 'python3', [path.join(SCRIPTS, 'process_video.py'), video, '--language', 'en'], { encoding: 'utf8', timeout: 170_000 });
    expect(r.status, r.stderr).toBe(0);
    const prompt = r.stdout.trim().split('\n').pop()!;
    expect(prompt).toBe(path.join(dir, 'demo_prompt', 'prompt.md'));
    const md = fs.readFileSync(prompt, 'utf8');
    const shots = [...md.matchAll(/### \[(\d\d:\d\d)\] Screenshot \d+/g)].map((m) => m[1]);
    expect(shots.length).toBeGreaterThanOrEqual(2);
    expect(md.toLowerCase()).toContain('save button');
    for (const f of [...md.matchAll(/`(\/[^`]+\.jpg)`/g)].map((m) => m[1])) expect(fs.existsSync(f), f).toBe(true);
  });
});

test('a clip is measured before it is posted: a picture that runs long or a voice out of step is caught', async () => {
  const cp = await import('node:child_process'), path = await import('node:path'), os = await import('node:os'), fs = await import('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-'));
  const make = (name: string, args: string[]) => { cp.spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args, path.join(dir, name)]); return path.join(dir, name); };
  // 6 s of picture; a voice (a tone) that starts at 1.0 s
  const good = make('good.mp4', ['-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=6', '-f', 'lavfi', '-i', 'sine=f=440:d=2',
    '-filter_complex', '[1:a]adelay=1000|1000,apad[a]', '-map', '0:v', '-map', '[a]', '-shortest', '-c:v', 'libx264', '-c:a', 'aac']);
  const check = (file: string, planned: number, first: number | null) => cp.spawnSync('python3', ['-c',
    `import sys; sys.path.insert(0, 'scripts'); import demo; print(demo.check_clip(${JSON.stringify(file)}, ${planned}, ${first === null ? 'None' : first}) or 'ok')`], { encoding: 'utf8' }).stdout.trim();
  expect(check(good, 6, 1.0)).toBe('ok');
  expect(check(good, 4.5, 1.0)).toContain('the picture lasts 6.0 s but the take lasted 4.5 s');   // stretched
  expect(check(good, 6, 3.0)).toContain('the first line starts at');                                // voice out of step
});
