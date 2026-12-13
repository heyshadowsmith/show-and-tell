// UI SDK's agent bridge: Claude reads and operates the recorder's components by name, through their own
// APIs (record.py --ui snapshot / act, over the recorder Chrome's DevTools).
import { test, expect } from './helpers/fixtures';
import { UI } from './helpers/recorder';

test('record.py --ui snapshot lists the components; --ui act presses one and opens the camera source menu', async ({ recorder, page, rec }) => {
  await recorder.share();
  const snap = rec.cli(['--ui', 'snapshot']);
  expect(snap.code, snap.stderr).toBe(0);
  const comps = JSON.parse(snap.stdout) as { component: string; label?: string; actions: string[] }[];
  expect(comps.map((c) => c.label)).toEqual(expect.arrayContaining(['Record', 'Change screen', 'Camera', 'Read replies aloud', 'Record a demo', 'Clear the conversation']));

  const press = rec.cli(['--ui', 'act', '[{"ref": "Read replies aloud", "action": "press"}]']);
  expect(JSON.parse(press.stdout).ok, press.stdout).toBe(true);
  await expect(page.locator('#hdVoice')).toHaveAttribute('aria-pressed', 'true');

  await page.locator('#hdCam').click();
  await expect(page.locator('#camTile')).toHaveAttribute('data-on', '');
  const open = rec.cli(['--ui', 'act', '[{"ref": "Switch camera", "action": "setOpen", "args": [true]}]']);
  expect(JSON.parse(open.stdout).ok, open.stdout).toBe(true);
  await expect(page.locator('#camMenu')).toBeVisible();
  const menu = (JSON.parse(rec.cli(['--ui', 'snapshot']).stdout) as any[]).find((c) => c.label === 'Switch camera');
  expect(menu.open).toBe(true);
  rec.cli(['--ui', 'act', '[{"ref": "Switch camera", "action": "setOpen", "args": [false]}]']);
  await expect(page.locator('#camMenu')).toBeHidden();

  const bad = rec.cli(['--ui', 'act', '[{"ref": "No such thing", "action": "press"}]']);
  expect(JSON.parse(bad.stdout).ok).toBe(false);  // says what's there instead
  expect(bad.stdout).toContain('Its labels');
});

test('show me where: --ui show rings a control with a note, opening the menu that holds it', async ({ recorder, page, rec }) => {
  await recorder.share();
  const r = rec.cli(['--ui', 'show', 'Record', 'Press this to record a clip']);
  expect(r.code, r.stderr).toBe(0);
  const ring = page.locator('#spotlight');
  await expect(ring).toBeVisible();
  await expect(ring).toContainText('Press this to record a clip');
  const item = (await page.locator('#btnStart > button').boundingBox())!, box = (await ring.boundingBox())!;
  expect(Math.abs(box.x + 6 - item.x)).toBeLessThan(3);                      // around it
  expect(Math.abs(box.width - 12 - item.width)).toBeLessThan(3);

  // inside a menu: the camera source list opens for it
  await page.locator('#hdCam').click();
  await expect(page.locator('#camTile')).toHaveAttribute('data-on', '');
  rec.cli(['--ui', 'show', 'fake_device_0', 'Your camera']);
  await expect(page.locator('#camMenu')).toBeVisible();
  await expect(ring).toContainText('Your camera');
});

test('two-way Canvas: controls drive the Sample, the bridge reads and sets them, prompts carry them, Send sends them', async ({ recorder, page, rec }) => {
  await recorder.share();
  const { scratch, writePage } = await import('./helpers/recorder');
  recorder.showCanvas(writePage(scratch(), [
    'root = Board("Tune", "", [Slider("Corner radius", 12, 0, 32, 1, "px"), Switch("Shadow", true), Choice("Case", ["Normal", "Caps"], "Normal"), Sample("Go", {borderRadius: "Corner radius", boxShadow: "Shadow", textTransform: "Case"}), SendValues("Use these")])',
  ].join('\n') + '\n', 'k.oui'), 'Tune');
  const sample = page.locator('#knobSample');
  await expect(sample).toHaveCSS('border-radius', '12px');

  // the user: keyboard on the slider, click the switch and a choice
  await page.getByRole('slider', { name: 'Corner radius' }).focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await expect(sample).toHaveCSS('border-radius', '16px');
  await page.getByRole('switch', { name: 'Shadow' }).click();
  await expect(sample).toHaveCSS('box-shadow', 'none');
  await page.getByRole('radio', { name: 'Caps' }).click();
  await expect(sample).toHaveCSS('text-transform', 'uppercase');

  // Claude: reads them, and sets one
  const snap = JSON.parse(rec.cli(['--ui', 'snapshot']).stdout) as any[];
  expect(snap.find((c) => c.label === 'Corner radius').value).toEqual([16]);
  expect(snap.find((c) => c.label === 'Shadow').checked).toBe(false);
  rec.cli(['--ui', 'act', '[{"ref": "Corner radius", "action": "setValue", "args": [[28]]}]']);
  await expect(sample).toHaveCSS('border-radius', '28px');
  await expect(page.locator('[data-knob="Corner radius"]')).toHaveText('28 px');

  // a message carries the values; Send sends them
  await page.waitForTimeout(400);
  await rec.post('/api/text', { text: 'what do you think?' });
  expect((await import('node:fs')).readFileSync(await rec.claimOne(), 'utf8')).toContain('Canvas controls: Corner radius 28 px, Shadow off, Case Caps');
  await page.getByRole('button', { name: 'Use these' }).click();
  expect((await import('node:fs')).readFileSync(await rec.claimOne(), 'utf8')).toContain('Use these: Corner radius 28 px, Shadow off, Case Caps');
});
