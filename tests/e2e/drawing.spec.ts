// Drawing: ✏︎ marks over the Canvas page (matched to the elements under them, with a screenshot through
// Chrome), and the Sketch board. Both use Quickdraw (vendored).
import fs from 'node:fs';
import { Page } from '@playwright/test';
import { test, expect } from './helpers/fixtures';
import { scratch, writePage } from './helpers/recorder';

/** Draw a freehand loop around a screen rectangle with the mouse (Quickdraw's draw tool). */
async function loopAround(page: Page, box: { x: number; y: number; width: number; height: number }, pad = 18) {
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2, rx = box.width / 2 + pad, ry = box.height / 2 + pad;
  await page.mouse.move(cx + rx, cy);
  await page.mouse.down();
  for (let a = 0; a <= Math.PI * 2 + 0.2; a += 0.2) await page.mouse.move(cx + rx * Math.cos(a), cy + ry * Math.sin(a), { steps: 2 });
  await page.mouse.up();
}

/** Turn on ✏︎ and wait for Quickdraw to be ready (it loads on first use). */
async function startDrawing(page: Page) {
  await page.locator('#hdMark').click();
  await expect(page.locator('body')).toHaveAttribute('data-marking', 'markup');
  await expect(page.locator('#markLayer canvas').first()).toBeVisible();
}

const PAGE = `<!DOCTYPE html><html><body style="margin:0;background:#0b0d12;color:#fff;font:16px system-ui">
<h2 id="title" style="margin:40px">Pricing</h2>
<button id="target" style="margin:80px 0 0 300px;padding:14px 28px;font-size:18px">Start free</button>
<script src="/kit.js"></script></body></html>`;

test.describe('drawing', () => {
  test.beforeEach(async ({ recorder }) => { await recorder.share(); });

  test('✏︎ only offers itself when a page is on the Canvas', async ({ recorder, page }) => {
    await expect(page.locator('#hdMark')).toBeHidden();
    recorder.showCanvas(writePage(scratch(), PAGE), 'Pricing');
    await expect(page.locator('#hdMark')).toBeVisible();
  });

  test('draw around a button and send: the prompt names the element and has the screenshot', async ({ recorder, page, rec }) => {
    recorder.showCanvas(writePage(scratch(), PAGE), 'Pricing');
    const target = recorder.canvas.locator('#target');
    await expect(target).toBeVisible();
    await page.locator('#hdMark').click();
    await expect(page.locator('body')).toHaveAttribute('data-marking', 'markup');
    await expect(page.locator('#hdMark')).toHaveCSS('color', 'rgb(196, 241, 65)');
    await expect(page.locator('#markBar')).toBeVisible();
    await expect(page.locator('#markSend')).toHaveText('Send drawing');
    // Space belongs to Quickdraw while drawing: it must not start a clip
    await page.keyboard.press('Space');
    await expect(recorder.button('btnStop')).toBeHidden();
    await loopAround(page, (await target.boundingBox())!);
    // a note typed in the message box goes along
    await page.locator('#msgInput').fill('make this pop');
    await page.locator('#markSend').click();
    await expect(page.locator('body')).not.toHaveAttribute('data-marking', 'markup');
    await expect(page.locator('#toast')).toHaveText('Drawing sent');
    await expect(page.locator('#msgInput')).toHaveValue('');
    const md = fs.readFileSync(await rec.claimOne(), 'utf8');
    expect(md).toContain('# Markup on the Canvas');
    expect(md).toContain('“Pricing”');
    expect(md).toContain('> make this pop');
    expect(md).toMatch(/1\. \*\*Drew\*\*.* on `[^`]*#target[^`]*` \(“Start free”\)/);
    const shot = md.match(/`(\/[^`]+markup\.png)`/)![1];
    expect(fs.statSync(shot).size).toBeGreaterThan(1000);
    const snap = md.match(/`(\/[^`]+shapes\.json)`/)![1];
    expect(JSON.parse(fs.readFileSync(snap, 'utf8'))).toBeTruthy();
    await expect(page.locator('#thread .msg.user .bubble').last()).toContainText('✏︎ Drew on the Canvas (Pricing): 1 mark');
  });

  test('Send with nothing drawn says so; Clear erases; Esc and Done leave', async ({ recorder, page, rec }) => {
    recorder.showCanvas(writePage(scratch(), PAGE), 'Pricing');
    await startDrawing(page);
    await page.locator('#markSend').click();
    await expect(page.locator('#toast')).toHaveText('Draw something on the page first');
    await loopAround(page, (await recorder.canvas.locator('#title').boundingBox())!);
    await page.locator('#markClear').click();
    await page.locator('#markSend').click();
    await expect(page.locator('#toast')).toHaveText('Draw something on the page first');
    await page.keyboard.press('Escape');
    await expect(page.locator('body')).not.toHaveAttribute('data-marking', 'markup');
    await page.locator('#hdMark').click();
    await page.locator('#markDone').click();
    await expect(page.locator('body')).not.toHaveAttribute('data-marking', 'markup');
    expect(await rec.claim()).toEqual([]);
  });

  test('⌘Enter sends the drawing', async ({ recorder, page, rec }) => {
    recorder.showCanvas(writePage(scratch(), PAGE), 'Pricing');
    await startDrawing(page);
    await loopAround(page, (await recorder.canvas.locator('#title').boundingBox())!);
    await page.keyboard.press('Meta+Enter');
    expect(fs.readFileSync(await rec.claimOne(), 'utf8')).toMatch(/#title/);
  });

  test('a new page on the Canvas drops the marks drawn on the old one', async ({ recorder, page, rec }) => {
    recorder.showCanvas(writePage(scratch(), PAGE), 'Pricing');
    await startDrawing(page);
    await loopAround(page, (await recorder.canvas.locator('#title').boundingBox())!);
    recorder.showCanvas(writePage(scratch(), PAGE.replace('Pricing', 'Pricing v2')), 'Pricing v2');
    await expect(recorder.canvas.locator('#title')).toHaveText('Pricing v2');
    await expect(page.locator('body')).not.toHaveAttribute('data-marking', 'markup');
    await page.locator('#hdMark').click();
    await page.locator('#markSend').click();
    await expect(page.locator('#toast')).toHaveText('Draw something on the page first');
  });

  test('Sketch: a blank board, then sent as a sketch', async ({ recorder, page, rec }) => {
    await page.locator('#hdSketch').click();
    await expect(page.locator('body')).toHaveAttribute('data-marking', 'sketch');
    await expect(page.locator('#markSend')).toHaveText('Send sketch');
    await expect(page.locator('#hdSketch')).toHaveCSS('color', 'rgb(196, 241, 65)');
    const stage = (await page.locator('#stage').boundingBox())!;
    await loopAround(page, { x: stage.x + 200, y: stage.y + 200, width: 160, height: 90 });
    await page.mouse.move(stage.x + 500, stage.y + 260); await page.mouse.down();
    await page.mouse.move(stage.x + 700, stage.y + 260, { steps: 8 }); await page.mouse.up();
    await page.locator('#markSend').click();
    await expect(page.locator('#toast')).toHaveText('Sketch sent');
    const md = fs.readFileSync(await rec.claimOne(), 'utf8');
    expect(md).toContain('# Sketch');
    expect(md).toContain('## Shapes');
    expect(md).toMatch(/sketch\.png/);
    await expect(page.locator('#thread .msg.user .bubble').last()).toContainText('✏︎ Sketch: 2 shapes');
  });

  test('Sketch is not offered while a clip records', async ({ recorder, page }) => {
    await recorder.record(0.5);
    await expect(page.locator('#hdSketch')).toBeHidden();
  });
});
