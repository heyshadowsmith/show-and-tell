// The board kit (/vendor/board/board.js): Tailwind in the house colours, the st-* tags, streaming a
// page in while it's written, patching it in place, and the fade-in.
import fs from 'node:fs';
import { test, expect } from './helpers/fixtures';
import { scratch, writePage } from './helpers/recorder';

const HEAD = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Board</title><script src="/vendor/board/board.js"></script></head><body>\n';

test.describe('board kit', () => {
  test.beforeEach(async ({ recorder }) => { await recorder.share(); });

  test('Tailwind with the house colours, dark base styles, and kit.js loaded for you', async ({ recorder }) => {
    recorder.showCanvas(writePage(scratch(), HEAD + '<div id="p" class="bg-panel text-lime border border-line p-4 grid grid-cols-[1fr_2fr]">x</div>\n</body></html>'), 'Theme');
    const p = recorder.canvas.locator('#p');
    await expect(p).toHaveCSS('background-color', 'rgb(20, 24, 33)');
    await expect(p).toHaveCSS('color', 'rgb(196, 241, 65)');
    await expect(p).toHaveCSS('display', 'grid');
    await expect(recorder.canvas.locator('body')).toHaveCSS('background-color', 'rgb(11, 13, 18)');
    await expect(recorder.canvas.locator('script[src="/kit.js"]')).toBeAttached();
  });

  test('st-* tags render, and an st-option Pick button sends', async ({ recorder, rec }) => {
    recorder.showCanvas(writePage(scratch(), HEAD + `
<st-option tag="A" title="Studio" vibe="A pro tool" pick="Kit pick A"><p id="body">Clips left.</p></st-option>
<st-window title="App" right="0:41" body="grid grid-cols-2"><div id="pane">pane</div><st-ring style="left:10%;top:10%;width:40px;height:20px"></st-ring></st-window>
<st-lines n="4"></st-lines>
<st-pick text="Just this">Pick it</st-pick>
<st-foot pick="Do A" label="Go with A"><b>My pick:</b> A.</st-foot>
</body></html>`), 'Kit');
    const opt = recorder.canvas.locator('st-option');
    await expect(opt.locator('.st-tag')).toHaveText('A');
    await expect(opt.locator('h2')).toHaveText('Studio');
    await expect(opt.locator('.st-vibe')).toHaveText('A pro tool');
    // the Pick button comes after the content, even on a normal (non-streamed) load
    expect(await opt.evaluate((o) => [...o.children].map((c) => c.className || c.tagName))).toEqual(['st-h', 'st-vibe', 'P', 'st-pick']);
    const win = recorder.canvas.locator('st-window');
    await expect(win.locator('.st-top')).toContainText('App');
    await expect(win.locator('.st-top .st-r')).toHaveText('0:41');
    await expect(win.locator('.st-body #pane')).toHaveText('pane');
    await expect(win.locator('.st-body')).toHaveCSS('display', 'grid');
    await expect(recorder.canvas.locator('st-ring')).toHaveCSS('position', 'absolute');
    await expect(recorder.canvas.locator('st-lines i')).toHaveCount(4);
    await expect(recorder.canvas.locator('st-foot .st-pick')).toHaveText('Go with A');
    await expect(recorder.canvas.locator('st-pick button')).toHaveText('Pick it');

    await opt.locator('.st-pick').click();
    expect(fs.readFileSync(await rec.claimOne(), 'utf8')).toContain('> From the Canvas (Kit): Kit pick A');
    await recorder.canvas.locator('st-pick button').click();
    expect(fs.readFileSync(await rec.claimOne(), 'utf8')).toContain('> From the Canvas (Kit): Just this');
    await recorder.canvas.locator('st-foot .st-pick').click();
    expect(fs.readFileSync(await rec.claimOne(), 'utf8')).toContain('> From the Canvas (Kit): Do A');
  });

  test('streaming: parts appear while the file is written, without reloading the page', async ({ recorder, page }) => {
    const f = writePage(scratch(), HEAD + '<h1 id="h">Header first</h1>\n');
    recorder.showCanvas(f, 'Streaming');
    await expect(recorder.canvas.locator('#h')).toHaveText('Header first');
    await page.evaluate(() => { (window as any).__loads = 0; document.getElementById('canvas')!.addEventListener('load', () => (window as any).__loads++); });
    fs.appendFileSync(f, '<st-option tag="A" title="Streamed A"><p>a</p></st-option>\n');
    await expect(recorder.canvas.locator('st-option h2')).toHaveText('Streamed A', { timeout: 3000 });
    fs.appendFileSync(f, '<st-option tag="B" title="Streamed B"><p>b</p></st-option>\n</body></html>\n');
    await expect(recorder.canvas.locator('st-option h2')).toHaveText(['Streamed A', 'Streamed B'], { timeout: 3000 });
    expect(await page.evaluate(() => (window as any).__loads)).toBe(0);
  });

  test('patching: an edit to the page that is showing swaps in only what changed', async ({ recorder, page }) => {
    const f = writePage(scratch(), HEAD + '<h1 id="h">Board</h1>\n<st-option tag="A" title="Before"><p>a</p></st-option>\n<p id="gone">remove me</p>\n</body></html>\n');
    recorder.showCanvas(f, 'Patch');
    await expect(recorder.canvas.locator('#gone')).toBeVisible();
    await page.waitForTimeout(1500);  // let it settle into slow polling
    // something on the page that must survive a patch (a reload would lose it)
    await recorder.canvas.locator('#h').evaluate((h) => { (h as any).__keep = 1; });
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('title="Before"', 'title="After"').replace('<p id="gone">remove me</p>\n', ''));
    await expect(recorder.canvas.locator('st-option h2')).toHaveText('After', { timeout: 5000 });
    await expect(recorder.canvas.locator('#gone')).toHaveCount(0);
    expect(await recorder.canvas.locator('#h').evaluate((h) => (h as any).__keep)).toBe(1);
  });

  test('fade-in: on load each part, then only what is new or changed', async ({ recorder }) => {
    const f = writePage(scratch(), HEAD + '<h1>Fade</h1>\n<div class="grid grid-cols-3">\n<st-option tag="A" title="First"><p>one</p></st-option>\n');
    recorder.showCanvas(f, 'Fade');
    const faded = () => recorder.canvas.locator('.st-in').evaluateAll((els) => els.map((e) => e.getAttribute('title') || e.tagName));
    await expect.poll(faded).toEqual(['H1', 'First']);
    fs.appendFileSync(f, '<st-option tag="B" title="Second"><p>two</p></st-option>\n');
    await expect.poll(faded, { timeout: 4000 }).toEqual(['H1', 'Second']);
    fs.appendFileSync(f, '</div>\n</body></html>\n');
    await expect(recorder.canvas.locator('st-option')).toHaveCount(2);
    // reduced motion: the animation is next to nothing
    await recorder.page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(recorder.canvas.locator('.st-in').first()).toHaveCSS('animation-duration', '0.01s');
  });

  test('canvas_check.py screenshots the live Canvas page', async ({ recorder, rec }) => {
    recorder.showCanvas(writePage(scratch(), HEAD + '<h1>Check me</h1></body></html>'), 'Check');
    const out = scratch('check') + '/shot.png';
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync('python3', [`${process.cwd()}/scripts/canvas_check.py`, '--height', '400', '--out', out], { env: { ...process.env, SHOW_AND_TELL_PORT: String(rec.port) }, encoding: 'utf8', timeout: 60000 });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe(out);
    expect(fs.statSync(out).size).toBeGreaterThan(1000);
  });
});
