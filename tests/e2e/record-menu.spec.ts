// Record ▾: the set-up menu beside Record (screen, camera, hands-free, demo take), the camera itself,
// hands-free sending by itself after a pause, and the demo take.
import fs from 'node:fs';
import { test, expect } from './helpers/fixtures';

test.describe('Record ▾ menu', () => {
  test.beforeEach(async ({ recorder }) => { await recorder.share(); });

  test('the bar is just the composer and Record ▾; the set-up buttons live in ▾', async ({ recorder, page }) => {
    for (const id of ['btnChange', 'btnCam', 'btnSketch']) await expect(page.locator(`.controls.dock > #${id}`)).toBeHidden();
    await expect(page.locator('#btnRecMenu')).toBeVisible();
    await expect(page.locator('#btnRecMenu')).toHaveAttribute('aria-expanded', 'false');
    await page.locator('#btnRecMenu').click();
    const menu = page.locator('#recMenu');
    await expect(menu).toBeVisible();
    await expect(page.locator('#btnRecMenu')).toHaveAttribute('aria-expanded', 'true');
    await expect(menu.locator('.row > span:first-of-type')).toHaveText(['Screen', 'Camera', 'Hands-free', 'Read replies aloud', 'Record a demo take']);
    await expect(menu.locator('.row').nth(0)).toContainText('Change');
    await expect(menu.locator('.row').nth(1)).toContainText('Off');
    // closes on Escape, on a second click, and on a click elsewhere
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await page.locator('#btnRecMenu').click();
    await page.locator('#btnRecMenu').click();
    await expect(menu).toBeHidden();
    await page.locator('#btnRecMenu').click();
    await page.locator('#thread').click({ position: { x: 5, y: 5 } });
    await expect(menu).toBeHidden();
  });

  test('▾ is hidden while recording', async ({ recorder, page }) => {
    await recorder.record(0.5);
    await expect(page.locator('#btnRecMenu')).toBeHidden();
  });

  test('Screen › Change asks the server to reopen with the picker', async ({ recorder, page, rec }) => {
    await page.locator('#btnRecMenu').click();
    await page.locator('#recMenu .row').nth(0).click();
    await expect(page.locator('#recMenu')).toBeHidden();
    await expect(page.locator('#toast')).toContainText('pick a screen or window');
    // the server would relaunch the recorder's Chrome with its picker (tests never open a browser)
    await expect.poll(async () => JSON.parse((await rec.get('/api/ping')).text).relaunched, { timeout: 10_000 }).toBe(1);
  });

  test('Camera (a submenu): "Camera on" turns it on and off; the tile shows it', async ({ recorder, page }) => {
    await page.locator('#btnRecMenu').click();
    await page.locator('#recMenu .row').nth(1).hover();  // opens the submenu
    const on = page.locator('#camMenu [role=menuitemcheckbox]');
    await expect(on).toHaveAttribute('aria-checked', 'false');
    await on.click();
    await expect(on).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#camTile')).toHaveAttribute('data-on', '');
    await expect(page.locator('#recMenu [data-cam-v]')).toContainText('fake_device_0');
    expect(await page.locator('#camPreview').evaluate((v: HTMLVideoElement) => !!v.srcObject)).toBe(true);
    await on.click();
    await expect(on).toHaveAttribute('aria-checked', 'false');
    await expect(page.locator('#camTile')).not.toHaveAttribute('data-on', '');
  });

  test('Camera › sources: Chrome\'s cameras, the iPhone tip, and picking one turns it on', async ({ recorder, page }) => {
    await page.locator('#btnRecMenu').click();
    await page.locator('#recMenu .row').nth(1).click();
    const menu = page.locator('#camMenu');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.hd')).toHaveText('Camera source');
    await expect(menu.locator('.tip').last()).toContainText('Don’t see your iPhone?');  // no bridge in tests
    const cam = menu.locator('[role=menuitemradio]').first();
    await expect(cam).toContainText('fake_device_0');
    await cam.click();
    await expect(page.locator('#camTile')).toHaveAttribute('data-on', '');
    await expect(page.locator('#toast')).toContainText('Camera: fake_device_0');
    expect(await page.evaluate(() => localStorage.getItem('st-cam-src'))).toBeTruthy();
    // keyboard: the menu is a real menu (arrow keys move, Escape closes)
    await page.keyboard.press('Escape');
  });

  test('Record ▾ works from the keyboard', async ({ recorder, page }) => {
    await page.locator('#btnRecMenu').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#recMenu')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#recMenu [data-highlighted]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#recMenu')).toBeHidden();
    await expect(page.locator('#btnRecMenu')).toBeFocused();
  });

  test('Hands-free: the switch, its button in the bar while on, and a clip sent by itself after you pause', async ({ recorder, page, rec }) => {
    test.setTimeout(150_000);
    await page.locator('#btnRecMenu').click();
    await page.locator('#recMenu .row').nth(2).click();
    await expect(page.locator('#recMenu')).toBeHidden();
    // on: its toggle comes back to the bar, lit, as a one-click off switch
    await expect(recorder.button('btnHands')).toHaveAttribute('aria-pressed', 'true');
    await expect(recorder.button('btnHands')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('st-hands-free'))).toBe('1');
    // it records by itself, hears the sentence, and sends it at the pause
    await expect(recorder.button('btnStop')).toBeVisible({ timeout: 5000 });
    const sent = await rec.waitFor((s) => s.messages.find((m) => m.kind === 'video' && m.state !== 'recording'), 40_000, 'a hands-free clip to be sent');
    expect(sent.kind).toBe('video');
    const done = await rec.waitFor((s) => s.messages.find((m) => m.id === sent.id && m.state === 'ready'), 90_000, 'the hands-free clip to be processed');
    expect((done.transcript || []).map((t) => t.text).join(' ').toLowerCase()).toMatch(/save|button|right/);
    // off from the bar
    await recorder.button('btnHands').click();
    await expect(recorder.button('btnHands')).toHaveAttribute('aria-pressed', 'false');
    expect(await page.evaluate(() => localStorage.getItem('st-hands-free'))).toBe('');
  });

  test('Demo take: counts down, records alongside clips, and lands in the thread as your video', async ({ recorder, page, rec }) => {
    test.setTimeout(120_000);
    await page.locator('#btnRecMenu').click();
    await page.locator('#recMenu .row').nth(4).click();
    await expect(page.locator('.take-countdown')).toBeVisible();
    await expect(page.locator('#takePill')).toHaveAttribute('data-on', '', { timeout: 6000 });
    await expect(page.locator('#takeTime')).toHaveText('00:02', { timeout: 5000 });
    expect(JSON.parse((await rec.get('/api/ping')).text).takes).toBe(1);
    // --end refuses to cut it short
    const end = rec.cli(['--end']);
    expect(end.code).not.toBe(0);
    expect(end.stderr).toContain('A demo take is recording');
    // the menu offers to stop it; it stays in the bar while on
    await expect(recorder.button('btnTake')).toBeVisible();
    await page.locator('#btnRecMenu').click();
    await expect(page.locator('#recMenu .row').nth(4)).toContainText('Stop the demo take');
    await page.locator('#recMenu .row').nth(4).click();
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
    await page.locator('#btnRecMenu').click();
    await page.locator('#recMenu .row').nth(1).hover();
    await page.locator('#camMenu [role=menuitemcheckbox]').click();
    await expect(page.locator('#camTile')).toHaveAttribute('data-on', '');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await recorder.record(7);
    await recorder.send();
    await rec.waitFor((s) => s.messages.find((m) => m.kind === 'video' && m.state === 'ready'), 90_000, 'the clip to be processed');
    const md = fs.readFileSync(await rec.claimOne(), 'utf8');
    expect(md).toMatch(/Camera/);
    expect(md).toMatch(/cam_\d+.*\.jpg/);
  });
});
