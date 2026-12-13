// The recorder page updates itself when its file changes: style-only edits apply in place (the screen
// share keeps going); other edits reload it, but never mid-clip. Runs against a copy of recorder/.
import fs from 'node:fs';
import path from 'node:path';
import { test as base, expect, RecorderPage } from './helpers/fixtures';
import { Recorder } from './helpers/recorder';

const test = base.extend<{ rec: Recorder }>({
  rec: async ({}, use) => {
    const rec = await new Recorder().start({ recorderCopy: true });
    await use(rec);
    await rec.stop();
  },
});

const edit = (rec: Recorder, from: string, to: string) => {
  const f = path.join(rec.recorderDir, 'index.html');
  const h = fs.readFileSync(f, 'utf8');
  if (!h.includes(from)) throw new Error('marker not found: ' + from);
  fs.writeFileSync(f, h.replace(from, to));
};

test.describe('live page updates', () => {
  test('a style-only edit applies in place; the share keeps going', async ({ recorder, page, rec }) => {
    await recorder.share();
    await page.evaluate(() => { (window as any).__same = 1; });
    edit(rec, '<style>', '<style>\n  #presenceText { letter-spacing: 3px; }');
    await expect(page.locator('#presenceText')).toHaveCSS('letter-spacing', '3px', { timeout: 6000 });
    await expect(page.locator('#toast')).toHaveText('The page was updated');
    expect(await page.evaluate(() => (window as any).__same)).toBe(1);  // no reload
    await expect(recorder.button('btnStart')).toBeVisible();          // still shared
  });

  test('other edits reload the page, but wait while a clip records', async ({ recorder, page, rec }) => {
    await recorder.share();
    await recorder.button('btnStart').click();
    await page.evaluate(() => { (window as any).__same = 1; });
    edit(rec, '<span id="startLabel">Record</span>', '<span id="startLabel">Record it</span>');
    await page.waitForTimeout(4000);
    expect(await page.evaluate(() => (window as any).__same)).toBe(1);  // not mid-clip
    await recorder.button('btnStop').click();
    await expect(page.locator('#startLabel')).toHaveText('Record it', { timeout: 10_000 });
    await expect(page.locator('#toast')).toHaveText('The page was updated. Share your screen again');
  });
});
