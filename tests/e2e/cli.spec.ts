// record.py as Claude Code uses it: the listener, replies, status, Canvas, pointing, saving, ending.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './helpers/fixtures';
import { scratch, writePage } from './helpers/recorder';

test.describe('record.py CLI', () => {
  test('the listener prints the prompt paths when a message arrives', async ({ rec }) => {
    const l = rec.cliAsync(['--no-open']);
    await new Promise((r) => setTimeout(r, 1500));
    await rec.post('/api/text', { text: 'first' });
    const out = await l.done;
    expect(out.code).toBe(0);
    const paths = out.stdout.trim().split('\n');
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatch(/msg-\d+\/prompt\.md$/);
    expect(fs.readFileSync(paths[0], 'utf8')).toContain('> first');
  });

  test('several waiting messages come out together, oldest first', async ({ rec }) => {
    await rec.post('/api/text', { text: 'a' });
    await rec.post('/api/text', { text: 'b' });
    const out = await rec.cliAsync(['--no-open']).done;
    const paths = out.stdout.trim().split('\n');
    expect(paths.map((p) => fs.readFileSync(p, 'utf8').trim().split('\n').pop())).toEqual(['> a', '> b']);
  });

  test('the listener exits with code 2 when the conversation ends', async ({ rec }) => {
    const l = rec.cliAsync(['--no-open']);
    await new Promise((r) => setTimeout(r, 1500));
    await rec.post('/api/end', {});
    expect((await l.done).code).toBe(2);
  });

  test('--reply (from stdin and as an argument) and --status', async ({ rec }) => {
    expect(rec.cli(['--status', 'Editing the sidebar']).code).toBe(0);
    expect((await rec.state()).status).toBe('Editing the sidebar');
    expect(rec.cli(['--reply', '-'], 'From **stdin**\n\n- a\n- b').code).toBe(0);
    expect(rec.cli(['--reply', 'As an argument']).code).toBe(0);
    const s = await rec.state();
    expect(s.messages.map((m) => m.text)).toEqual(['From **stdin**\n\n- a\n- b', 'As an argument']);
    expect(s.status).toBe('');
  });

  test('--canvas shows a file with a title; a bad path fails', async ({ rec }) => {
    const f = writePage(scratch(), '<h1>Options</h1>');
    expect(rec.cli(['--canvas', f, '--title', 'Logo options']).code).toBe(0);
    expect((await rec.state()).canvas).toMatchObject({ title: 'Logo options', version: 1 });
    const bad = rec.cli(['--canvas', '/nope/missing.html']);
    expect(bad.code).not.toBe(0);
    expect(bad.stderr).toContain('Not shown');
  });

  test('--point draws marks and "[]" clears them; bad JSON fails', async ({ rec }) => {
    expect(rec.cli(['--point', '[{"x": 30, "y": 55, "label": "the sidebar"}]']).code).toBe(0);
    expect((await rec.state()).points.marks).toHaveLength(1);
    expect(rec.cli(['--point', '[]']).code).toBe(0);
    expect((await rec.state()).points.marks).toHaveLength(0);
    expect(rec.cli(['--point', '{oops']).code).not.toBe(0);
  });

  test('--save FILE keeps a page in this home folder only', async ({ rec }) => {
    const f = writePage(scratch(), '<p>saved</p>');
    const r = rec.cli(['--save', f, '--title', 'Kept page']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('Saved: Kept page');
    const dirs = fs.readdirSync(path.join(rec.home, 'saved'));
    expect(dirs).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(rec.home, 'saved', dirs[0], 'meta.json'), 'utf8')).title).toBe('Kept page');
  });

  test('--save with no file keeps what is on the Canvas', async ({ rec }) => {
    expect(rec.cli(['--save']).code).not.toBe(0);  // nothing on the Canvas yet
    rec.cli(['--canvas', writePage(scratch(), '<p>now</p>'), '--title', 'Now showing']);
    const r = rec.cli(['--save', '--title', 'From the Canvas']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('Saved: From the Canvas');
  });

  test('--end ends the conversation and deletes its recordings', async ({ rec }) => {
    await rec.post('/api/text', { text: 'something to delete' });
    const dir = rec.sessionDir();
    expect(fs.existsSync(dir)).toBe(true);
    expect(rec.cli(['--end']).code).toBe(0);
    await expect.poll(() => fs.existsSync(dir), { timeout: 10000 }).toBe(false);
    expect(rec.cli(['--reply', 'too late']).code).not.toBe(0);  // "No conversation is open."
  });
});
