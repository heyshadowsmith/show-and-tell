// Fixtures: every test gets its own isolated server (`rec`) and a page of the recorder open in real
// Chrome with a fake camera, a fake microphone that speaks fixtures/speech.wav on a loop, and a fake
// screen to share, with no permission prompts. Chrome also listens for DevTools on the server's CDP
// port, like the recorder's own Chrome, so element lookups and Canvas screenshots work.
import { test as base, chromium, expect, Browser, BrowserContext, Page } from '@playwright/test';
import path from 'node:path';
import { Recorder, FIXTURES } from './recorder';

type Fixtures = { rec: Recorder; browser2: Browser; ctx: BrowserContext; page: Page; recorder: RecorderPage };

export class RecorderPage {
  constructor(public page: Page, public rec: Recorder) {}
  button(id: string) { return this.page.locator(`#${id} > button`); }
  get thread() { return this.page.locator('#thread'); }
  get canvas() { return this.page.frameLocator('#canvas'); }
  async open() {
    await this.page.goto(this.rec.url);
    await expect(this.page.locator('#presence')).toBeVisible();
    return this;
  }
  /** Share the (fake) screen: step 2, ready to record. */
  async share() {
    await this.button('btnSetup').click();
    await expect(this.button('btnStart')).toBeVisible();
    return this;
  }
  async record(seconds = 2) {
    await this.button('btnStart').click();
    await expect(this.button('btnStop')).toBeVisible();
    await this.page.waitForTimeout(seconds * 1000);
  }
  async send() {
    await this.button('btnStop').click();
    await expect(this.button('btnStart')).toBeVisible({ timeout: 20000 });
  }
  async type(text: string) {
    await this.page.locator('#msgInput').fill(text);
    await this.page.locator('#msgInput').press('Enter');
  }
  /** Claude replying, through the CLI. */
  reply(markdown: string) {
    const r = this.rec.cli(['--reply', '-'], markdown);
    expect(r.code, r.stderr).toBe(0);
  }
  showCanvas(file: string, title = 'Test page') {
    const r = this.rec.cli(['--canvas', file, '--title', title]);
    expect(r.code, r.stderr).toBe(0);
  }
}

export const test = base.extend<Fixtures>({
  rec: async ({}, use) => {
    const rec = await new Recorder().start();
    await use(rec);
    await rec.stop();
  },
  browser2: async ({ rec }, use) => {
    // Several Chromes starting at once now and then fail to launch: retry that (and only that).
    const launch = async (tries = 3): Promise<Browser> => {
      try { return await chromium.launch(opts); } catch (e) { if (tries <= 1) throw e; await new Promise((r) => setTimeout(r, 1000)); return launch(tries - 1); }
    };
    const opts = {
      channel: 'chrome',
      headless: !process.env.HEADED,
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        `--use-file-for-fake-audio-capture=${path.join(FIXTURES, 'speech.wav')}`,
        '--auto-select-desktop-capture-source=Entire screen',
        '--autoplay-policy=no-user-gesture-required',
        `--remote-debugging-port=${rec.cdpPort}`,
      ],
    };
    const browser = await launch();
    await use(browser);
    await browser.close();
  },
  ctx: async ({ browser2, rec }, use) => {
    const ctx = await browser2.newContext({
      viewport: { width: 1440, height: 900 },
      permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'],
    });
    await use(ctx);
    await ctx.close();
  },
  page: async ({ ctx }, use) => {
    const page = await ctx.newPage();
    await use(page);
  },
  recorder: async ({ page, rec }, use) => {
    await use(await new RecorderPage(page, rec).open());
  },
});

export { expect };
