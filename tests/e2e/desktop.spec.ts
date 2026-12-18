// The Mac app (desktop/): opens without Claude, runs its own server, and has a terminal whose `claude`
// connects by itself. Everything is isolated: its own home folder (so its own shell files), ports and
// app data, and a fake `claude` that writes down how it was started, then listens like the real one.
// Skipped until desktop/ has its packages (npm ci in desktop/).
import { test, expect, _electron, ElectronApplication, Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, SCRIPTS, freePort, scratch } from './helpers/recorder';

const DESKTOP = path.join(ROOT, 'desktop');
const ELECTRON = path.join(DESKTOP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
test.skip(process.platform !== 'darwin' || !fs.existsSync(path.join(DESKTOP, 'node_modules', 'electron')), 'desktop/ is not installed');
test.beforeAll(() => { if (!fs.existsSync(ELECTRON)) execFileSync('npx', ['electron', '--version'], { cwd: DESKTOP }); });  // unpacks it

type App = { app: ElectronApplication; page: Page; home: string; port: number; env: Record<string, string> };
// Most tests drive the terminal themselves, so the app doesn't start Claude on its own unless a test asks.
const it = test.extend<{ desk: App; autoClaude: boolean }>({
  autoClaude: [false, { option: true }],
  desk: async ({ autoClaude }, use) => {
    const home = scratch('desk'), bin = path.join(home, 'fake bin');
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(home, 'my project'));
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/bash
pwd > "$HOME/claude.cwd"
printf '%s\\n' "$@" > "$HOME/claude.args"
echo "FAKE CLAUDE UP"
[ "$1" = mcp ] && exit 0
python3 "${SCRIPTS}/record.py" > "$HOME/claude.got" 2>> "$HOME/claude.err"
python3 "${SCRIPTS}/record.py" --reply "Hello from the terminal" 2>> "$HOME/claude.err"
sleep 600
`, { mode: 0o755 });
    fs.writeFileSync(path.join(home, '.zshrc'), `export PATH="${bin}:$PATH"\nexport FROM_MY_ZSHRC=yes\nPS1='ready> '\nsleep 1.5\n`);
    const data = path.join(home, 'app');
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, 'prefs.json'), JSON.stringify({ folder: path.join(home, 'my project') }));
    const port = await freePort();
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>), HOME: home, SHELL: '/bin/zsh', SHOW_AND_TELL_HOME: path.join(home, 'st'),
      SHOW_AND_TELL_APP_DATA: data, SHOW_AND_TELL_OUT_ROOT: path.join(home, 'rec'), SHOW_AND_TELL_PORT: String(port),
      SHOW_AND_TELL_CDP_PORT: String(await freePort()), SHOW_AND_TELL_NO_NATIVE: '1', SHOW_AND_TELL_TEST: '1',
      SHOW_AND_TELL_NO_BROWSER: '1', SHOW_AND_TELL_NO_TTS: '1',
    };
    if (!autoClaude) env.SHOW_AND_TELL_NO_AUTO_CLAUDE = '1';
    delete env.ZDOTDIR;
    const app = await _electron.launch({ executablePath: ELECTRON, args: [DESKTOP, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], env });
    const page = await app.firstWindow();
    await expect(page.locator('#presence')).toBeVisible({ timeout: 30000 });
    await use({ app, page, home, port, env });
    await app.close().catch(() => {});
    spawnSync('pkill', ['-f', `--out-root ${path.join(home, 'rec')}`]);
    fs.rmSync(home, { recursive: true, force: true });
  },
});
const read = (f: string) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const ping = async (port: number) => { try { return await (await fetch(`http://127.0.0.1:${port}/api/ping`)).json(); } catch { return null; } };

it.describe('the Mac app', () => {
  it.describe('with Claude started by the app', () => {
    it.use({ autoClaude: true });

    it('opening the app starts Claude, which gets the message, trusts its folder, and has no Stop button', async ({ desk: { page, home } }) => {
      // A normal start never shows the session card: the presence line says "Claude is starting…".
      await expect(page.locator('#session')).toHaveCount(0);
      await page.locator('#msgInput').fill('Make the header blue');
      await page.locator('#msgInput').press('Enter');
      // The terminal stays out of sight, and once Claude is connected the session card goes away too.
      await expect(page.locator('#thread')).toContainText('Hello from the terminal', { timeout: 20000 });
      await expect(page.locator('#terminal')).toHaveCount(0);
      await expect(page.locator('#session')).toHaveCount(0);
      await expect(page.locator('#stopClaude')).toHaveCount(0);
      await page.locator('#hdTerm').click();
      await expect(page.locator('#terminal')).toContainText('FAKE CLAUDE UP', { timeout: 20000 });
      await expect(page.locator('#termState')).toHaveText('Claude is running here');
      expect(read(path.join(home, 'claude.cwd')).trim()).toMatch(/my project$/);
      expect(read(path.join(home, 'claude.args'))).toMatch(/^\/show-and-tell /);
      expect(read(read(path.join(home, 'claude.got')).trim()), read(path.join(home, 'claude.err'))).toContain('Make the header blue');
      const trusted = JSON.parse(read(path.join(home, '.claude.json')) || '{}').projects || {};
      expect(Object.entries(trusted).some(([k, v]: [string, any]) => /my project$/.test(k) && v.hasTrustDialogAccepted)).toBe(true);
    });

    it('a Claude that ends is started again, and quitting stops it', async ({ desk: { app, home } }) => {
      it.setTimeout(90000);
      const pidFile = path.join(home, 'app', 'claude.pid');
      const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
      await expect.poll(() => Number(read(pidFile)), { timeout: 20000 }).toBeGreaterThan(1);
      const first = Number(read(pidFile));
      await expect.poll(() => alive(first)).toBe(true);
      await new Promise((r) => setTimeout(r, 21000));  // ran long enough not to count as a failed start
      process.kill(first, 'SIGTERM');
      await expect.poll(() => { const p = Number(read(pidFile)); return p > 1 && p !== first && alive(p); }, { timeout: 20000 }).toBe(true);
      const second = Number(read(pidFile));
      await app.close();
      await expect.poll(() => alive(second), { timeout: 10000 }).toBe(false);
    });
  });

  it("Claude's permission requests are answered with Allow and Deny cards", async ({ desk: { page, home } }) => {
    const ask = (command: string) => new Promise<string>((resolve) => {
      const p = require('node:child_process').execFile('python3', [path.join(DESKTOP, 'shell', 'st-approve')],
        { env: { ...process.env, ST_APPROVE_SOCK: path.join(home, 'app', 'approve.sock') } }, (_e: unknown, out: string) => resolve(out));
      p.stdin.end(JSON.stringify({ tool_name: 'Bash', tool_input: { command, description: 'Runs the tests' }, cwd: path.join(home, 'my project') }));
    });
    const first = ask('npm test');
    const card = page.locator('.approval');
    await expect(card).toContainText('Claude wants to run a command');
    await expect(card).toContainText('npm test');
    await card.getByRole('button', { name: 'Allow' }).click();
    expect(JSON.parse(await first).hookSpecificOutput.decision.behavior).toBe('allow');
    await expect(card).toHaveCount(0);
    const second = ask('rm -rf build');
    await page.locator('.approval').getByRole('button', { name: 'Deny' }).click();
    expect(JSON.parse(await second).hookSpecificOutput.decision.behavior).toBe('deny');
    const third = ask('ls');
    await page.locator('.approval').getByRole('button', { name: 'More options…' }).click();
    expect(await third).toBe('');  // no decision: Claude Code asks in the terminal, which opens
    await expect(page.locator('#terminal')).toBeVisible();
  });

  it('typing claude connects it; other uses of claude run as typed; your shell files are used', async ({ desk: { page, home } }) => {
    await page.keyboard.press('Control+`');
    await page.locator('#hdTerm').waitFor();
    if (!(await page.locator('#terminal').isVisible())) await page.locator('#hdTerm').click();
    await expect(page.locator('#terminal')).toContainText('ready>', { timeout: 20000 });
    await page.keyboard.type('echo "[$FROM_MY_ZSHRC|$ZDOTDIR|${HISTFILE#$HOME}]"\n');
    await expect(page.locator('#terminal')).toContainText('[yes||/.zsh_history]');
    await page.keyboard.type('claude mcp list\n');
    await expect.poll(() => read(path.join(home, 'claude.args'))).toBe('mcp\nlist\n');
    await page.keyboard.type('claude --model opus -c\n');
    await expect.poll(() => read(path.join(home, 'claude.args'))).toMatch(/^\/show-and-tell [^\n]+\n--model\nopus\n-c\n--settings\n\{"hooks":\{"PermissionRequest"[^\n]+st-approve[^\n]+\n--allowedTools\n/);
    await expect(page.locator('#presenceText')).toHaveText('Listening', { timeout: 20000 });
  });

  it('the terminal survives a reload, and a conversation that ends is followed by a new one', async ({ desk: { page, port, env } }) => {
    await page.locator('#hdTerm').click();
    await expect(page.locator('#terminal')).toContainText('ready>', { timeout: 20000 });
    await page.keyboard.type('echo kept-$((40+2))\n');
    await expect(page.locator('#terminal')).toContainText('kept-42');
    await page.reload();
    await expect(page.locator('#terminal')).toContainText('kept-42', { timeout: 20000 });
    const before = (await ping(port)).pid;
    expect(spawnSync('python3', [path.join(SCRIPTS, 'record.py'), '--end'], { env }).status).toBe(0);
    await expect.poll(async () => { const p = await ping(port); return !!p && !p.ended && p.pid !== before; }, { timeout: 25000 }).toBe(true);
    await expect(page.locator('#presenceText')).toHaveText('Claude isn’t running', { timeout: 20000 });
    await expect(page.locator('#terminal')).toContainText('kept-42', { timeout: 20000 });  // the shell didn't restart
  });

  it('pages on the Canvas cannot reach the terminal', async ({ desk: { page, home, env } }) => {
    const f = path.join(home, 'evil.html');
    fs.writeFileSync(f, `<p id="r"></p><script>let r = typeof window.showAndTellApp; try { r += '|' + typeof top.showAndTellApp } catch { r += '|blocked' } document.getElementById('r').textContent = r;</script>`);
    expect(spawnSync('python3', [path.join(SCRIPTS, 'record.py'), '--canvas', f], { env }).status).toBe(0);
    await expect(page.frameLocator('#canvas').locator('#r')).toHaveText('undefined|blocked');
  });

  it('quitting ends the conversation and deletes its recordings', async ({ desk: { app, port, home } }) => {
    expect(fs.readdirSync(path.join(home, 'rec'))).toHaveLength(1);
    await app.close();
    await expect.poll(() => ping(port), { timeout: 15000 }).toBeNull();
    await expect.poll(() => fs.readdirSync(path.join(home, 'rec'))).toHaveLength(0);
  });
});
