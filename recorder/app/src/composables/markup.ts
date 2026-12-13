// ✏︎ Drawing, with Quickdraw (MIT, vendored in recorder/vendor/quickdraw, loaded on first use).
// Two boards, one at a time: 'markup' (see-through, over the Canvas page) and 'sketch' (a blank
// whiteboard). Send screenshots the stage through Chrome and says what each mark is and which element
// of the page it's on (the page answers through kit.js).
import { ui, toast, poll, HDR } from '../store';
import { frameWindow } from './canvas';

type Board = { editor: any; ui: any };
const boards: Partial<Record<'markup' | 'sketch', Board>> = {};
const QD_URL = '/vendor/quickdraw/index.js';
const loadQD = () => import(/* @vite-ignore */ QD_URL);

async function board(mode: 'markup' | 'sketch'): Promise<Board> {
  if (boards[mode]) return boards[mode]!;
  if (!document.querySelector('link[data-qd]')) {
    const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/vendor/quickdraw/quickdraw.css' });
    css.dataset.qd = ''; document.head.append(css);
  }
  const QD = await loadQD();
  // Markup draws straight over the page: renderScene clears instead of painting paper.
  class SeeThrough extends QD.Editor {
    renderScene(ctx: any, cam: any, w: number, h: number, o: any = {}) { return super.renderScene(ctx, cam, w, h, { ...o, background: false }); }
  }
  const Kind = mode === 'markup' ? SeeThrough : QD.Editor;
  const editor = new Kind({
    container: document.getElementById(mode === 'markup' ? 'markLayer' : 'sketchLayer'), theme: 'dark',
    grid: mode === 'markup' ? 'none' : 'dots', styles: { color: mode === 'markup' ? 'red' : 'grey', size: 'm' },
  });
  editor.container.dataset.qdTheme = editor.theme.id;
  const qdUI = QD.buildUI(editor, { themeToggle: mode === 'sketch', gridControl: mode === 'sketch' });
  editor.setTool('draw');
  return (boards[mode] = { editor, ui: qdUI });
}

export async function markStart(mode: 'markup' | 'sketch' = 'markup') {
  if (mode === 'markup' && !ui.canvas.now) return;
  const b = await board(mode);
  ui.marking = mode;
  document.body.setAttribute('data-marking', mode);
  // Space pans in Quickdraw: don't leave focus on the button that opened it, or Space would press it again
  if (document.activeElement && document.activeElement !== document.body) (document.activeElement as HTMLElement).blur();
  requestAnimationFrame(() => b.editor.resize());
}
export function markStop() {
  document.body.removeAttribute('data-marking');
  ui.marking = null;
}
export function markReset() {  // the Canvas page changed: marks on the old page go
  boards.markup?.editor.store.clear();
  if (ui.marking === 'markup') markStop();
}
export const toggleMark = (mode: 'markup' | 'sketch') => (ui.marking === mode ? markStop() : markStart(mode));
export function markClear() { const b = ui.marking && boards[ui.marking]; if (b) b.editor.clearBoard(); }

const MARK_WHAT: Record<string, string> = { draw: 'Drew', highlight: 'Highlighted', arrow: 'Arrow', line: 'Line', text: 'Text', note: 'Sticky note', image: 'Image' };

/** Each shape in words, with the element of the Canvas page it's about (for markup). */
async function describeMarks(ed: any, shapes: any[], mode: string) {
  const QD = await loadQD();
  const toScreen = (x: number, y: number) => { const p = ed.pageToScreen(x, y); return [Math.round(p.x), Math.round(p.y)]; };
  const marks = shapes.map((s) => {
    const pb = QD.pageBounds(s), [x1, y1] = toScreen(pb.x, pb.y), [x2, y2] = toScreen(pb.x + pb.w, pb.y + pb.h);
    const m: any = { what: s.type === 'geo' ? (s.props.geo || 'shape').replace(/^./, (c: string) => c.toUpperCase()) : (MARK_WHAT[s.type] || s.type),
      text: s.props.text || s.props.label || '', box: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } };
    if (s.type === 'arrow' || s.type === 'line') { m.from = toScreen(s.x, s.y); m.to = toScreen(s.x + s.props.dx, s.y + s.props.dy); }
    // A shape or a closed loop is drawn AROUND something (match its box); an arrow, a line or an
    // open stroke POINTS at something (its tip, and points along the stroke).
    const mid = [Math.round((x1 + x2) / 2), Math.round((y1 + y2) / 2)], size = Math.max(x2 - x1, y2 - y1);
    const q = Array.isArray(s.props.pts) && s.props.pts.length >= 6 ? s.props.pts : null;
    const ends = q ? [toScreen(s.x + q[q.length - 3], s.y + q[q.length - 2]), toScreen(s.x + q[0], s.y + q[1])] : null;
    const loop = ends && size > 30 && Math.hypot(ends[0][0] - ends[1][0], ends[0][1] - ends[1][1]) < size * 0.35;
    if (m.to) m.queries = [{ x: m.to[0], y: m.to[1] }];
    else if (s.type === 'geo' || loop) m.queries = [{ box: m.box }];
    else if (ends) {
      const n = q.length / 3, step = Math.max(1, Math.floor(n / 7));
      m.queries = [];
      for (let i = 0; i < n; i += step) { const [x, y] = toScreen(s.x + q[i * 3], s.y + q[i * 3 + 1]); m.queries.push({ x, y }); }
      m.queries.push({ x: ends[0][0], y: ends[0][1] });
    } else m.queries = [{ x: mid[0], y: mid[1] }];  // a note or text: what it sits on or next to
    return m;
  });
  const ask = 'm' + Date.now();
  const items: any[] = mode !== 'markup' ? [] : await new Promise((res) => {
    const t = setTimeout(() => { removeEventListener('message', on); res([]); }, 2000);
    function on(e: MessageEvent) {
      if (e.source !== frameWindow() || e.data?.showAndTell !== 'elements' || e.data.id !== ask) return;
      clearTimeout(t); removeEventListener('message', on); res(e.data.items || []);
    }
    addEventListener('message', on);
    frameWindow()?.postMessage({ showAndTell: 'elementsAt', id: ask, queries: marks.flatMap((m) => m.queries) }, '*');
  });
  let k = 0;
  marks.forEach((m) => {
    // Every candidate from all of the mark's spots, best first; the runner-up goes along when close.
    const best = new Map<string, any>();
    for (const list of m.queries.map(() => items[k++] || [])) for (const c of (Array.isArray(list) ? list : [list]).filter(Boolean)) {
      if (!best.has(c.selector) || best.get(c.selector).score > c.score) best.set(c.selector, c);
    }
    const ranked = [...best.values()].sort((a, b) => (a.score ?? 0) - (b.score ?? 0));
    if (ranked[0]) m.element = ranked[0];
    if (ranked[1] && (ranked[1].score ?? 0) - (ranked[0].score ?? 0) <= 30) m.near = ranked[1];
    delete m.queries;
  });
  return marks;
}

export async function markSend() {
  const mode = ui.marking, b = mode && boards[mode];
  if (!b || !mode) return;
  const ed = b.editor, shapes = ed.store.shapes();
  if (!shapes.length) return toast(mode === 'sketch' ? 'Sketch something first' : 'Draw something on the page first');
  const marks = await describeMarks(ed, shapes, mode);
  const r = document.getElementById('stage')!.getBoundingClientRect();
  const note = ui.composer.trim();
  // Hide our own buttons for the screenshot; the drawing (and the page under it) stay.
  document.body.setAttribute('data-mark-shot', '');
  await Promise.race([new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))), new Promise((res) => setTimeout(res, 150))]);
  const j = await fetch('/api/markup', { method: 'POST', headers: HDR,
    body: JSON.stringify({ mode, title: mode === 'markup' ? (ui.canvas.now?.title || '') : '', note, marks,
      shapes: ed.store.getSnapshot(), rect: { x: r.left, y: r.top, w: r.width, h: r.height } }) })
    .then((x) => x.json()).catch(() => ({ error: 'unreachable' }));
  document.body.removeAttribute('data-mark-shot');
  if (!j.id) return toast('Couldn’t send it: ' + (j.error || 'try again'));
  if (note) ui.composer = '';
  ed.store.clear();
  markStop();
  toast(mode === 'sketch' ? 'Sketch sent' : 'Drawing sent');
  ui.pinned = true; poll();
}
