// The Canvas: pages Claude shows, Pick buttons and feedback boxes, Preview/Code, live URLs, rings.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './helpers/fixtures';
import { scratch, writePage } from './helpers/recorder';

const KIT = '<script src="/kit.js"></script>';

test.describe('Canvas', () => {
  test.beforeEach(async ({ recorder }) => { await recorder.share(); });

  test('shows a page with its assets; the starter chips give way to it', async ({ recorder, page }) => {
    await expect(page.locator('#canvasEmpty')).toBeVisible();
    const dir = scratch();
    fs.writeFileSync(path.join(dir, 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="9" fill="#c4f141"/></svg>');
    recorder.showCanvas(writePage(dir, '<h1 id="t">Logo options</h1><img id="dot" src="dot.svg">'), 'Logo options');
    await expect(recorder.canvas.locator('#t')).toHaveText('Logo options');
    await expect(page.locator('#canvasEmpty')).toBeHidden();
    await expect(page.locator('#canvas')).toHaveAttribute('title', 'Logo options');
    await expect(page.locator('#canvas')).toHaveAttribute('sandbox', /allow-scripts/);
    await expect(page.locator('#canvas')).not.toHaveAttribute('sandbox', /allow-same-origin/);
    expect(await recorder.canvas.locator('#dot').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(20);
  });

  test('showing again replaces the page', async ({ recorder }) => {
    const dir = scratch();
    recorder.showCanvas(writePage(dir, '<p id="v">one</p>'), 'One');
    await expect(recorder.canvas.locator('#v')).toHaveText('one');
    recorder.showCanvas(writePage(dir, '<p id="v">two</p>', 'two.html'), 'Two');
    await expect(recorder.canvas.locator('#v')).toHaveText('two');
  });

  test('an image can be shown directly', async ({ recorder, page }) => {
    const dir = scratch();
    const png = path.join(dir, 'shot.png');
    fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8AAAgMBAeRVqUkAAAAASUVORK5CYII=', 'base64'));
    recorder.showCanvas(png, 'A screenshot');
    await expect(page.locator('#canvas')).toHaveAttribute('src', /\/canvas\/\?v=1/);
    await expect(recorder.canvas.locator('img')).toBeVisible();
  });

  test('a Pick button sends its text as your message, once', async ({ recorder, page, rec }) => {
    recorder.showCanvas(writePage(scratch(), `<button id="b" data-pick="Option B: the scribble">Pick B</button>${KIT}`), 'Logo options');
    const b = recorder.canvas.locator('#b');
    await b.click();
    await expect(b).toHaveText('Sent ✓');
    await expect(b).toHaveAttribute('data-sent', '');
    const md = fs.readFileSync(await rec.claimOne(), 'utf8');
    expect(md).toContain('> From the Canvas (Logo options): Option B: the scribble');
    await b.click();
    await page.waitForTimeout(800);
    expect(await rec.claim()).toEqual([]);
    await expect(page.locator('#thread .msg.user .bubble').last()).toHaveText('From the Canvas (Logo options): Option B: the scribble');
  });

  test('a feedback box sends what you typed, with its label', async ({ recorder, rec }) => {
    recorder.showCanvas(writePage(scratch(), `<form data-send="Feedback"><textarea placeholder="Say it"></textarea><button>Send</button></form>${KIT}`), 'Review');
    const ta = recorder.canvas.locator('form.sat-composer textarea');
    await expect(ta).toBeVisible();
    await expect(recorder.canvas.locator('button.sat-send')).toBeDisabled();
    await ta.fill('Make it bolder');
    await ta.press('Enter');  // the Canvas is sandboxed without forms: Enter must still send
    const md = fs.readFileSync(await rec.claimOne(), 'utf8');
    expect(md).toContain('> From the Canvas (Review): Feedback: Make it bolder');
    await expect(ta).toHaveJSProperty('readOnly', true);
  });

  test('a feedback box\'s send button works too', async ({ recorder, rec }) => {
    recorder.showCanvas(writePage(scratch(), `<form data-send="Note"><input type="text"><button>Send</button></form>${KIT}`), 'Notes');
    await recorder.canvas.locator('form.sat-composer textarea').fill('ship it');
    await recorder.canvas.locator('button.sat-send').click();
    expect(fs.readFileSync(await rec.claimOne(), 'utf8')).toContain('> From the Canvas (Notes): Note: ship it');
  });

  test('⌘K inside the Canvas opens the saved-pages switcher', async ({ recorder, page }) => {
    recorder.showCanvas(writePage(scratch(), `<input id="i">${KIT}`), 'Page');
    await recorder.canvas.locator('#i').click();
    await page.keyboard.press('Meta+KeyK');
    await expect(page.locator('#switcher')).toHaveAttribute('data-open', '');
  });

  test('Preview / Code tabs when the page has its source beside it', async ({ recorder, page }) => {
    const dir = scratch();
    writePage(dir, '<pre id="src">the source</pre>', 'source.html');
    recorder.showCanvas(writePage(dir, '<p id="p">rendered</p>'), 'With source');
    await expect(page.locator('#stage')).toHaveAttribute('data-has-source', '');
    await expect(page.locator('#canvasTabs')).toBeVisible();
    await page.locator('#canvasTabs [data-tab=code]').click();
    await expect(page.locator('#canvasTabs [data-tab=code]')).toHaveAttribute('aria-selected', 'true');
    await expect(recorder.canvas.locator('#src')).toHaveText('the source');
    await page.locator('#canvasTabs [data-tab=preview]').click();
    await expect(recorder.canvas.locator('#p')).toHaveText('rendered');
  });

  test('no Preview / Code tabs without a source file', async ({ recorder, page }) => {
    recorder.showCanvas(writePage(scratch(), '<p>x</p>'), 'Plain');
    await expect(page.locator('#canvas')).toHaveAttribute('src', /v=1/);
    await expect(page.locator('#stage')).not.toHaveAttribute('data-has-source', '');
  });

  test('a live URL (your dev server) gets its own origin, and its clicks are never sent', async ({ recorder, page, rec }) => {
    // a tiny "dev server": another isolated recorder's kit page is enough to be a different origin
    const http = await import('node:http');
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<button id="b" onclick="parent.postMessage({showAndTell:\'send\',text:\'sneaky\'},\'*\')">app</button>');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as any).port;
    try {
      recorder.showCanvas(`http://127.0.0.1:${port}/`, 'My app');
      await expect(page.locator('#canvas')).toHaveAttribute('src', `http://127.0.0.1:${port}/`);
      await expect(page.locator('#canvas')).toHaveAttribute('sandbox', /allow-same-origin/);
      await recorder.canvas.locator('#b').click();
      await page.waitForTimeout(1000);
      expect(await rec.claim()).toEqual([]);
    } finally { srv.close(); }
  });

  test('rings: around an element in the page (with its label), and at a spot on the stage', async ({ recorder, page, rec }) => {
    recorder.showCanvas(writePage(scratch(), `<div style="height:1400px"></div><button id="far">Way down here</button>${KIT}`), 'Long page');
    await expect(recorder.canvas.locator('#far')).toBeAttached();
    expect(rec.cli(['--point', '[{"selector": "#far", "label": "1 · this one"}, {"x": 30, "y": 55, "label": "the sidebar"}]']).code).toBe(0);
    const ring = recorder.canvas.locator('.sat-mark');
    await expect(ring).toHaveCount(1);
    await expect(ring.locator('b')).toHaveText('1 · this one');
    await expect(recorder.canvas.locator('#far')).toBeInViewport();  // scrolled to it
    const spot = page.locator('#marks .pmark');
    await expect(spot).toHaveCount(1);
    await expect(spot).toHaveText('the sidebar');
    expect(await spot.evaluate((d: HTMLElement) => [d.style.left, d.style.top])).toEqual(['30%', '55%']);
    rec.cli(['--point', '[]']);
    await expect(ring).toHaveCount(0);
    await expect(spot).toHaveCount(0);
  });

  test('a new page clears the old page\'s rings', async ({ recorder, rec }) => {
    recorder.showCanvas(writePage(scratch(), `<b id="x">x</b>${KIT}`), 'A');
    rec.cli(['--point', '[{"selector": "#x", "label": "here"}]']);
    await expect(recorder.canvas.locator('.sat-mark')).toHaveCount(1);
    rec.cli(['--point', '[]']);
    recorder.showCanvas(writePage(scratch(), `<b id="x">y</b>${KIT}`), 'B');
    await expect(recorder.canvas.locator('#x')).toHaveText('y');
    await expect(recorder.canvas.locator('.sat-mark')).toHaveCount(0);
  });
});

test('a game on the Canvas keeps its keys: Space and the arrows reach it and never start a clip', async ({ recorder, page, rec }) => {
  await recorder.share();
  const { scratch, writePage } = await import('./helpers/recorder');
  recorder.showCanvas(writePage(scratch(), `<!DOCTYPE html><html><head><meta name="show-and-tell:keys"></head><body style="background:#111;color:#eee">
<b id="got">none</b><script>const seen=[];addEventListener('keydown',(e)=>{seen.push(e.key);document.getElementById('got').textContent=seen.join(',')})</script>
<script src="/kit.js"></script></body></html>`), 'Game');
  await expect(recorder.canvas.locator('#got')).toHaveText('none');
  await page.locator('#thread').click({ position: { x: 20, y: 20 }, force: true });   // focus back on the recorder
  await page.waitForTimeout(400);
  await page.keyboard.press('Space'); await page.keyboard.press('ArrowLeft');
  await expect(recorder.canvas.locator('#got')).toHaveText(' ,ArrowLeft');
  await page.waitForTimeout(500);
  await expect(page.locator('#btnStop')).toBeHidden();                                // no clip started
  // a page without the tag: Space records as always
  recorder.showCanvas(writePage(scratch(), '<p>plain</p>'), 'Plain');
  await page.waitForTimeout(800);
  await page.locator('#thread').click({ position: { x: 20, y: 20 }, force: true });
  await page.keyboard.press('Space');
  await expect(page.locator('#btnStop')).toBeVisible();
  await page.locator('#btnDiscard').click();
});
