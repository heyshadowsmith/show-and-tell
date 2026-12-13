// Recording clips: share, record (button, Space, ⌥R, ⌥Space), send, discard, and the clip processed
// into a prompt with screenshots and a real transcript (the fake mic speaks fixtures/speech.wav).
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './helpers/fixtures';

test.describe('recording', () => {
  test('sharing the screen moves to "ready to record"', async ({ recorder, page }) => {
    await recorder.share();
    await expect(page.locator('#stage')).toHaveAttribute('data-shared', '');
    await expect(page.locator('#empty')).toBeHidden();
    await expect(page.locator('#btnRecMenu')).toBeVisible();
    await expect(page.locator('#msgInput')).toBeVisible();
    await expect(recorder.button('btnStop')).toBeHidden();
    await expect(recorder.button('btnDiscard')).toBeHidden();
  });

  test('record, then send: the clip is processed into a prompt with screenshots and a transcript', async ({ recorder, page, rec }) => {
    test.setTimeout(150_000);
    await recorder.share();
    await recorder.button('btnStart').click();
    // while recording: Send, Discard, a running timer, a live placeholder in the thread; no composer
    await expect(recorder.button('btnStop')).toBeVisible();
    await expect(recorder.button('btnDiscard')).toBeVisible();
    await expect(page.locator('#msgInput')).toBeHidden();
    await expect(page.locator('body')).toHaveAttribute('data-rec', '');
    await expect(page.locator('#thread .msg.user .live')).toBeVisible();
    await expect(page.locator('#timer')).toHaveText('00:02', { timeout: 5000 });
    const recording = await rec.waitFor((s) => s.messages.find((m) => m.kind === 'video' && m.state === 'recording'));
    // Send is at least as wide as Record was
    const sendW = (await recorder.button('btnStop').boundingBox())!.width;
    const recW = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--rec-w')));
    expect(sendW).toBeGreaterThanOrEqual(recW - 1);
    await page.waitForTimeout(6000);  // the fake mic says its sentence
    await recorder.send();
    const sentAt = Date.now();
    await expect(page.locator('body')).not.toHaveAttribute('data-rec', '');

    const done = await rec.waitFor((s) => s.messages.find((m) => m.id === recording.id && m.state === 'ready'), 90_000, 'the clip to be processed');
    // Screenshots and the transcript are made while you talk, so a sent clip is ready almost at once
    // (about half a second on an M-series Mac). The budget is generous for parallel test runs.
    expect(Date.now() - sentAt).toBeLessThan(20_000);
    expect(done.shots).toBeGreaterThanOrEqual(1);
    expect(done.duration).toBeGreaterThan(5);
    const words = (done.transcript || []).map((t) => t.text).join(' ').toLowerCase();
    expect(words).toContain('save button');

    const prompt = await rec.claimOne();
    const md = fs.readFileSync(prompt, 'utf8');
    expect(md).toContain('# Show & Tell clip');
    expect(md).toMatch(/### \[00:00\] Screenshot 1/);
    expect(md.toLowerCase()).toContain('save button');
    const shots = [...md.matchAll(/`(\/[^`]+\.jpg)`/g)].map((m) => m[1]);
    expect(shots.length).toBeGreaterThanOrEqual(1);
    for (const s of shots) expect(fs.existsSync(s), s).toBe(true);
    expect(fs.existsSync(path.join(path.dirname(prompt), 'recording.mp4'))).toBe(true);

    // the thread shows the clip: a playable video, a download link, and the words said
    const clip = page.locator('#thread .msg.user').filter({ has: page.locator('video') }).last();
    await expect(clip.locator('video')).toHaveAttribute('src', new RegExp(`/media/video\\?id=${recording.id}`));
    await expect(clip.locator('a.dl')).toHaveAttribute('href', new RegExp('download=1'));
    await expect(clip.locator('.quote')).toContainText(/save button/i);
    const video = await rec.get(`/media/video?id=${recording.id}`);
    expect(video.status).toBe(200);
    expect(video.headers.get('content-type')).toBe('video/mp4');
  });

  test('Discard throws the clip away', async ({ recorder, page, rec }) => {
    await recorder.share();
    await recorder.record(1.5);
    const m = await rec.waitFor((s) => s.messages.find((x) => x.state === 'recording'));
    const dir = path.join(rec.sessionDir(), `msg-${String(m.id).padStart(2, '0')}`);
    await recorder.button('btnDiscard').click();
    await expect(recorder.button('btnStart')).toBeVisible();
    await expect(page.locator('#toast')).toHaveText('Clip discarded');
    await expect.poll(async () => (await rec.state()).messages.length).toBe(0);
    await expect.poll(() => fs.existsSync(dir)).toBe(false);
    expect(await rec.claim()).toEqual([]);
  });

  test('Space starts a clip and Space sends it; not while typing', async ({ recorder, page, rec }) => {
    await recorder.share();
    await page.locator('#msgInput').fill('a b');
    await expect(page.locator('#msgInput')).toHaveValue('a b');  // Space typed, didn't record
    await expect(recorder.button('btnStop')).toBeHidden();
    await page.locator('#msgInput').fill('');
    await page.locator('#thread').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Space');
    await expect(recorder.button('btnStop')).toBeVisible();
    await page.waitForTimeout(1500);
    await page.keyboard.press('Space');
    await expect(recorder.button('btnStart')).toBeVisible({ timeout: 15000 });
    await rec.waitFor((s) => s.messages.find((m) => m.kind === 'video' && ['queued', 'processing', 'ready'].includes(m.state || '')));
  });

  test('Space before sharing asks for the screen', async ({ recorder, page }) => {
    await page.locator('#thread').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Space');
    await expect(recorder.button('btnStart')).toBeVisible();  // it shared (the fake screen) and is ready
  });

  test('⌥R starts and sends too', async ({ recorder, page, rec }) => {
    await recorder.share();
    await page.keyboard.press('Alt+KeyR');
    await expect(recorder.button('btnStop')).toBeVisible();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Alt+KeyR');
    await expect(recorder.button('btnStart')).toBeVisible({ timeout: 15000 });
    await rec.waitFor((s) => s.messages.find((m) => m.kind === 'video' && m.state !== 'recording'));
  });

  test('⌥Space from any app (the overlay\'s hotkey) starts and sends', async ({ recorder, page, rec }) => {
    // Before sharing: a hint instead.
    await rec.post('/api/test/hotkey', {});
    await expect(page.locator('#toast')).toContainText('Share your screen first');
    await recorder.share();
    await rec.post('/api/test/hotkey', {});
    await expect(recorder.button('btnStop')).toBeVisible();
    await page.waitForTimeout(1200);
    await rec.post('/api/test/hotkey', {});
    await expect(recorder.button('btnStart')).toBeVisible({ timeout: 15000 });
  });

  test('Clear is refused while a clip records', async ({ recorder, page }) => {
    await recorder.share();
    await recorder.record(1);
    await page.locator('#btnClear').click();
    await expect(page.locator('#toast')).toHaveText('Send or discard the clip first');
    await expect(page.locator('#clearLabel')).toHaveText('Clear');
  });

  test('typed messages sent while recording land above the clip', async ({ recorder, page, rec }) => {
    await recorder.share();
    await recorder.record(1);
    await rec.post('/api/text', { text: 'typed during the clip' });
    await recorder.send();
    const s = await rec.waitFor((st) => st.messages.length === 2 && st.messages);
    expect(s.map((m) => m.kind)).toEqual(['text', 'video']);
  });

  test('Change screen: back to step 1 if the share stops', async ({ recorder, page }) => {
    await recorder.share();
    await page.evaluate("screenStream.getVideoTracks()[0].dispatchEvent(new Event('ended'))");  // a top-level let
    await expect(recorder.button('btnSetup')).toBeVisible();
    await expect(page.locator('#stage')).not.toHaveAttribute('data-shared', '');
  });
});
