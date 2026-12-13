// The header's Canvas toolbar (draw, sketch, focus, save) with its tooltips, the saved-pages
// switcher (⌘K), and focus mode.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './helpers/fixtures';
import { scratch, writePage, UI } from './helpers/recorder';

test.describe('header toolbar', () => {
  test.beforeEach(async ({ recorder }) => { await recorder.share(); });

  test('icons, same size, each with a named tooltip on hover', async ({ recorder, page }) => {
    recorder.showCanvas(writePage(scratch(), '<p>x</p>'), 'Page');
    await expect(page.locator('#btnSave')).toBeVisible();
    const tips: Record<string, string> = { hdMark: 'Draw on the Canvas', hdSketch: 'Sketch', hdFull: 'Focus mode', btnSave: 'Save' };
    for (const [id, tip] of Object.entries(tips)) {
      const b = page.locator('#' + id);
      await expect(b).toBeVisible();
      expect(await b.evaluate((e) => [e.getBoundingClientRect().width, e.getBoundingClientRect().height])).toEqual([34, 34]);
      // a UI SDK Tooltip, which also names the button
      await b.hover();
      await expect(page.locator('[data-slot="tooltip-content"][data-open]')).toHaveText(tip);
      await page.mouse.move(60, 40);
    }
    await expect(page.locator('#saveLabel')).toHaveClass(/sr-only/);  // just the star; the word is for screen readers
    expect((await page.locator('#saveLabel').boundingBox())!.width).toBeLessThanOrEqual(1);
    // the old floating buttons are gone
    await expect(page.locator('#btnMark')).toBeHidden();
    await expect(page.locator('#btnFull')).toBeHidden();
  });

  test('Save keeps the page: the star fills, its tooltip changes, and it opens the switcher after', async ({ recorder, page, rec }) => {
    recorder.showCanvas(writePage(scratch(), '<h1>Keep</h1>'), 'Keeper');
    await page.locator('#btnSave').click();
    await expect(page.locator('#toast')).toContainText('Saved · Keeper');
    await expect(page.locator('#btnSave')).toHaveAttribute('data-saved', '');
    await page.mouse.move(60, 40); await page.locator('#btnSave').hover(); await expect(page.locator('[data-slot="tooltip-content"][data-open]')).toHaveText('Saved · ⌘K to open'); await page.mouse.move(60, 40);
    await expect(page.locator('#btnSave')).toHaveCSS('color', 'rgb(196, 241, 65)');
    expect(fs.readdirSync(path.join(rec.home, 'saved'))).toHaveLength(1);
    await page.locator('#btnSave').click();
    await expect(page.locator('#switcher')).toHaveAttribute('data-open', '');
    // a new page resets the star
    await page.keyboard.press('Escape');
    recorder.showCanvas(writePage(scratch(), '<h1>New</h1>'), 'New');
    await expect(page.locator('#btnSave')).not.toHaveAttribute('data-saved', '');
  });

  test('⌘K switcher: filter, open with Enter, remove with × twice', async ({ recorder, page, rec }) => {
    rec.cli(['--save', writePage(scratch(), '<h1 id="a">Alpha page</h1>'), '--title', 'Alpha']);
    rec.cli(['--save', writePage(scratch(), '<h1 id="b">Beta page</h1>'), '--title', 'Beta']);
    await page.keyboard.press('Meta+KeyK');
    const sw = page.locator('#switcher');
    await expect(sw).toHaveAttribute('data-open', '');
    await expect(page.locator('#swList')).toContainText('Alpha');
    await expect(page.locator('#swList')).toContainText('Beta');
    await page.locator('#swFilter').fill('bet');
    await expect(page.locator('#swList')).not.toContainText('Alpha');
    await page.locator('#swFilter').press('Enter');
    await expect(sw).toBeHidden();  // closed (the Vue app's Dialog leaves the page)
    await expect(recorder.canvas.locator('#b')).toHaveText('Beta page');
    expect((await rec.state()).canvas?.title).toBe('Beta');
    // remove Alpha: the first × only asks
    await page.keyboard.press('Meta+KeyK');
    await page.locator('#swFilter').fill('alpha');
    const del = page.locator('#swList [data-del], #swList .del, #swList button[aria-label*="Remove"]').first();
    await expect(page.locator('#swList .sw-item')).toHaveCount(1);  // the filter has applied
    await expect(sw).not.toHaveAttribute('data-starting-style');       // done animating in
    await page.waitForTimeout(250);
    await del.click();
    await expect(del).toHaveText('Remove?');                          // the first × only asks
    await expect(page.locator('#swList')).toContainText('Alpha');
    await del.click();
    await expect.poll(() => fs.readdirSync(path.join(rec.home, 'saved')).length).toBe(1);
    // Backspace in the filter never removes anything
    await page.locator('#swFilter').fill('');
    await page.locator('#swFilter').press('Backspace');
    expect(fs.readdirSync(path.join(rec.home, 'saved'))).toHaveLength(1);
    await page.keyboard.press('Escape');
    await expect(sw).toBeHidden();  // closed (the Vue app's Dialog leaves the page)
  });

  test('the saved-things entry in the empty thread opens the switcher', async ({ recorder, page }) => {
    await page.locator('#openSaved').click();
    await expect(page.locator('#switcher')).toHaveAttribute('data-open', '');
  });

  test('Focus mode: the Canvas fills the window, only Record stays; the floating button leaves it', async ({ recorder, page }) => {
    recorder.showCanvas(writePage(scratch(), '<h1>Big</h1>'), 'Big');
    await page.locator('#hdFull').click();
    await expect(page.locator('body')).toHaveAttribute('data-focus', '');
    await expect(page.locator('.wrap > .head')).toBeHidden();
    await expect(recorder.button('btnStart')).toBeVisible();
    for (const sel of ['#msgInput', '#thread']) await expect(page.locator(sel)).toBeHidden();
    await expect(page.locator('#btnRecMenu')).toBeVisible();  // Record ▾ looks the same as outside focus mode
    const exit = page.locator('#btnFull');
    await expect(exit).toBeVisible();
    await expect(exit).toHaveAttribute('aria-label', 'Leave focus mode');
    // recording in focus mode: Send and Discard as they look outside it, on the dock's own solid panel
    await recorder.button('btnStart').click();
    await expect(recorder.button('btnStop')).toBeVisible();
    await expect(recorder.button('btnDiscard')).toBeVisible();
    expect(await page.locator('aside .controls.dock').evaluate((d) => getComputedStyle(d).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    await recorder.button('btnDiscard').click();
    await exit.click();
    await expect(page.locator('body')).not.toHaveAttribute('data-focus', '');
    await expect(page.locator('.wrap > .head')).toBeVisible();
  });
});

test("a video's own full-screen button plays it full screen, without focus mode", async ({ recorder, page }) => {
  await recorder.share();
  await recorder.record(2);
  await recorder.send();
  const video = page.locator('#thread .msg.user video').first();
  await expect(video).toBeVisible();
  await video.evaluate((v: HTMLVideoElement) => v.requestFullscreen());
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.tagName)).toBe('VIDEO');
  await expect(page.locator('body')).not.toHaveAttribute('data-focus', '');
  await page.evaluate(() => document.exitFullscreen());
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
  await expect(page.locator('body')).not.toHaveAttribute('data-focus', '');
});
