// The conversation panel: typing, Claude's replies (Markdown), run blocks, status, presence, Clear.
import fs from 'node:fs';
import { test, expect } from './helpers/fixtures';

test.describe('conversation thread', () => {
  // Most tests share the (fake) screen first; the starter chips only show once it's shared.
  test.beforeEach(async ({ recorder }, info) => {
    if (!info.title.startsWith('empty state') && !info.title.startsWith('typing works before')) await recorder.share();
  });

  test('empty state: welcome, Share screen and the composer; after sharing, the starter chips', async ({ recorder, page }) => {
    await expect(page.locator('#welcome')).toBeVisible();
    await expect(recorder.button('btnSetup')).toBeVisible();
    await expect(recorder.button('btnStart')).toBeHidden();
    await expect(page.locator('#msgInput')).toBeVisible();  // you can type before sharing a screen
    await recorder.share();
    await expect(page.locator('[data-try]').first()).toBeVisible();
    await expect(page.locator('#msgInput')).toBeVisible();
    await expect(page.locator('#btnRound')).toBeDisabled();
    await expect(recorder.button('btnSetup')).toBeHidden();
  });

  test('typing works before sharing a screen', async ({ page, rec }) => {
    await page.locator('#msgInput').fill('no screen yet');
    await page.locator('#msgInput').press('Enter');
    await expect(page.locator('#thread .msg.user .bubble').last()).toHaveText('no screen yet');
    expect(fs.readFileSync(await rec.claimOne(), 'utf8')).toContain('> no screen yet');
  });

  test('a starter chip goes straight to Claude', async ({ recorder, page, rec }) => {
    const chip = page.locator('[data-try]').first();
    const text = await chip.getAttribute('data-try');
    await chip.click();
    const p = await rec.claimOne();
    expect(fs.readFileSync(p, 'utf8')).toContain('> ' + text);
    await expect(page.locator('#welcome')).toBeHidden();
  });

  test('typing: Enter sends, Shift+Enter makes a new line, the button enables', async ({ recorder, page, rec }) => {
    const box = page.locator('#msgInput');
    await box.fill('line one');
    await expect(page.locator('#btnRound')).toBeEnabled();
    await box.press('Shift+Enter');
    await box.pressSequentially('line two');
    await box.press('Enter');
    await expect(box).toHaveValue('');
    const bubble = page.locator('#thread .msg.user .bubble').last();
    await expect(bubble).toHaveText('line one\nline two');
    const p = await rec.claimOne();
    expect(fs.readFileSync(p, 'utf8')).toContain('> line one\n> line two');
    // the round button sends too
    await box.fill('by button');
    await page.locator('#btnRound').click();
    await expect(page.locator('#thread .msg.user .bubble').last()).toHaveText('by button');
  });

  test('message states: sent, then working on it, then answered', async ({ recorder, page, rec }) => {
    await recorder.type('status please');
    const meta = page.locator('#thread .msg.user .st').last();
    await expect(meta).not.toHaveText('');
    await rec.claim();
    await expect(page.locator('#working')).toHaveAttribute('data-show', '');
    await expect(page.locator('#presenceText')).toHaveText('Working');
    rec.cli(['--status', 'Reading the sidebar code']);
    await expect(page.locator('#workingText')).toHaveText('Reading the sidebar code');
    recorder.reply('All done.');
    await expect(page.locator('#working')).not.toHaveAttribute('data-show', '');
    await expect(page.locator('#thread .msg.claude .bubble').last()).toHaveText('All done.');
  });

  test('the tab icon animates while Claude works, and stops after the reply', async ({ recorder, page, rec }) => {
    const icon = () => page.locator('link[rel="icon"]').getAttribute('href');
    const still = await icon();
    await recorder.type('animate please');
    await rec.claim();
    await expect.poll(icon, { timeout: 5000 }).not.toBe(still);
    recorder.reply('done');
    await expect.poll(icon, { timeout: 5000 }).toBe(still);
  });

  test('presence: Listening while Claude waits, otherwise busy', async ({ recorder, page, rec }) => {
    await expect(page.locator('#presenceText')).toHaveText(/Busy/);
    const l = rec.cliAsync(['--no-open']);
    await expect(page.locator('#presenceText')).toHaveText('Listening', { timeout: 8000 });
    l.proc.kill();
  });

  test('Markdown in replies: headings, emphasis, code, lists, links, tables, code blocks', async ({ recorder, page }) => {
    recorder.reply([
      '## A heading',
      'Some **bold**, *italic* and `inline code`, with a [link](https://example.com).',
      '',
      '- first',
      '- second',
      '',
      '1. one',
      '2. two',
      '',
      '| Name | Value |',
      '|---|---|',
      '| alpha | 1 |',
      '| beta | 2 |',
      '',
      '```js',
      'const x = 1 < 2;',
      '```',
      '',
      '<script>window.pwned = 1</script>',
    ].join('\n'));
    const b = page.locator('#thread .msg.claude .bubble').last();
    await expect(b.locator('h2, h3, h4').first()).toHaveText('A heading');
    await expect(b.locator('b')).toHaveText('bold');
    await expect(b.locator('i')).toHaveText('italic');
    await expect(b.locator('p code').first()).toHaveText('inline code');
    await expect(b.locator('a[href="https://example.com"]')).toHaveAttribute('target', '_blank');
    await expect(b.locator('ul li')).toHaveText(['first', 'second']);
    await expect(b.locator('ol li')).toHaveText(['one', 'two']);
    await expect(b.locator('table th')).toHaveText(['Name', 'Value']);
    await expect(b.locator('table td')).toHaveText(['alpha', '1', 'beta', '2']);
    await expect(b.locator('pre code')).toHaveText('const x = 1 < 2;');
    // raw HTML is shown as text, never run
    await expect(b).toContainText('<script>window.pwned = 1</script>');
    expect(await page.evaluate(() => (window as any).pwned)).toBeUndefined();
  });

  test('code blocks copy; a "!" block runs and its output comes back as a message', async ({ recorder, page, rec, ctx }) => {
    recorder.reply('Run this:\n\n```\n! echo from-the-run-button\n```\n\nOr copy:\n\n```\nplain text\n```');
    const blocks = page.locator('#thread .msg.claude .bubble .codeblock');
    await expect(blocks).toHaveCount(2);
    // copy
    await blocks.nth(1).locator('.copy').click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('plain text');
    // run
    const run = blocks.nth(0).locator('.copy.run');
    await expect(run).toBeVisible();
    await run.click();
    const cmd = page.locator('#thread .msg.user .bubble.cmd').last();
    await expect(cmd.locator('.line')).toHaveText('$ echo from-the-run-button');
    await expect(cmd.locator('.out')).toHaveText('from-the-run-button', { timeout: 15000 });
    const p = await rec.claimOne();
    expect(fs.readFileSync(p, 'utf8')).toContain('from-the-run-button');
  });

  test('a /cost block is answered by the page itself', async ({ recorder, page, rec }) => {
    recorder.reply('```\n/cost\n```');
    const block = page.locator('#thread .msg.claude .bubble .codeblock').last();
    const run = block.locator('.copy.run');
    await expect(run).toBeVisible();
    await run.click();
    // It runs locally (session_cost.py) and shows up like a command, without going through a shell.
    await expect(page.locator('#thread .msg.user .bubble.cmd').last().locator('.out')).not.toBeEmpty({ timeout: 20000 });
  });

  test('Clear asks "Sure?" first, then empties the thread and the Canvas', async ({ recorder, page, rec }) => {
    await recorder.type('one');
    await rec.claim();
    recorder.reply('two');
    await expect(page.locator('#thread .msg')).toHaveCount(2);
    await page.locator('#btnClear').click();
    await expect(page.locator('#clearLabel')).toHaveText('Sure?');
    await expect(page.locator('#thread .msg')).toHaveCount(2);
    await page.locator('#btnClear').click();
    await expect(page.locator('#thread .msg')).toHaveCount(0);
    await expect(page.locator('#welcome')).toBeVisible();
    await expect(page.locator('#clearLabel')).toHaveText('Clear');
    const note = await rec.claimOne();
    expect(fs.readFileSync(note, 'utf8')).toContain('cleared the conversation');
  });

  test('"Sure?" times out back to Clear', async ({ recorder, page }) => {
    await page.locator('#btnClear').click();
    await expect(page.locator('#clearLabel')).toHaveText('Sure?');
    await expect(page.locator('#clearLabel')).toHaveText('Clear', { timeout: 5000 });
  });

  test('replies arriving while the tab is hidden count as unread in the title', async ({ recorder, page }) => {
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    recorder.reply('while you were away');
    await expect(page).toHaveTitle('(1) New reply', { timeout: 8000 });
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page).toHaveTitle('Show & Tell');
  });
});
