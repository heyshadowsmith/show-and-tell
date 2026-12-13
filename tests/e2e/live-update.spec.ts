// The recorder page picks up a new build of the Vue app by itself (reloading, but never mid-clip).
// Runs against a copy of recorder/.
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

test.describe('live page updates (Vue app)', () => {
  const touch = (rec: Recorder) => {
    const f = path.join(rec.recorderDir, 'dist', 'index.html');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8') + '\n<!-- a new build -->\n');
  };

  test('a new build reloads the page', async ({ recorder, page, rec }) => {
    await page.evaluate(() => { (window as any).__same = 1; });
    touch(rec);
    await expect.poll(() => page.evaluate(() => (window as any).__same), { timeout: 10_000 }).toBeUndefined();
    await expect(page.locator('#toast')).toHaveText('The page was updated');
  });

  test('but never mid-clip: it waits until the clip is sent', async ({ recorder, page, rec }) => {
    await recorder.share();
    await recorder.button('btnStart').click();
    await page.evaluate(() => { (window as any).__same = 1; });
    touch(rec);
    await page.waitForTimeout(4000);
    expect(await page.evaluate(() => (window as any).__same)).toBe(1);
    await recorder.button('btnStop').click();
    await expect.poll(() => page.evaluate(() => (window as any).__same), { timeout: 10_000 }).toBeUndefined();
    await expect(page.locator('#toast')).toHaveText('The page was updated. Share your screen again');
  });
});
