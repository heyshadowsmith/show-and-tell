// Our own screen picker (the screen bridge): screens and windows with thumbnails, shared in place with
// no relaunch and no Chrome picker; remembered for next time; clips recorded by the server from it.
// The tests use a fake bridge (SHOW_AND_TELL_FAKE_SCREEN): a test pattern served as Motion JPEG.
import fs from 'node:fs';
import { test as base, expect } from './helpers/fixtures';
import { Recorder } from './helpers/recorder';

const test = base.extend<{ rec: Recorder }>({
  rec: async ({}, use) => {
    const rec = await new Recorder().start({ env: { SHOW_AND_TELL_FAKE_SCREEN: '1' } });
    await use(rec);
    await rec.stop();
  },
});

test('pick a screen in our picker, record a clip from it, change to a window in place, and it is remembered', async ({ recorder, page, rec }) => {
  test.setTimeout(180_000);
  await recorder.button('btnSetup').click();                                   // Share screen
  const picker = page.locator('#screenPicker');
  await expect(picker).toBeVisible();
  await expect(picker.locator('[data-kind=display]')).toHaveCount(1);
  await expect(picker.locator('[data-kind=window]')).toContainText('Notes: groceries');
  expect(await picker.locator('[data-kind=display] img').evaluate((i: HTMLImageElement) => i.src.startsWith('data:image/jpeg'))).toBe(true);
  await picker.locator('[data-kind=display]').click();
  await expect(picker).toBeHidden();
  await expect(recorder.button('btnStart')).toBeVisible();                     // shared: ready to record
  await expect(page.locator('#stage')).toHaveAttribute('data-shared', '');

  await recorder.record(4);
  await recorder.send();
  await rec.waitFor((s) => s.messages.find((m) => m.kind === 'video' && m.state === 'ready'), 120_000, 'the clip to be processed');
  const md = fs.readFileSync(await rec.claimOne(), 'utf8');
  expect(md).toMatch(/Screenshot 1/);                                          // screenshots from the bridge's picture

  // change to a window: in place, no relaunch
  await page.locator('#hdScreen').click();
  await expect(picker).toBeVisible();
  await picker.locator('[data-kind=window]').click();
  await expect(page.locator('#toast')).toContainText('Sharing “Notes: groceries · Notes”');
  expect(JSON.parse((await rec.get('/api/ping')).text).relaunched || 0).toBe(0);
  // remembered as the default
  const def = JSON.parse((await rec.get('/api/screen/default')).text);
  expect(def.name).toBe('Notes: groceries · Notes');
});
