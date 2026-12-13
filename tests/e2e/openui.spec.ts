// The generative Canvas (Vue app only): Claude writes OpenUI Lang to a .oui file and it renders
// natively in the stage, streaming as each statement lands, with the Show & Tell component library.
import fs from 'node:fs';
import { test, expect } from './helpers/fixtures';
import { scratch, writePage } from './helpers/recorder';

const BOARD = [
  'root = Board("Three hero directions", "Same message, three moods.", [grid, rec])',
  'grid = Grid(3, [a, b, c])',
  'a = Option("A", "Bold statement", "Big type, one idea", [ta, pa], "Hero A: bold")',
  'ta = Text("Stop typing. Start showing.", "strong")',
  'pa = ProsCons("Memorable", "Shows nothing of the product")',
  'b = Option("B", "Product in action", "The demo is the hero", [wb], "Hero B: product")',
  'wb = Window("Show & Tell", "1fr", [paneb], "0:07")',
  'paneb = Pane("Canvas", [Lines(3), Block("Make this bigger", "selected", 40), Ring(10, 40, 70, 30)], "none", "canvas")',
  'c = Option("C", "Warm and human", "Like a friend", [List(["Serif type", "A voice clip"])], "Hero C: warm")',
  'rec = Recommendation("B, with A\'s headline above it.", "Hero: B", "Go with B")',
];

test.describe('OpenUI Canvas', () => {
  test.beforeEach(async ({ recorder }) => { await recorder.share(); });

  test('renders natively in the stage (no frame), with the library\'s parts', async ({ recorder, page }) => {
    recorder.showCanvas(writePage(scratch(), BOARD.join('\n') + '\n', 'board.oui'), 'Heroes');
    const c = page.locator('#openuiCanvas');
    await expect(c.locator('h1')).toHaveText('Three hero directions');
    await expect(page.locator('#canvas')).toBeHidden();
    await expect(page.locator('#canvasEmpty')).toBeHidden();
    await expect(c.locator('.st-option h2')).toHaveText(['Bold statement', 'Product in action', 'Warm and human']);
    await expect(c.locator('.st-option').first()).toHaveCSS('background-color', 'rgb(20, 24, 33)');
    await expect(c.getByText('Make this bigger')).toBeVisible();
    await expect(c.getByText('0:07')).toBeVisible();
    await expect(c.locator('li')).toHaveText(['Serif type', 'A voice clip']);
    await expect(c.getByText('Strength:')).toBeVisible();
    // the header's tools work for it too
    await expect(page.locator('#btnSave')).toBeVisible();
    await expect(page.locator('#hdFull')).toBeVisible();
  });

  test('streams: each statement shows up as it is written, without a reload', async ({ recorder, page }) => {
    const f = writePage(scratch(), BOARD[0] + '\n' + BOARD[1] + '\n', 'board.oui');
    recorder.showCanvas(f, 'Streaming');
    const c = page.locator('#openuiCanvas');
    await expect(c.locator('h1')).toHaveText('Three hero directions');
    await expect(c.locator('.st-option')).toHaveCount(0);
    await expect(c).toHaveAttribute('data-streaming', '');
    await c.evaluate((el) => { (el as any).__same = 1; });
    fs.appendFileSync(f, BOARD.slice(2, 4).join('\n') + '\n');
    await expect(c.locator('.st-option h2')).toHaveText(['Bold statement'], { timeout: 3000 });
    fs.appendFileSync(f, BOARD.slice(4).join('\n') + '\n');
    await expect(c.locator('.st-option')).toHaveCount(3, { timeout: 3000 });
    expect(await c.evaluate((el) => (el as any).__same)).toBe(1);  // same element: no reload
    await expect(c).not.toHaveAttribute('data-streaming', '', { timeout: 5000 });
  });

  test('no flicker: a part arriving earlier in a list leaves the ones after it alone', async ({ recorder, page }) => {
    const f = writePage(scratch(), 'root = Board("T", "", [a, b, h])\na = Option("A", "First", "", [Text("one")], "pa")\nh = Html("<p>frame</p>", 60)\n', 'x.oui');
    recorder.showCanvas(f, 'X');
    const frame = page.locator('#openuiCanvas iframe');
    await expect(frame).toHaveCount(1);
    await page.waitForTimeout(600);
    await page.evaluate(() => { const w = window as any; w.__if = document.querySelector('#openuiCanvas iframe'); w.__loads = 0; w.__if.addEventListener('load', () => w.__loads++); });
    await page.locator('#openuiCanvas [data-pick="pa"]').click();  // a sent Pick must stay sent
    fs.appendFileSync(f, 'b = Option("B", "Second", "", [Text("two")], "pb")\n');
    await expect(page.locator('#openuiCanvas .st-option')).toHaveCount(2, { timeout: 3000 });
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => { const w = window as any; return [w.__if === document.querySelector('#openuiCanvas iframe'), w.__loads]; })).toEqual([true, 0]);
    await expect(page.locator('#openuiCanvas [data-pick="pa"]')).toHaveText('Sent ✓');
  });

  test('no flicker: a new page replaces the old one without a blank moment', async ({ recorder, page }) => {
    recorder.showCanvas(writePage(scratch(), 'root = Board("First page", "", [])\n', 'one.oui'), 'One');
    await expect(page.locator('#openuiCanvas h1')).toHaveText('First page');
    await page.evaluate(() => {
      const w = window as any; w.__blank = 0;
      const tick = () => { if (!document.querySelector('#openuiCanvas h1')) w.__blank++; if (!w.__stop) requestAnimationFrame(tick); }; tick();
    });
    recorder.showCanvas(writePage(scratch(), 'root = Board("Second page", "", [])\n', 'two.oui'), 'Two');
    await expect(page.locator('#openuiCanvas h1')).toHaveText('Second page');
    expect(await page.evaluate(() => { (window as any).__stop = 1; return (window as any).__blank; })).toBe(0);
  });

  test('a Pick sends the choice as your message, once', async ({ recorder, page, rec }) => {
    recorder.showCanvas(writePage(scratch(), BOARD.join('\n') + '\n', 'board.oui'), 'Heroes');
    const pick = page.locator('#openuiCanvas [data-pick="Hero B: product"]');
    await expect(pick).toHaveText('Pick B');
    await pick.click();
    await expect(pick).toHaveText('Sent ✓');
    expect(fs.readFileSync(await rec.claimOne(), 'utf8')).toContain('> From the Canvas (Heroes): Hero B: product');
    await pick.click();
    await page.waitForTimeout(800);
    expect(await rec.claim()).toEqual([]);
    await page.locator('#openuiCanvas [data-pick="Hero: B"]').click();
    expect(fs.readFileSync(await rec.claimOne(), 'utf8')).toContain('> From the Canvas (Heroes): Hero: B');
  });

  test('an edit to the file updates the page in place', async ({ recorder, page }) => {
    const f = writePage(scratch(), BOARD.join('\n') + '\n', 'board.oui');
    recorder.showCanvas(f, 'Patch');
    const c = page.locator('#openuiCanvas');
    await expect(c.locator('.st-option')).toHaveCount(3);
    await expect(c).not.toHaveAttribute('data-streaming', '', { timeout: 5000 });
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"Warm and human"', '"Warm and friendly"'));
    await expect(c.locator('.st-option h2').nth(2)).toHaveText('Warm and friendly', { timeout: 5000 });
  });

  test('a plan, code and free-form HTML', async ({ recorder, page, rec }) => {
    recorder.showCanvas(writePage(scratch(), [
      'root = Board("Dark mode", "", [plan, code, html])',
      'plan = Plan([{title: "Tokens", detail: "colours as variables", status: "done"}, {title: "Toggle", status: "doing"}, {title: "Ship"}])',
      'code = Code("const a = 1;\\nconst b = 2;", "theme.ts", 10, [11])',
      'html = Html("<button class=\\"bg-lime text-bg px-3 py-1\\" data-pick=\\"from html\\">Free-form</button>", 80)',
    ].join('\n') + '\n', 'plan.oui'), 'Plan');
    const c = page.locator('#openuiCanvas');
    await expect(c.getByText('Tokens')).toBeVisible();
    await expect(c.getByText('In progress')).toBeVisible();
    await expect(c.getByText('theme.ts')).toBeVisible();
    await expect(c.locator('pre')).toContainText('const b = 2;');
    const free = page.frameLocator('#openuiCanvas iframe').locator('button');
    await expect(free).toHaveText('Free-form');
    await expect(free).toHaveCSS('background-color', 'rgb(196, 241, 65)');  // board.js + Tailwind inside
    void rec;
  });

  test('unknown parts are dropped and reported, the rest still renders', async ({ recorder, page }) => {
    recorder.showCanvas(writePage(scratch(), 'root = Board("Still here", "", [x, t])\nx = Banana("nope")\nt = Text("fine")\n', 'bad.oui'), 'Bad');
    const c = page.locator('#openuiCanvas');
    await expect(c.locator('h1')).toHaveText('Still here');
    await expect(c.getByText('fine')).toBeVisible();
    await expect(c.locator('.openui-errors li').first()).toBeVisible({ timeout: 6000 });
  });

  test('drawing works over an OpenUI page', async ({ recorder, page, rec }) => {
    recorder.showCanvas(writePage(scratch(), BOARD.join('\n') + '\n', 'board.oui'), 'Heroes');
    await expect(page.locator('#openuiCanvas .st-option')).toHaveCount(3);
    await expect(page.locator('#hdMark')).toBeVisible();
    await page.locator('#hdMark').click();
    await expect(page.locator('body')).toHaveAttribute('data-marking', 'markup');
    void rec;
  });
});

test.describe('OpenUI Canvas: every kind of part', () => {
  test.beforeEach(async ({ recorder }) => { await recorder.share(); });
  test('stats, meters, bars, matrix, flow, timeline, compare, table, columns, tabs, phone, swatches, callout, quote', async ({ recorder, page }) => {
    recorder.showCanvas(writePage(scratch(), [
      'root = Board("All parts", "", [Stat("0.5 s", "clip to prompt", "fast", "−90%"), Meter("Tests", 102, 110), b, m, f, t, c, tb, cols, tabs, ph, sw, Callout("Careful", "warn", "Heads up"), Quote("Show it, say it.", "a user")])',
      'b = Bars([{label: "One", value: 10}, {label: "Two", value: 5, note: "half"}], "Bars", "s")',
      'm = Matrix([{label: "Easy win", x: 10, y: 90}, {label: "Hard slog", x: 90, y: 10, tone: "muted"}], "Matrix")',
      'f = Flow([{title: "Talk"}, {title: "Send", tone: "lime"}, {title: "See"}])',
      't = Timeline([{when: "Now", title: "This", status: "now"}, {when: "Next", title: "That"}])',
      'c = Compare({title: "Old", items: ["slow"]}, {title: "New", items: ["fast"]})',
      'tb = Table(["Name", "Value"], [["a", "1"], ["b", "2"]], 2)',
      'cols = Columns([{title: "To do", items: ["x"]}, {title: "Done", items: ["y", "z"], tone: "lime"}])',
      'tabs = Tabs([{label: "First", children: [Text("one")]}, {label: "Second", children: [Text("two")]}])',
      'ph = Phone("Mobile", [Text("on a phone")])',
      'sw = Swatches([{name: "Lime", hex: "#c4f141"}, {name: "Ink", hex: "#e8e6df"}])',
    ].join('\n') + '\n', 'all.oui'), 'All');
    const c = page.locator('#openuiCanvas');
    await expect(c.getByText('0.5 s')).toBeVisible();
    await expect(c.getByText('−90%')).toBeVisible();
    await expect(c.getByText('Tests')).toBeVisible();
    await expect(c.getByText('half')).toBeVisible();
    // the matrix: low effort on the left, high impact at the top
    const easy = (await c.getByText('Easy win').boundingBox())!, hard = (await c.getByText('Hard slog').boundingBox())!;
    expect(easy.x).toBeLessThan(hard.x);
    expect(easy.y).toBeLessThan(hard.y);
    await expect(c.getByText('Send', { exact: true })).toBeVisible();
    await expect(c.getByText('This', { exact: true })).toBeVisible();
    await expect(c.getByText('After')).toBeVisible();
    await expect(c.locator('table td')).toHaveText(['a', '1', 'b', '2']);
    await expect(c.getByText('Done', { exact: true })).toBeVisible();
    await expect(c.getByText('one', { exact: true })).toBeVisible();
    await c.getByRole('tab', { name: 'Second' }).click();
    await expect(c.getByText('two', { exact: true })).toBeVisible();
    await expect(c.getByText('on a phone')).toBeVisible();
    await expect(c.getByText('#c4f141')).toBeVisible();
    await expect(c.getByText('Heads up')).toBeVisible();
    await expect(c.getByText('— a user')).toBeVisible();
    await expect(c.locator('.openui-errors li')).toHaveCount(0);
  });
});

test.describe('OpenUI templates', () => {
  test('every template in references/templates renders without errors', async ({ recorder, page }) => {
    await recorder.share();
    const dir = `${process.cwd()}/references/templates`;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.oui'))) {
      recorder.showCanvas(`${dir}/${f}`, f);
      await expect(page.locator('#openuiCanvas h1'), f).toContainText('TITLE');
      await page.waitForTimeout(1600);  // done streaming: errors show
      await expect(page.locator('#openuiCanvas .openui-errors li'), f).toHaveCount(0);
    }
  });
});

test('Code is syntax-coloured: by lang, by file name, or guessed from the code', async ({ recorder, page }) => {
  await recorder.share();
  const { scratch, writePage } = await import('./helpers/recorder');
  recorder.showCanvas(writePage(scratch(), [
    'root = Board("Code", "", [a, b, c])',
    'a = Code("const n = 42; // the answer", "x.ts")',
    'b = Code("def go(self):\\n    return \\"hi\\"", "what it does", 1, [], "py")',
    'c = Code("<button id=\\"go\\">Go</button>", "a caption with no extension")',
  ].join('\n') + '\n', 'code.oui'), 'Code');
  const pres = page.locator('#openuiCanvas pre');
  await expect(pres).toHaveCount(3);
  const color = (pre: number, text: string) => pres.nth(pre).locator('span', { hasText: new RegExp('^' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }).first();
  await expect(color(0, 'const')).toHaveCSS('color', 'rgb(196, 241, 65)');        // keyword: lime
  await expect(color(0, '42')).toHaveCSS('color', 'rgb(46, 232, 255)');           // number: cyan
  await expect(color(0, '// the answer')).toHaveCSS('font-style', 'italic');      // comment
  await expect(color(1, 'def')).toHaveCSS('color', 'rgb(196, 241, 65)');          // Python, by lang
  await expect(color(1, '"hi"')).toHaveCSS('color', 'rgb(255, 106, 213)');        // string: pink
  await expect(color(2, 'button')).toHaveCSS('color', 'rgb(196, 241, 65)');       // markup, guessed: tag
  await expect(color(2, 'id')).toHaveCSS('color', 'rgb(255, 178, 56)');           // attribute: orange
});

test('page themes: a theme recolours every accent; spectrum gives each option its own', async ({ recorder, page }) => {
  await recorder.share();
  recorder.showCanvas(writePage(scratch(), 'root = Board("Warm", "", [Option("A", "One", "", [], "a")], "ember")\n', 't.oui'), 'Warm');
  await expect(page.locator('#openuiCanvas [data-pick]')).toHaveCSS('background-color', 'rgb(255, 138, 61)');   // ember
  recorder.showCanvas(writePage(scratch(), 'root = Board("Mixed", "", [Grid(3, [a, b, c])], "spectrum")\na = Option("A", "One", "", [], "a")\nb = Option("B", "Two", "", [], "b")\nc = Option("C", "Three", "", [], "c", "rose")\n', 's.oui'), 'Mixed');
  const picks = page.locator('#openuiCanvas [data-pick]');
  await expect(picks).toHaveCount(3);
  await expect(picks.nth(0)).toHaveCSS('background-color', 'rgb(196, 241, 65)');   // A: lime
  await expect(picks.nth(1)).toHaveCSS('background-color', 'rgb(46, 232, 255)');   // B: ocean
  await expect(picks.nth(2)).toHaveCSS('background-color', 'rgb(255, 106, 213)');  // C asked for rose
});
