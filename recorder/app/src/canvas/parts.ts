// More kinds of parts for the OpenUI Canvas, so a page isn't always a grid of cards: numbers, charts,
// a 2×2 matrix, flows, timelines, before/after, tables, kanban columns, tabs, a phone mockup, colour
// swatches, meters, callouts and quotes. Tailwind in the house colours; children keyed like library.ts.
import { defineComponent as vueComponent, h, type PropType, type VNode } from 'vue';
import { z } from 'zod/v4';
import { defineComponent, RenderNode } from '@openuidev/vue-lang';

const kids = z.array(z.unknown());
const props = { props: { type: Object as PropType<any>, required: true }, renderNode: Function, statementId: String };
const view = (name: string, render: (p: any) => VNode | VNode[] | string | null): any =>
  vueComponent({ name, props, setup: (pr) => () => render(pr.props) });
const node = (value: unknown): any => Array.isArray(value)
  ? value.map((v: any, i) => h(RenderNode, { value: v, key: v && typeof v === 'object' && v.statementId ? 's:' + v.statementId : 'i:' + i }))
  : h(RenderNode, { value });
const cx = (...c: (string | false | undefined | null)[]) => c.filter(Boolean).join(' ');
const card = 'st-in rounded-[14px] border border-line bg-panel';
const TONE: Record<string, string> = { lime: 'text-lime', rec: 'text-rec', muted: 'text-muted', ink: 'text-ink' };

// ---- numbers
const Stat = view('Stat', (p) => h('div', { class: cx(card, 'flex flex-col gap-1 p-4') }, [
  h('div', { class: 'flex items-baseline gap-2' }, [
    h('span', { class: 'font-[Oswald,system-ui] text-[38px] font-semibold leading-none text-ink' }, p.value),
    p.trend && h('span', { class: cx('text-sm font-bold', p.trend.startsWith('-') || p.trend.startsWith('↓') ? 'text-lime' : 'text-lime') }, p.trend),
  ]),
  h('span', { class: 'text-[13px] font-semibold text-lime' }, p.label),
  p.note && h('span', { class: 'text-[12.5px] text-muted' }, p.note),
]));
const Meter = view('Meter', (p) => {
  const pct = Math.max(0, Math.min(100, (100 * (p.value || 0)) / (p.max || 100)));
  return h('div', { class: 'flex flex-col gap-1.5' }, [
    h('div', { class: 'flex justify-between text-[12.5px]' }, [h('span', { class: 'text-ink' }, p.label), h('span', { class: 'font-mono text-muted' }, p.text || `${Math.round(pct)}%`)]),
    h('div', { class: 'h-2 overflow-hidden rounded-full bg-[#1c2029]' }, [h('i', { class: 'block h-full rounded-full bg-lime transition-[width] duration-700', style: { width: pct + '%' } })]),
  ]);
});
const Bars = view('Bars', (p) => {
  const items = (p.items || []) as { label: string; value: number; note?: string }[];
  const max = p.max || Math.max(1, ...items.map((i) => i.value || 0));
  return h('div', { class: cx(card, 'flex flex-col gap-2.5 p-4') }, [
    p.title && h('b', { class: 'text-[14px]' }, p.title),
    ...items.map((it, i) => h('div', { key: i, class: 'grid items-center gap-3', style: { gridTemplateColumns: 'minmax(90px, 26%) 1fr 10.5rem' } }, [
      h('span', { class: 'truncate text-[12.5px] text-muted' }, it.label),
      h('div', { class: 'h-5 overflow-hidden rounded-md bg-[#1c2029]' }, [h('i', { class: cx('block h-full rounded-md', i === 0 && p.highlightFirst !== false ? 'bg-lime' : 'bg-[#3a4150]'), style: { width: (100 * (it.value || 0)) / max + '%' } })]),
      h('span', { class: 'truncate font-mono text-[12px] text-ink' }, (it.note ?? it.value) + (p.unit && it.note == null ? ' ' + p.unit : '')),
    ])),
  ]);
});
const Matrix = view('Matrix', (p) => {
  const pts = (p.points || []) as { label: string; x: number; y: number; tone?: string }[];
  return h('div', { class: cx(card, 'p-4') }, [
    p.title && h('b', { class: 'mb-2 block text-[14px]' }, p.title),
    h('div', { class: 'relative mx-auto aspect-[16/8] w-full rounded-lg border border-line' }, [
      h('i', { class: 'absolute inset-y-0 left-1/2 block w-px bg-line' }), h('i', { class: 'absolute inset-x-0 top-1/2 block h-px bg-line' }),
      h('span', { class: 'absolute left-2 top-2 text-[10px] uppercase tracking-widest text-lime' }, p.goodLabel || 'Do first'),
      ...pts.map((pt, i) => h('div', { key: i, class: 'absolute flex -translate-x-1/2 translate-y-1/2 items-center gap-1.5', style: { left: Math.max(2, Math.min(98, pt.x)) + '%', bottom: Math.max(2, Math.min(98, pt.y)) + '%' } }, [
        h('i', { class: cx('block h-3 w-3 rounded-full ring-4', pt.tone === 'muted' ? 'bg-[#3a4150] ring-[#3a4150]/20' : 'bg-lime ring-lime/20') }),
        h('span', { class: 'whitespace-nowrap rounded bg-bg/80 px-1 text-[11px] text-ink' }, pt.label),
      ])),
    ]),
    h('div', { class: 'mt-1.5 flex justify-between text-[11px] text-muted' }, [h('span', '↑ ' + (p.yLabel || 'more impact')), h('span', (p.xLabel || 'more effort') + ' →')]),
  ]);
});

// ---- structure
const Flow = view('Flow', (p) => {
  const steps = (p.steps || []) as { title: string; detail?: string; tone?: string }[];
  return h('div', { class: 'flex flex-wrap items-stretch gap-2' }, steps.flatMap((s, i) => [
    i > 0 && h('div', { key: 'a' + i, class: 'flex items-center text-lg text-lime' }, '→'),
    h('div', { key: 's' + i, class: cx('st-in flex min-w-[120px] flex-1 flex-col justify-center gap-0.5 rounded-xl border px-3.5 py-3', s.tone === 'lime' ? 'border-lime bg-lime text-bg' : 'border-line bg-panel') }, [
      h('b', { class: 'text-[13.5px]' }, s.title), s.detail && h('span', { class: cx('text-[12px]', s.tone === 'lime' ? 'text-bg/80' : 'text-muted') }, s.detail),
    ]),
  ].filter(Boolean) as VNode[]));
});
const Timeline = view('Timeline', (p) => h('ol', { class: 'relative m-0 list-none border-l border-line pl-5' }, ((p.items || []) as { when: string; title: string; detail?: string; status?: string }[]).map((it, i) =>
  h('li', { key: i, class: 'st-in relative pb-4 last:pb-0' }, [
    h('i', { class: cx('absolute -left-[26px] top-1 block h-3 w-3 rounded-full border-2', it.status === 'done' ? 'border-lime bg-lime' : it.status === 'now' ? 'border-lime bg-bg' : 'border-line bg-bg') }),
    h('div', { class: 'font-mono text-[11px] uppercase tracking-wider text-muted' }, it.when),
    h('b', { class: 'block text-[14px]' }, it.title),
    it.detail && h('p', { class: 'm-0 text-[12.5px] text-muted' }, it.detail),
  ]))));
const Compare = view('Compare', (p) => {
  const col = (c: { title: string; items: string[] } | undefined, after: boolean) => c && h('div', { class: cx('st-in flex flex-col gap-2 rounded-xl border p-4', after ? 'border-lime/60 bg-lime/5' : 'border-line bg-panel') }, [
    h('span', { class: cx('text-[11px] font-bold uppercase tracking-widest', after ? 'text-lime' : 'text-muted') }, after ? 'After' : 'Before'),
    h('b', { class: 'text-[15px]' }, c.title),
    h('ul', { class: 'm-0 list-none space-y-1 p-0 text-[13px]' }, (c.items || []).map((t, i) => h('li', { key: i, class: cx('flex gap-2', after ? 'text-ink' : 'text-muted') }, [h('span', after ? '✓' : '·'), t]))),
  ]);
  return h('div', { class: 'grid grid-cols-[1fr_auto_1fr] items-stretch gap-3' }, [col(p.before, false), h('div', { class: 'flex items-center text-2xl text-lime' }, '→'), col(p.after, true)]);
});
const Table = view('Table', (p) => h('div', { class: 'overflow-auto rounded-xl border border-line' }, [h('table', { class: 'w-full border-collapse text-[13px]' }, [
  h('thead', [h('tr', (p.columns || []).map((c: string, i: number) => h('th', { key: i, class: 'border-b border-line bg-panel px-3 py-2 text-left font-semibold text-muted' }, c)))]),
  h('tbody', (p.rows || []).map((r: string[], i: number) => h('tr', { key: i, class: cx(p.highlight === i + 1 && 'bg-lime/10') },
    r.map((c, j) => h('td', { key: j, class: cx('border-b border-line px-3 py-2', j === 0 ? 'text-ink font-medium' : 'text-muted', p.highlight === i + 1 && 'text-ink') }, c))))),
])]));
const Columns = view('Columns', (p) => h('div', { class: 'grid gap-3', style: { gridTemplateColumns: `repeat(${(p.columns || []).length || 1}, minmax(0, 1fr))` } },
  ((p.columns || []) as { title: string; items: string[]; tone?: string }[]).map((c, i) => h('div', { key: i, class: 'st-in flex flex-col gap-2 rounded-xl border border-line bg-[#0f1218] p-3' }, [
    h('div', { class: 'flex items-center justify-between' }, [h('b', { class: cx('text-[13px]', c.tone === 'lime' && 'text-lime') }, c.title), h('span', { class: 'rounded-full bg-[#1c2029] px-2 text-[11px] text-muted' }, String((c.items || []).length))]),
    ...(c.items || []).map((t, j) => h('div', { key: j, class: cx('rounded-lg border px-2.5 py-2 text-[12.5px]', c.tone === 'lime' ? 'border-lime/50 bg-lime/5 text-ink' : 'border-line bg-panel text-muted') }, t)),
  ]))));
const Tabs: any = vueComponent({
  name: 'Tabs', props,
  data: () => ({ i: 0 }),
  render() {
    const tabs = ((this.props as any).tabs || []) as { label: string; children: unknown[] }[];
    const cur = tabs[Math.min(this.i, tabs.length - 1)];
    return h('div', { class: 'flex flex-col gap-3' }, [
      h('div', { class: 'flex gap-1 self-start rounded-full border border-line bg-panel p-1', role: 'tablist' }, tabs.map((t, k) => h('button', {
        key: k, type: 'button', role: 'tab', 'aria-selected': k === this.i,
        class: cx('cursor-pointer rounded-full border-0 px-3.5 py-1.5 text-[13px] font-semibold', k === this.i ? 'bg-lime text-bg' : 'bg-transparent text-muted hover:text-ink'),
        onClick: () => { this.i = k; },
      }, t.label))),
      cur && h('div', { key: this.i, class: 'st-in' }, [node(cur.children)]),
    ]);
  },
});
const Phone = view('Phone', (p) => h('div', { class: 'mx-auto w-[260px] rounded-[38px] border-[6px] border-[#2a303c] bg-[#0f1218] p-3 shadow-[0_20px_50px_rgba(0,0,0,.5)]' }, [
  h('div', { class: 'mx-auto mb-3 h-5 w-24 rounded-full bg-[#1c2029]' }),
  h('div', { class: 'flex min-h-[380px] flex-col gap-2 overflow-hidden rounded-[22px] bg-bg p-3 text-[12px]' }, [
    p.title && h('b', { class: 'text-[15px]' }, p.title), node(p.children)]),
]));

// ---- small things
const Swatches = view('Swatches', (p) => h('div', { class: 'flex flex-wrap gap-3' }, ((p.colors || []) as { name: string; hex: string }[]).map((c, i) =>
  h('div', { key: i, class: 'st-in flex w-[110px] flex-col overflow-hidden rounded-xl border border-line bg-panel' }, [
    h('div', { class: 'h-16', style: { background: c.hex } }),
    h('div', { class: 'px-2.5 py-2' }, [h('b', { class: 'block text-[12.5px]' }, c.name), h('span', { class: 'font-mono text-[11px] text-muted' }, c.hex)]),
  ]))));
const Callout = view('Callout', (p) => h('div', { class: cx('st-in flex gap-3 rounded-xl border px-4 py-3', p.tone === 'warn' ? 'border-rec/50 bg-rec/10' : p.tone === 'win' ? 'border-lime/50 bg-lime/10' : 'border-line bg-panel') }, [
  h('span', { class: cx('text-lg leading-6', p.tone === 'warn' ? 'text-rec' : 'text-lime') }, p.tone === 'warn' ? '!' : p.tone === 'win' ? '✓' : 'i'),
  h('div', { class: 'flex flex-col gap-0.5' }, [p.title && h('b', { class: 'text-[14px]' }, p.title), h('span', { class: 'text-[13px] text-muted' }, p.text)]),
]));
const Quote = view('Quote', (p) => h('figure', { class: 'st-in m-0 border-l-0 px-1' }, [
  h('blockquote', { class: 'm-0 font-serif text-[22px] italic leading-snug text-ink' }, '“' + p.text + '”'),
  p.who && h('figcaption', { class: 'mt-2 text-[12.5px] text-muted' }, '— ' + p.who),
]));
void TONE;

export const moreParts = [
  defineComponent({ name: 'Stat', description: 'A big number with a label, an optional note and trend (e.g. "−80%")', props: z.object({ value: z.string(), label: z.string(), note: z.string().optional(), trend: z.string().optional() }), component: Stat }),
  defineComponent({ name: 'Meter', description: 'A labelled progress bar: value out of max (default 100); text overrides the shown number', props: z.object({ label: z.string(), value: z.number(), max: z.number().optional(), text: z.string().optional() }), component: Meter }),
  defineComponent({ name: 'Bars', description: 'A horizontal bar chart: items [{label, value, note?}]; the first bar is lime', props: z.object({ items: z.array(z.object({ label: z.string(), value: z.number(), note: z.string().optional() })), title: z.string().optional(), unit: z.string().optional(), max: z.number().optional() }), component: Bars }),
  defineComponent({ name: 'Matrix', description: 'A 2×2 chart of points [{label, x, y, tone?}] (0–100): x is effort (0 = least, on the left), y is impact (100 = most, at the top); top-left is "do first"', props: z.object({ points: z.array(z.object({ label: z.string(), x: z.number(), y: z.number(), tone: z.enum(['lime', 'muted']).optional() })), title: z.string().optional(), xLabel: z.string().optional(), yLabel: z.string().optional(), goodLabel: z.string().optional() }), component: Matrix }),
  defineComponent({ name: 'Flow', description: 'Steps as boxes joined by arrows, left to right: [{title, detail?, tone?}]; tone lime highlights one', props: z.object({ steps: z.array(z.object({ title: z.string(), detail: z.string().optional(), tone: z.enum(['plain', 'lime']).optional() })) }), component: Flow }),
  defineComponent({ name: 'Timeline', description: 'A vertical timeline: [{when, title, detail?, status?}]; status done, now or next', props: z.object({ items: z.array(z.object({ when: z.string(), title: z.string(), detail: z.string().optional(), status: z.enum(['done', 'now', 'next']).optional() })) }), component: Timeline }),
  defineComponent({ name: 'Compare', description: 'Before → after, side by side: each {title, items}', props: z.object({ before: z.object({ title: z.string(), items: z.array(z.string()) }), after: z.object({ title: z.string(), items: z.array(z.string()) }) }), component: Compare }),
  defineComponent({ name: 'Table', description: 'A table: column names, rows of cells; highlight is a row number (1-based)', props: z.object({ columns: z.array(z.string()), rows: z.array(z.array(z.string())), highlight: z.number().optional() }), component: Table }),
  defineComponent({ name: 'Columns', description: 'Kanban-style columns: [{title, items, tone?}]; tone lime highlights a column', props: z.object({ columns: z.array(z.object({ title: z.string(), items: z.array(z.string()), tone: z.enum(['plain', 'lime']).optional() })) }), component: Columns }),
  defineComponent({ name: 'Tabs', description: 'Tabs the user can click: [{label, children}]', props: z.object({ tabs: z.array(z.object({ label: z.string(), children: kids })) }), component: Tabs }),
  defineComponent({ name: 'Phone', description: 'A phone mockup with a title and its screen\'s parts', props: z.object({ title: z.string().optional(), children: kids }), component: Phone }),
  defineComponent({ name: 'Swatches', description: 'Colour swatches: [{name, hex}]', props: z.object({ colors: z.array(z.object({ name: z.string(), hex: z.string() })) }), component: Swatches }),
  defineComponent({ name: 'Callout', description: 'A highlighted note: tone info, win or warn, with an optional title', props: z.object({ text: z.string(), tone: z.enum(['info', 'win', 'warn']).optional(), title: z.string().optional() }), component: Callout }),
  defineComponent({ name: 'Quote', description: 'A large pull quote, with who said it', props: z.object({ text: z.string(), who: z.string().optional() }), component: Quote }),
];
