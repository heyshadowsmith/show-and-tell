// The Voice panel: a new user sets up ElevenLabs from the page. The key goes to the server once and is never read
// back; the server keeps it (in tests: in memory, never the real Keychain). A fake ElevenLabs stands in for the real one.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test as base, expect } from './helpers/fixtures';
import { Recorder } from './helpers/recorder';

type Fake = { url: string; keys: string[]; close: () => void };
const KEY = 'sk_test_panel_key_123456';

const test = base.extend<{ fake: Fake; rec: Recorder }>({
  fake: async ({}, use) => {
    const fake = { keys: [] as string[] } as Fake;
    const server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        fake.keys.push(String(req.headers['xi-api-key'] || ''));
        res.writeHead(200, { 'Content-Type': 'audio/pcm' });
        res.end(Buffer.alloc(12000));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    fake.close = () => server.close();
    await use(fake);
    fake.close();
  },
  rec: async ({ fake }, use) => {
    const rec = await new Recorder().start({ env: { SHOW_AND_TELL_NO_TTS: '', SHOW_AND_TELL_ELEVENLABS_URL: fake.url, ELEVENLABS_API_KEY: '' } });
    await use(rec);
    await rec.stop();
  },
});

test('set up ElevenLabs from the Voice panel: save the key and voice, test it, remove the key', async ({ recorder, page, rec, fake }) => {
  await recorder.share();
  await page.locator('#hdVoiceSettings').click();
  const panel = page.locator('#voicePanel');
  await expect(panel).toBeVisible();
  await expect(panel.locator('#vpKeySaved')).toHaveCount(0);

  await panel.locator('#vpKey').fill(KEY);
  await panel.locator('#vpVoice').fill('PanelVoice123456');
  await panel.locator('#vpModel').click();                         // a UI SDK Select: open it, pick an item
  await page.getByRole('option', { name: /Multilingual v2/ }).click();
  await expect(panel.locator('#vpModel')).toContainText('Multilingual v2');
  await panel.locator('#vpSave').click();
  await expect(panel.locator('#vpNote')).toContainText('ElevenLabs voice');
  await expect(panel.locator('#vpKeySaved')).toBeVisible();
  if (process.env.PANEL_SHOT) await panel.screenshot({ path: process.env.PANEL_SHOT });  // to look at the styling
  await expect(panel.locator('#vpKey')).toHaveValue('');           // the key doesn't stay in the page
  await expect(panel.locator('#vpNow')).toHaveText('ElevenLabs');
  await expect.poll(async () => (await rec.state() as any).voice).toBe('elevenlabs');

  // reading the settings never returns the key
  const read = await fetch(rec.url + 'api/voice-settings', { method: 'POST', headers: { 'X-Show-And-Tell': '1' }, body: '{}' });
  expect(await read.text()).not.toContain(KEY);
  expect(JSON.stringify(await rec.state())).not.toContain(KEY);

  // the switch: off speaks with the built-in voice, on goes back to ElevenLabs, the key and voice ID stay
  await panel.locator('#vpEnabled').click();
  await expect.poll(async () => (await rec.state() as any).voice).not.toBe('elevenlabs');
  await expect(panel.locator('#vpKeySaved')).toBeVisible();
  await panel.locator('#vpEnabled').click();
  await expect.poll(async () => (await rec.state() as any).voice).toBe('elevenlabs');

  await panel.locator('#vpTest').click();
  await expect(panel.locator('#vpNote')).toHaveText('That was ElevenLabs.');
  expect(fake.keys.at(-1)).toBe(KEY);

  await panel.locator('#vpRemove').click();
  await expect(panel.locator('#vpKeySaved')).toHaveCount(0);
  await expect.poll(async () => (await rec.state() as any).voice).not.toBe('elevenlabs');
});

test('the Voice panel\'s server route only answers this page', async ({ rec }) => {
  const r = await fetch(rec.url + 'api/voice-settings', { method: 'POST', body: JSON.stringify({ key: KEY }) });
  expect(r.status).toBe(403);
});

test('a bad key or voice ID is refused with a reason', async ({ rec }) => {
  const r = await fetch(rec.url + 'api/voice-settings', { method: 'POST', headers: { 'X-Show-And-Tell': '1' }, body: JSON.stringify({ key: 'no spaces allowed!' }) });
  expect(r.status).toBe(400);
  expect((await r.json()).error).toContain("doesn't look like");
});
