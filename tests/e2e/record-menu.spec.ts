// The recording set-up, in the conversation header beside Clear: change screen, camera (with a source
// picker on the camera preview), read aloud and the demo take, all icons with tooltips like the Canvas
// tools. The bar below is just the message box and Record.
import fs from 'node:fs';
import { test, expect } from './helpers/fixtures';

test.describe('set-up toolbar', () => {
  test.beforeEach(async ({ recorder }) => { await recorder.share(); });

  test('the header has screen, camera, read aloud, demo and Clear as named icons; the bar is just the box and Record', async ({ recorder, page }) => {
    const tips: Record<string, string> = { hdScreen: 'Change screen', hdCam: 'Camera off', hdVoice: 'Read aloud off', hdTake: 'Record a demo', btnClear: 'Clear the conversation' };
    for (const [id, tip] of Object.entries(tips)) {
      const b = page.locator('#' + id);
      await expect(b).toBeVisible();
      expect(await b.evaluate((e) => [e.getBoundingClientRect().width, e.getBoundingClientRect().height])).toEqual([34, 34]);
      expect((await b.textContent())!.trim()).toMatch(/^(|Clear|Sure\?)$/);   // icons only (Clear's word is for screen readers)
      await b.hover();
      await expect(page.locator('[data-slot="tooltip-content"][data-open]')).toHaveText(tip);
      await page.mouse.move(60, 40);
    }
    for (const id of ['btnRecMenu', 'btnHands', 'btnChange', 'btnTake', 'btnVoice']) await expect(page.locator('#' + id)).toHaveCount(0);
    await expect(recorder.button('btnStart')).toBeVisible();
  });

  test('Change screen opens our picker; without the helper, it offers Chrome\'s picker (a reopen)', async ({ page, rec }) => {
    await page.locator('#hdScreen').click();
    await expect(page.locator('#screenPicker')).toBeVisible();
    await expect(page.locator('#screenPicker')).toContainText('Chrome\'s picker is the way to share');   // tests have no helper
    await page.locator('#spChrome').click();
    await expect(page.locator('#toast')).toContainText('pick a screen or window');
    await expect.poll(async () => JSON.parse((await rec.get('/api/ping')).text).relaunched, { timeout: 10_000 }).toBe(1);
  });

  test('Camera: one click on, one click off; the tile shows it', async ({ page }) => {
    const cam = page.locator('#hdCam');
    await expect(cam).toHaveAttribute('aria-pressed', 'false');
    await cam.click();
    await expect(cam).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#camTile')).toHaveAttribute('data-on', '');
    expect(await page.locator('#camPreview').evaluate((v: HTMLVideoElement) => !!v.srcObject)).toBe(true);
    await cam.click();
    await expect(cam).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#camTile')).not.toHaveAttribute('data-on', '');
  });

  test('Camera source: the button on the preview lists Chrome\'s cameras and the iPhone tip', async ({ page }) => {
    await page.locator('#hdCam').click();
    await expect(page.locator('#camTile')).toHaveAttribute('data-on', '');
    await page.locator('#btnCamPick').hover();
    await expect(page.locator('[data-slot="tooltip-content"][data-open]')).toHaveText('Switch camera');   // one icon, named on hover
    await page.locator('#btnCamPick').click();
    const menu = page.locator('#camMenu');
    await expect(menu).toBeVisible();
    await expect(menu).toContainText('Camera source');
    await expect(menu).toContainText('Don’t see your iPhone?');  // no bridge in tests
    const cam = menu.locator('[role=menuitemradio]').first();
    await expect(cam).toContainText('fake_device_0');
    await expect(cam).toHaveAttribute('aria-checked', 'true');   // the one in use is ticked (tests have one camera)
  });

  test('Read aloud: one click, remembered', async ({ page }) => {
    const v = page.locator('#hdVoice');
    await v.click();
    await expect(v).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => localStorage.getItem('st-voice'))).toBe('1');
    await v.click();
    await expect(v).toHaveAttribute('aria-pressed', 'false');
  });

  test('Demo take: counts down, records alongside clips, and lands in the thread as your video', async ({ page, rec }) => {
    test.setTimeout(120_000);
    await page.locator('#hdTake').click();
    await expect(page.locator('.take-countdown')).toBeVisible();
    await expect(page.locator('#takePill')).toHaveAttribute('data-on', '', { timeout: 6000 });
    await expect(page.locator('#takeTime')).toHaveText('00:02', { timeout: 5000 });
    expect(JSON.parse((await rec.get('/api/ping')).text).takes).toBe(1);
    const end = rec.cli(['--end']);                 // --end refuses to cut it short
    expect(end.code).not.toBe(0);
    expect(end.stderr).toContain('A demo take is recording');
    await expect(page.locator('#hdTake')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#hdTake').click();         // the same button stops it
    await expect(page.locator('#takePill')).not.toHaveAttribute('data-on', '');
    const m = await rec.waitFor((s) => s.messages.find((x) => x.kind === 'video' && x.state === 'saved'), 60_000, 'the demo video');
    expect(m.video).toBe(true);
    await expect(page.locator('#thread .msg.user .st').last()).toHaveText('Your demo · not sent');
    expect(await rec.claim()).toEqual([]);  // never sent to Claude
    const dl = await rec.get(`/media/video?id=${m.id}&download=1`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-disposition')).toMatch(/attachment; filename="show-and-tell-\d{4}-\d{2}-\d{2}-\d{4}\.mp4"/);
  });

  test('the Mac camera is recorded with a clip and its stills go in the prompt', async ({ recorder, page, rec }) => {
    test.setTimeout(150_000);
    await page.locator('#hdCam').click();
    await expect(page.locator('#camTile')).toHaveAttribute('data-on', '');
    await page.mouse.move(60, 40);
    await recorder.record(7);
    await recorder.send();
    await rec.waitFor((s) => s.messages.find((m) => m.kind === 'video' && m.state === 'ready'), 90_000, 'the clip to be processed');
    const md = fs.readFileSync(await rec.claimOne(), 'utf8');
    expect(md).toMatch(/Camera/);
    expect(md).toMatch(/cam_\d+.*\.jpg/);
  });
});
