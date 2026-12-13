// Push, not poll: how fast hand-offs are. The page gets state over server-sent events, and the
// listener waits on the server instead of checking once a second, so both should be near-instant.
import { test, expect } from './helpers/fixtures';

test('a reply shows in the page within a few hundred ms (not up to a second)', async ({ recorder, page, rec }) => {
  await expect.poll(() => page.evaluate(() => !!document.querySelector('#presence'))).toBe(true);
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    await page.waitForTimeout(300 + Math.random() * 700);  // land anywhere inside a would-be poll cycle
    const t0 = Date.now();
    await rec.post('/api/reply', { text: `reply ${i}` });
    await expect(page.locator('#thread .msg.claude .bubble').last()).toHaveText(`reply ${i}`);
    times.push(Date.now() - t0);
  }
  console.log('reply → page (ms):', times.join(', '));
  expect(Math.max(...times)).toBeLessThan(450);
});

test('the listener hears a message within a few hundred ms', async ({ rec }) => {
  const times: number[] = [];
  for (let i = 0; i < 4; i++) {
    const l = rec.cliAsync(['--no-open']);
    await new Promise((r) => setTimeout(r, 1200 + Math.random() * 800));
    const t0 = Date.now();
    await rec.post('/api/text', { text: `hello ${i}` });
    const out = await l.done;
    times.push(Date.now() - t0);
    expect(out.stdout).toContain('prompt.md');
  }
  console.log('message → listener (ms):', times.join(', '));
  expect(Math.max(...times)).toBeLessThan(600);  // includes python start-up of nothing: the listener was already waiting
});

test('the page falls back to polling if the stream is unavailable', async ({ ctx, rec }) => {
  const page = await ctx.newPage();
  await page.route('**/api/events', (r) => r.fulfill({ status: 404, body: '' }));
  await page.goto(rec.url);
  await rec.post('/api/reply', { text: 'via polling' });
  await expect(page.locator('#thread .msg.claude .bubble').last()).toHaveText('via polling', { timeout: 4000 });
});

test('reply first: an interim reply shows at once and keeps Claude working', async ({ recorder, page, rec }) => {
  await recorder.share();
  await recorder.type('make a board');
  await rec.claim();
  rec.cli(['--status', 'Writing the board']);
  expect(rec.cli(['--reply', 'On it: three options coming.', '--interim']).code).toBe(0);
  await expect(page.locator('#thread .msg.claude .bubble').last()).toHaveText('On it: three options coming.');
  await expect(page.locator('#working')).toHaveAttribute('data-show', '');
  await expect(page.locator('#workingText')).toHaveText('Writing the board');
  expect((await rec.state()).messages.find((m) => m.role === 'user')!.state).toBe('claimed');
  recorder.reply('Done.');
  await expect(page.locator('#working')).not.toHaveAttribute('data-show', '');
  expect((await rec.state()).messages.find((m) => m.role === 'user')!.state).toBe('answered');
});

test('instant skeleton: the stage shows Claude is on it, with your words, until something new lands', async ({ recorder, page, rec }) => {
  await recorder.share();
  await recorder.type('make me a pricing page with three tiers');
  const t0 = Date.now();
  await rec.claim();
  await expect(page.locator('#stageThinking')).toBeVisible();
  const ms = Date.now() - t0;
  console.log('claimed → thinking view (ms):', ms);
  expect(ms).toBeLessThan(500);
  // one loader across the top, your words being read, the status; no boxes promising a shape
  await expect(page.locator('#stageThinking .st-shimmer')).toHaveCount(1);
  await expect(page.locator('#stageThinking .st-read')).toHaveText(['make', 'me', 'a', 'pricing', 'page', 'with', 'three', 'tiers']);
  await expect(page.locator('#stageThinking .st-skel')).toHaveCount(0);
  await expect(page.locator('#stageThinking .st-status')).toContainText('thinking it through');
  rec.cli(['--status', 'Sketching three tiers']);
  await expect(page.locator('#stageThinking .st-status')).toContainText('Sketching three tiers');
  // a clean swap, not an overlay: the starter page is gone meanwhile
  await expect(page.locator('#canvasEmpty')).toBeHidden();
  const { scratch, writePage } = await import('./helpers/recorder');
  recorder.showCanvas(writePage(scratch(), 'root = Board("Here it is", "", [])\n', 'b.oui'), 'Board');
  await expect(page.locator('#openuiCanvas h1')).toHaveText('Here it is');
  await expect(page.locator('#stageThinking')).toHaveCount(0);
  // with a page on the Canvas, the next message only gets the line across the top
  await recorder.type('now make it blue');
  await rec.claim();
  await expect(page.locator('#stageThinking .st-shimmer')).toHaveCount(1);
  await expect(page.locator('#stageThinking .st-read')).toHaveCount(0);
});

test('read while you talk: a draft of the clip reaches the listener before Send', async ({ recorder, page, rec }) => {
  test.setTimeout(120_000);
  await recorder.share();
  const l = rec.cliAsync(['--no-open']);
  const t0 = Date.now();
  await recorder.button('btnStart').click();
  const out = await l.done;  // returns with the draft while still recording
  const draftAt = Date.now() - t0;
  const draft = out.stdout.trim();
  expect(draft).toMatch(/draft\.md$/);
  const fs = await import('node:fs');
  const md = fs.readFileSync(draft, 'utf8');
  expect(md).toContain('# Draft: the user is still recording');
  expect(md.toLowerCase()).toMatch(/save|button/);
  await expect(recorder.button('btnStop')).toBeVisible();  // still recording
  console.log('draft reached the listener after (ms):', draftAt);
  await page.waitForTimeout(1500);
  await recorder.send();
  const final = await rec.claimOne(90_000);
  expect(final).toMatch(/prompt\.md$/);
  expect(await rec.cliAsync(['--no-open', '--no-drafts']).proc.kill()).toBeTruthy();  // the opt-out flag parses
});

test('a new line of an OpenUI page is on screen within ~150 ms (pushed, not polled)', async ({ recorder, page }) => {
  await recorder.share();
  const { scratch, writePage } = await import('./helpers/recorder');
  const fs = await import('node:fs');
  const f = writePage(scratch(), 'root = Board("Push", "", [a, b, c, d, e])\n', 'p.oui');
  recorder.showCanvas(f, 'Push');
  await expect(page.locator('#openuiCanvas h1')).toHaveText('Push');
  await page.waitForTimeout(1500);
  const times: number[] = [];
  for (const id of ['a', 'b', 'c', 'd', 'e']) {
    await page.waitForTimeout(150 + Math.random() * 300);
    const t0 = Date.now();
    fs.appendFileSync(f, `${id} = Text("line ${id}")\n`);
    await expect(page.getByText(`line ${id}`)).toBeVisible();
    times.push(Date.now() - t0);
  }
  console.log('line → screen (ms):', times.join(', '));
  expect(Math.max(...times)).toBeLessThan(250);
});

test('a streamed HTML page gets its text pushed too', async ({ recorder }) => {
  await recorder.share();
  const { scratch, writePage } = await import('./helpers/recorder');
  const fs = await import('node:fs');
  const f = writePage(scratch(), '<!DOCTYPE html><html><head><script src="/vendor/board/board.js"></script></head><body>\n<h1>Start</h1>\n', 'h.html');
  recorder.showCanvas(f, 'Html');
  await expect(recorder.canvas.locator('h1')).toHaveText('Start');
  fs.appendFileSync(f, '<p id="n">pushed</p>\n</body></html>\n');
  await expect(recorder.canvas.locator('#n')).toHaveText('pushed', { timeout: 2000 });
});

test('I know what is on: each prompt says what the user\'s setup was', async ({ recorder, page, rec }) => {
  await recorder.share();
  const { scratch, writePage } = await import('./helpers/recorder');
  recorder.showCanvas(writePage(scratch(), 'root = Board("Pricing", "", [])\n', 'p.oui'), 'Pricing');
  await expect(page.locator('#openuiCanvas h1')).toHaveText('Pricing');
  await page.locator('#hdFull').click();
  await expect(page.locator('body')).toHaveAttribute('data-focus', '');
  await page.waitForTimeout(400);
  await rec.post('/api/text', { text: 'how do I leave this?' });
  const md = (await import('node:fs')).readFileSync(await rec.claimOne(), 'utf8');
  expect(md).toContain('Their setup when this was sent:');
  expect(md).toContain('screen shared');
  expect(md).toContain('focus mode');
  expect(md).toContain('Canvas: “Pricing”');
  expect(md).toContain('camera off');
});
