// Developing the Vue app: with SHOW_AND_TELL_UI=dev the recorder loads the app from Vite's dev server,
// and an edit is swapped in place by hot reload, so the screen share (and everything else) survives.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, ChildProcess } from 'node:child_process';
import { test as base, expect } from './helpers/fixtures';
import { Recorder, ROOT, freePort } from './helpers/recorder';

let vite: ChildProcess | null = null, vitePort = 0;
const test = base.extend<{ rec: Recorder }>({
  rec: async ({}, use) => {
    const rec = await new Recorder().start({ env: { SHOW_AND_TELL_UI: 'dev', SHOW_AND_TELL_VITE: `http://localhost:${vitePort}` } });
    await use(rec);
    await rec.stop();
  },
});
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  vitePort = await freePort();
  vite = spawn('npx', ['vite', '--config', 'recorder/app/vite.config.mts', '--port', String(vitePort), '--strictPort'], { cwd: ROOT, stdio: 'pipe' });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://localhost:${vitePort}/@vite/client`)).ok) return; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('vite did not start');
});
test.afterAll(() => { vite?.kill(); });

test('an edit hot-reloads in place: no reload, the share keeps going', async ({ recorder, page }) => {
  const F = path.join(ROOT, 'recorder/app/src/components/Thread.vue');
  await recorder.share();
  expect(await page.locator(`script[src*=":${vitePort}/"]`).count()).toBeGreaterThan(0);
  await page.evaluate(() => { (window as any).__same = 1; });
  const orig = fs.readFileSync(F, 'utf8');
  try {
    fs.writeFileSync(F, orig.replace('Your conversation lands here', 'Your conversation lands right here'));
    await expect(page.locator('#welcome h3')).toHaveText('Your conversation lands right here', { timeout: 15_000 });
    expect(await page.evaluate(() => (window as any).__same)).toBe(1);
    await expect(recorder.button('btnStart')).toBeVisible();
  } finally { fs.writeFileSync(F, orig); }
});
