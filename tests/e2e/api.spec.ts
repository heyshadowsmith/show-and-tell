// The server's HTTP contract: what the page and Claude Code rely on. A rewrite must keep these.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './helpers/fixtures';
import http from 'node:http';
import { scratch, writePage } from './helpers/recorder';

// fetch() won't send a custom Host header; node:http will.
function rawStatus(port: number, p: string, headers: Record<string, string>, body: string) {
  return new Promise<number>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body) } }, (res) => { res.resume(); resolve(res.statusCode!); });
    req.on('error', reject); req.end(body);
  });
}

test.describe('server API', () => {
  test('ping and the initial state', async ({ rec }) => {
    const ping = JSON.parse((await rec.get('/api/ping')).text);
    expect(ping).toMatchObject({ ok: true, takes: 0 });
    expect(typeof ping.pid).toBe('number');
    const s = await rec.state();
    expect(s).toMatchObject({ messages: [], status: '', ended: false, canvas: null, hotkey: 0 });
    expect(s.points.marks).toEqual([]);
  });

  test('serves the recorder page, kit.js and vendored code', async ({ rec }) => {
    const page = await rec.get('/');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(page.text).toContain('<title>Show &amp; Tell</title>');
    const kit = await rec.get('/kit.js');
    expect(kit.status).toBe(200);
    expect(kit.headers.get('content-type')).toContain('javascript');
    for (const p of ['/vendor/board/board.js', '/vendor/tailwind/tailwind.js', '/vendor/quickdraw/index.js']) {
      expect((await rec.get(p)).status, p).toBe(200);
    }
    // nothing outside recorder/vendor
    expect((await rec.get('/vendor/%2e%2e/%2e%2e/scripts/record.py')).status).toBe(404);
  });

  test('a typed message becomes a prompt Claude can claim, once', async ({ rec }) => {
    const r = await rec.post('/api/text', { text: 'Hello there\nsecond line' });
    expect(r.status).toBe(200);
    const s = await rec.state();
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]).toMatchObject({ role: 'user', kind: 'text', state: 'ready', text: 'Hello there\nsecond line' });
    const prompts = await rec.claim();
    expect(prompts).toHaveLength(1);
    const md = fs.readFileSync(prompts[0], 'utf8');
    expect(md).toContain('# Typed message');
    expect(md).toContain('> Hello there\n> second line');
    expect(await rec.claim()).toEqual([]);  // claimed: not handed out twice
    expect((await rec.state()).messages[0].state).toBe('claimed');
  });

  test('empty text is refused', async ({ rec }) => {
    expect((await rec.post('/api/text', { text: '   ' })).status).toBe(400);
  });

  test('a reply answers the claimed messages and clears the status', async ({ rec }) => {
    await rec.post('/api/text', { text: 'hi' });
    await rec.claim();
    await rec.post('/api/status', { text: 'Thinking hard' });
    expect((await rec.state()).status).toBe('Thinking hard');
    const r = await rec.post('/api/reply', { text: 'Hello **back**' });
    expect(r.status).toBe(200);
    const s = await rec.state();
    expect(s.status).toBe('');
    expect(s.messages.map((m) => [m.role, m.state ?? null])).toEqual([['user', 'answered'], ['claude', null]]);
    expect(s.messages[1].text).toBe('Hello **back**');
    expect((await rec.post('/api/reply', { text: '' })).status).toBe(400);
  });

  test('the listener sees Claude as listening', async ({ rec }) => {
    expect((await rec.state()).claudeListening).toBe(false);
    await rec.claim();
    expect((await rec.state()).claudeListening).toBe(true);
  });

  test('/api/run needs the page header and a local Host', async ({ rec }) => {
    expect((await rec.post('/api/run', { command: 'echo hi' }, {})).status).toBe(403);
    expect(await rawStatus(rec.port, '/api/run', { 'X-Show-And-Tell': '1', Host: 'evil.example' }, '{"command":"echo hi"}')).toBe(403);  // DNS rebinding
    const ok = await rec.post('/api/run', { command: 'echo ran-$((40+2))' });
    expect(ok.status).toBe(200);
    const m = await rec.waitFor((s) => s.messages.find((x) => x.kind === 'command' && x.state === 'ready'), 15000, 'command output');
    expect(m.output).toContain('ran-42');
    const md = fs.readFileSync((await rec.claim())[0], 'utf8');
    expect(md).toContain('echo ran-$((40+2))');
    expect(md).toContain('ran-42');
  });

  test('a failing command reports its exit code', async ({ rec }) => {
    await rec.post('/api/run', { command: 'echo oops >&2; exit 3' });
    const m = await rec.waitFor((s) => s.messages.find((x) => x.kind === 'command' && x.state === 'ready'), 15000);
    expect(m.code).toBe(3);
    expect(m.output).toContain('oops');
  });

  test('saved-library and camera endpoints are guarded too', async ({ rec }) => {
    for (const p of ['/api/saved/save', '/api/saved/delete', '/api/saved/open', '/api/camera/start', '/api/camera/list']) {
      expect((await rec.post(p, {}, {})).status, p).toBe(403);
    }
  });

  test('the Canvas: a file, its folder only, and never the recorder itself', async ({ rec }) => {
    const dir = scratch();
    const f = writePage(dir, '<h1>Hi</h1><img src="pic.svg">');
    fs.writeFileSync(path.join(dir, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect((await rec.post('/api/canvas', { path: f, title: 'T' })).status).toBe(200);
    const s = await rec.state();
    expect(s.canvas).toMatchObject({ version: 1, title: 'T' });
    expect((await rec.get('/canvas/')).text).toContain('<h1>Hi</h1>');
    expect((await rec.get('/canvas/pic.svg')).status).toBe(200);
    expect((await rec.get('/canvas/../../etc/passwd')).status).toBe(404);
    expect((await rec.post('/api/canvas', { path: '/no/such/file.html' })).status).toBe(400);
    expect((await rec.post('/api/canvas', { path: `http://localhost:${rec.port}/` })).status).toBe(400);
    expect((await rec.post('/api/canvas', { path: 'http://localhost:9/app', title: 'App' })).status).toBe(200);
    expect((await rec.state()).canvas).toMatchObject({ version: 2, url: 'http://localhost:9/app' });
  });

  test('pointing: marks are validated and versioned', async ({ rec }) => {
    await rec.post('/api/point', { marks: [{ selector: '#a', label: 'this' }, { x: 40, y: 60, label: 'there' }, 'junk'] });
    const p = (await rec.state()).points;
    expect(p.version).toBe(1);
    expect(p.marks).toHaveLength(2);
    expect((await rec.post('/api/point', { marks: 'nope' })).status).toBe(400);
    await rec.post('/api/point', { marks: [] });
    expect((await rec.state()).points).toMatchObject({ version: 2, marks: [] });
  });

  test('clear empties the thread and the Canvas, and tells Claude', async ({ rec }) => {
    await rec.post('/api/text', { text: 'one' });
    await rec.claim();
    await rec.post('/api/reply', { text: 'two' });
    await rec.post('/api/canvas', { path: writePage(scratch(), '<p>x</p>') });
    expect((await rec.post('/api/clear', {})).status).toBe(200);
    const s = await rec.state();
    expect(s.messages).toEqual([]);
    expect(s.canvas).toBeNull();
    const notes = await rec.claim();
    expect(notes).toHaveLength(1);
    expect(fs.readFileSync(notes[0], 'utf8')).toContain('The user cleared the conversation');
    expect((await rec.state()).messages).toEqual([]);  // the note stays hidden
  });

  test('saved pages: save, list, open, delete', async ({ rec }) => {
    await rec.post('/api/canvas', { path: writePage(scratch(), '<p>keep me</p>'), title: 'Keeper' });
    const saved = await rec.post('/api/saved/save', { title: 'Keeper' });
    expect(saved.status).toBe(200);
    const list = JSON.parse((await rec.get('/api/saved')).text);
    const items = list.items ?? list;
    expect(items.map((i: any) => i.title)).toContain('Keeper');
    await rec.post('/api/clear', {});
    expect((await rec.post('/api/saved/open', { id: saved.json.id })).status).toBe(200);
    const s = await rec.state();
    expect(s.canvas?.title).toBe('Keeper');
    expect((await rec.get('/canvas/')).text).toContain('keep me');
    expect((await rec.post('/api/saved/delete', { id: saved.json.id })).status).toBe(200);
    const after = JSON.parse((await rec.get('/api/saved')).text);
    expect((after.items ?? after).map((i: any) => i.id)).not.toContain(saved.json.id);
  });

  test('end: the state says ended and the server goes away', async ({ rec }) => {
    await rec.post('/api/end', {});
    await expect.poll(async () => { try { return (await rec.state()).ended; } catch { return 'gone'; } }).not.toBe(false);
  });
});
