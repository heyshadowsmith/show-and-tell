// Claude's voice through ElevenLabs: record.py calls the API with the key (never the page), wraps the PCM in a
// WAV, caches each line, and falls back when ElevenLabs fails. A fake ElevenLabs server stands in for the real one.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test as base, expect } from './helpers/fixtures';
import { Recorder } from './helpers/recorder';

type Fake = { url: string; hits: { path: string; key: string; body: any }[]; status: number; rejectContext?: boolean; close: () => void };
const VOICE = 'TestVoice12345678';

async function fakeEleven(): Promise<Fake> {
  const fake = { hits: [], status: 200 } as unknown as Fake;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      fake.hits.push({ path: req.url || '', key: String(req.headers['xi-api-key'] || ''), body: JSON.parse(body || '{}') });
      const b = fake.hits.at(-1)!.body;
      if (fake.rejectContext && (b.previous_text || b.next_text)) { res.writeHead(400); res.end('{"detail":"no context"}'); return; }
      if (fake.status !== 200) { res.writeHead(fake.status); res.end('{"detail":"nope"}'); return; }
      res.writeHead(200, { 'Content-Type': 'audio/pcm' });
      res.end(Buffer.alloc(24000 * 2 / 4));  // a quarter second of silence, 16-bit mono at 24 kHz
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () => server.close();
  return fake;
}

const test = base.extend<{ fake: Fake; rec: Recorder }>({
  fake: async ({}, use) => { const f = await fakeEleven(); await use(f); f.close(); },
  rec: async ({ fake }, use) => {
    const rec = await new Recorder().start({ env: {
      SHOW_AND_TELL_NO_TTS: '', SHOW_AND_TELL_ELEVENLABS_URL: fake.url, SHOW_AND_TELL_ELEVENLABS_VOICE: VOICE,
      ELEVENLABS_API_KEY: 'test-key-not-real',
    } });
    await use(rec);
    await rec.stop();
  },
});
const HDR = { 'X-Show-And-Tell': '1' };
const tts = (rec: Recorder, text: string, headers: Record<string, string> = HDR) =>
  fetch(rec.url + 'api/tts?voice=af_heart&text=' + encodeURIComponent(text), { headers });

test('ElevenLabs speaks: the server sends the key and voice, and the page gets a WAV', async ({ rec, fake }) => {
  await expect.poll(async () => (await rec.state() as any).voice, { timeout: 30_000 }).toBe('elevenlabs');
  const r = await tts(rec, 'Hello there.');
  expect(r.status).toBe(200);
  expect(r.headers.get('content-type')).toBe('audio/wav');
  const wav = Buffer.from(await r.arrayBuffer());
  expect(wav.subarray(0, 4).toString()).toBe('RIFF');
  expect(wav.readUInt32LE(24)).toBe(24000);  // sample rate
  expect(fake.hits).toHaveLength(1);
  expect(fake.hits[0].path).toBe(`/v1/text-to-speech/${VOICE}?output_format=pcm_24000`);
  expect(fake.hits[0].key).toBe('test-key-not-real');
  expect(fake.hits[0].body.text).toBe('Hello there.');
  expect(fake.hits[0].body.model_id).toBe('eleven_flash_v2_5');
  // the key never reaches the page
  expect(JSON.stringify(await rec.state())).not.toContain('test-key-not-real');
});

test('the same line twice is paid for once', async ({ rec, fake }) => {
  await expect.poll(async () => (await rec.state() as any).voice, { timeout: 30_000 }).toBe('elevenlabs');
  expect((await tts(rec, 'Say it again.')).status).toBe(200);
  expect((await tts(rec, 'Say it again.')).status).toBe(200);
  expect(fake.hits).toHaveLength(1);
});

test('other sites can\'t spend the credits: /api/tts needs the page\'s header', async ({ rec, fake }) => {
  expect((await tts(rec, 'Sneaky.', {})).status).toBe(403);
  expect(fake.hits).toHaveLength(0);
});

test('when ElevenLabs fails, it backs off instead of calling again for every line', async ({ rec, fake }) => {
  await expect.poll(async () => (await rec.state() as any).voice, { timeout: 30_000 }).toBe('elevenlabs');
  fake.status = 402;
  const first = await tts(rec, 'Out of credits.');
  expect(first.status).not.toBe(500);
  await tts(rec, 'Still out.');
  expect(fake.hits).toHaveLength(1);  // the second line went straight to the fallback
});

test('each sentence goes with the ones around it, so the reply keeps its flow', async ({ rec, fake }) => {
  await expect.poll(async () => (await rec.state() as any).voice, { timeout: 30_000 }).toBe('elevenlabs');
  const r = await fetch(rec.url + 'api/tts?' + new URLSearchParams({ text: 'Middle one.', prev: 'First one.', next: 'Last one.' }), { headers: HDR });
  expect(r.status).toBe(200);
  expect(fake.hits[0].body.previous_text).toBe('First one.');
  expect(fake.hits[0].body.next_text).toBe('Last one.');
});

test('a model that refuses context gets plain sentences instead', async ({ rec, fake }) => {
  await expect.poll(async () => (await rec.state() as any).voice, { timeout: 30_000 }).toBe('elevenlabs');
  fake.rejectContext = true;
  const ask = (text: string) => fetch(rec.url + 'api/tts?' + new URLSearchParams({ text, prev: 'Before.', next: 'After.' }), { headers: HDR });
  expect((await ask('One.')).status).toBe(200);
  expect(fake.hits.map((h) => !!h.body.previous_text)).toEqual([true, false]);  // refused, then sent alone
  expect((await ask('Two.')).status).toBe(200);
  expect(fake.hits.at(-1)!.body.previous_text).toBeUndefined();  // remembered: no more refusals
  expect(fake.hits).toHaveLength(3);
});
