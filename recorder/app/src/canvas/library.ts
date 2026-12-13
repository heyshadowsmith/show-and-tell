// The Show & Tell component library for OpenUI: what Claude may put on the Canvas when it writes
// OpenUI Lang (a file ending in .oui). Each line of the file is one statement, so a board streams in
// as it's written. Styled with Tailwind in the house colours. For anything these can't express, Html
// runs free-form HTML in a sandboxed frame (with board.js and kit.js), so nothing is boxed in.
import { defineComponent as vueComponent, h, type PropType, type VNode } from 'vue';
import { z } from 'zod/v4';
import { createLibrary, defineComponent, RenderNode } from '@openuidev/vue-lang';
import { moreParts } from './parts';
import { controlParts } from './controls';
import { highlightLines, langFor, TOK_CLASS } from './highlight';

const kids = z.array(z.unknown());
const props = { props: { type: Object as PropType<any>, required: true }, renderNode: Function, statementId: String };
// A library part as a render function. OpenUI passes { props, renderNode, statementId }; its
// ComponentRenderer type wants `props` required, which Vue's runtime props can't say, hence the cast.
const view = (name: string, render: (p: any) => VNode | VNode[] | string | null): any =>
  vueComponent({ name, props, setup: (pr) => () => render(pr.props) });
// Children keyed by their statement (`a = Option(...)` is "a"), not by position: OpenUI keys lists by
// index, so a part arriving earlier in a list would rebuild everything after it (frames reload, images
// flash, a Pick forgets it was sent). Inline parts without a statement fall back to their position.
const node = (value: unknown): any => Array.isArray(value)
  ? value.map((v: any, i) => h(RenderNode, { value: v, key: v && typeof v === 'object' && v.statementId ? 's:' + v.statementId : 'i:' + i }))
  : h(RenderNode, { value });
const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

// ---- picking: one click sends your choice to Claude, once.
const PickButton = vueComponent({
  name: 'PickButton',
  props: { text: { type: String, required: true }, label: { type: String, default: 'Pick this' } },
  data: () => ({ sent: false }),
  render() {
    return h('button', {
      type: 'button', 'data-pick': this.text, 'data-sent': this.sent ? '' : undefined,
      class: cx('self-start rounded-full border-0 px-[18px] py-2 text-sm font-bold transition-colors cursor-pointer',
        this.sent ? 'bg-lime text-bg' : 'bg-lime text-bg hover:brightness-95'),
      onClick: () => { if (this.sent) return; this.sent = true; import('../composables/canvas').then((m) => m.sendFromCanvas(this.text)); },  // lazy: the library also loads outside the page (scripts/openui-prompt.mjs)
    }, this.sent ? 'Sent ✓' : this.label);
  },
});

// Page themes (styles/main.css): the page's accent (every lime part) takes the theme's colour;
// "spectrum" keeps lime for the page and gives each option card its own accent, by its tag.
const Board = view('Board', (p) => h('div', { class: 'st-board min-h-full bg-bg text-ink px-[34px] pt-[30px] pb-12 font-sans', 'data-theme': p.theme || undefined }, [
  h('i', { class: 'st-board-bar', 'aria-hidden': 'true' }),
  p.title && h('h1', { class: 'text-[23px] font-bold leading-tight mb-1.5' }, p.title),
  p.subtitle && h('p', { class: 'text-muted mb-6 max-w-[95ch]' }, p.subtitle),
  h('div', { class: 'flex flex-col gap-5' }, [node(p.children)]),
]));
const Grid = view('Grid', (p) => h('div', {
  class: 'grid gap-5', style: { gridTemplateColumns: `repeat(${Math.max(1, Math.min(p.columns || 3, 6))}, minmax(0, 1fr))` },
}, [node(p.children)]));
const Row = view('Row', (p) => h('div', { class: cx('flex flex-wrap items-center', p.gap === 'tight' ? 'gap-1.5' : 'gap-3') }, [node(p.children)]));
const Option = view('Option', (p) => h('section', { class: 'st-option st-in flex flex-col gap-2.5 rounded-[14px] border border-line bg-panel p-4 min-w-0',
  'data-tag': p.tag ? String(p.tag).trim().slice(0, 2).toUpperCase() : undefined, 'data-accent': p.accent || undefined }, [
  h('div', { class: 'flex items-baseline gap-2.5' }, [
    p.tag && h('span', { class: 'rounded-md bg-lime px-2 py-0.5 font-mono text-[13px] font-extrabold text-bg' }, p.tag),
    h('h2', { class: 'm-0 text-[17px] font-bold' }, p.title),
  ]),
  p.vibe && h('p', { class: 'm-0 -mt-1.5 text-[13px] text-lime' }, p.vibe),
  node(p.children),
  p.pick && h(PickButton, { text: p.pick, label: 'Pick ' + (p.tag || 'this') }),
]));
const Text = view('Text', (p) => h('p', { class: cx('m-0 text-[13.5px] leading-relaxed', p.tone === 'strong' ? 'text-ink font-semibold' : p.tone === 'accent' ? 'text-lime' : 'text-muted') }, p.text));
const Heading = view('Heading', (p) => h('h3', { class: 'm-0 text-base font-bold text-ink' }, p.text));
const List = view('List', (p) => h(p.ordered ? 'ol' : 'ul', { class: cx('m-0 pl-[18px] text-[13px] text-muted', p.ordered ? 'list-decimal' : 'list-disc') },
  (p.items || []).map((t: string) => h('li', t))));
const ProsCons = view('ProsCons', (p) => h('div', { class: 'border-t border-line pt-2 text-[12.5px] text-muted' }, [
  p.pro && h('span', [h('b', { class: 'text-ink' }, 'Strength: '), p.pro, ' ']),
  p.con && h('span', [h('b', { class: 'text-ink' }, 'Weak: '), p.con]),
]));
const Pick = view('Pick', (p) => h(PickButton, { text: p.text, label: p.label || 'Pick this' }));
const Recommendation = view('Recommendation', (p) => h('div', { class: 'st-in rounded-xl border border-line bg-panel px-4 py-3.5 text-muted max-w-[110ch]' }, [
  h('b', { class: 'text-ink' }, 'My pick: '), p.text, ' ',
  p.pick && h(PickButton, { text: p.pick, label: p.label || 'Do this' }),
]));
const Chip = view('Chip', (p) => h('span', { class: cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px]', p.on ? 'border-lime/50 text-lime' : 'border-line text-muted') }, p.label));

// ---- wireframes: an app window, panes, placeholder lines, rings.
const Window = view('Window', (p) => h('div', { class: 'relative grid overflow-hidden rounded-[10px] border border-line bg-[#0e1016] text-[9.5px]', style: { gridTemplateRows: '24px 1fr', aspectRatio: p.ratio || '16 / 10' } }, [
  h('div', { class: 'flex items-center gap-2 whitespace-nowrap border-b border-line px-2.5 text-[10px] font-bold' }, [
    h('span', { class: 'h-[7px] w-[7px] rotate-45 rounded-[2px] bg-lime' }), p.title || 'Show & Tell',
    p.right && h('span', { class: 'ml-auto font-medium text-muted' }, p.right),
  ]),
  h('div', { class: 'relative grid min-h-0', style: { gridTemplateColumns: p.columns || '1fr' } }, [node(p.children)]),
]));
const Pane = view('Pane', (p) => h('div', { class: cx('relative flex min-h-0 flex-col gap-1.5 overflow-hidden p-2', p.border === 'left' && 'border-l border-line', p.border === 'right' && 'border-r border-line', p.tone === 'canvas' && 'm-2 rounded-md border border-line bg-panel') }, [
  p.label && h('span', { class: 'text-[8px] uppercase tracking-widest text-muted' }, p.label),
  node(p.children),
]));
const Lines = view('Lines', (p) => h('div', Array.from({ length: Math.min(p.n || 3, 20) }, (_, i) =>
  h('i', { class: 'my-1 block h-[5px] rounded-[3px] bg-line', style: { width: ['92%', '74%', '55%', '83%', '64%'][i % 5] } }))));
const Block = view('Block', (p) => h('div', { class: cx('flex items-center justify-center rounded-md px-2 py-1.5 text-[9px]', p.tone === 'lime' ? 'bg-lime font-bold text-bg' : p.tone === 'selected' ? 'bg-[#1f2531] outline outline-[1.5px] outline-lime' : 'bg-[#1f2531] text-muted'), style: { minHeight: (p.height || 28) + 'px' } }, p.label || ''));
const Ring = view('Ring', (p) => h('span', { class: 'pointer-events-none absolute block rounded-[50%] border-[1.5px] border-lime shadow-[0_0_0_3px_rgba(196,241,65,.15)]', style: { left: p.x + '%', top: p.y + '%', width: p.w + '%', height: p.h + '%' } }));

// ---- plans, code, images, and free-form HTML.
const STEP = { done: ['Done', 'bg-lime text-bg'], doing: ['In progress', 'border border-lime text-lime'], todo: ['To do', 'border border-line text-muted'], dropped: ['Dropped', 'text-muted line-through'] } as const;
const Plan = view('Plan', (p) => {
  const steps = (p.steps || []) as { title: string; detail?: string; status?: keyof typeof STEP }[];
  const done = steps.filter((s) => s.status === 'done').length;
  return h('div', { class: 'flex flex-col gap-3' }, [
    h('div', { class: 'h-1.5 overflow-hidden rounded-full bg-[#1c2029]' }, [h('i', { class: 'block h-full rounded-full bg-lime', style: { width: (steps.length ? (100 * done) / steps.length : 0) + '%' } })]),
    h('ol', { class: 'm-0 grid list-none gap-3 p-0', style: { gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' } }, steps.map((s, i) => {
      const [label, tone] = STEP[s.status || 'todo'] || STEP.todo;
      return h('li', { class: 'st-in grid content-start gap-1.5 rounded-xl border border-line bg-panel px-4 py-3.5' }, [
        h('div', { class: 'flex items-center gap-2.5' }, [h('span', { class: 'font-mono text-xs text-muted' }, String(i + 1).padStart(2, '0')), h('span', { class: cx('rounded-full px-2 py-0.5 text-[11px] font-semibold', tone) }, label)]),
        h('b', { class: 'text-[14.5px]' }, s.title), s.detail && h('p', { class: 'm-0 text-[13px] text-muted' }, s.detail),
      ]);
    })),
  ]);
});
// Code, coloured by language (highlight.ts: `lang`, or the file name's extension, e.g. "page.ts").
const Code = view('Code', (p) => {
  const lines = String(p.code || '').split('\n');
  const toks = highlightLines(lines, langFor(p.lang, p.file, p.code));
  return h('div', { class: 'overflow-hidden rounded-xl border border-line bg-[#0f1218]' }, [
    p.file && h('div', { class: 'border-b border-line px-3 py-1.5 font-mono text-xs text-muted' }, p.file),
    h('pre', { class: 'st-code m-0 overflow-auto px-3 py-2.5 font-mono text-[12.5px] leading-relaxed text-[#f4f6f8]' }, lines.map((_, i) =>
      h('div', { class: cx('-mx-3 px-3', (p.highlight || []).includes(i + (p.start || 1)) && 'bg-lime/10 shadow-[inset_2px_0_0_var(--color-lime)]') }, [
        h('span', { class: 'mr-4 inline-block w-8 select-none text-right text-muted/60' }, String(i + (p.start || 1))),
        ...(lines[i] ? toks[i].map(([c, t]) => (c ? h('span', { class: TOK_CLASS[c] || '' }, t) : t)) : [' ']),
      ]))),
  ]);
});
// A relative src is a file next to the .oui page (served under /canvas/).
const Image = view('Image', (p) => h('img', { src: /^(\/|[a-z]+:)/i.test(p.src || '') ? p.src : '/canvas/' + p.src, alt: p.alt || '', class: 'max-w-full rounded-lg border border-line' }));
const Html = view('Html', (p) => h('iframe', {
  class: 'w-full rounded-lg border border-line bg-bg', style: { height: (p.height || 360) + 'px' }, sandbox: 'allow-scripts allow-popups',
  srcdoc: `<!DOCTYPE html><html><head><base href="${location.origin}/"><script src="/vendor/board/board.js"><\/script></head><body style="padding:12px">${p.html || ''}</body></html>`,
}));

export const library = createLibrary({
  root: 'Board',
  components: [
    defineComponent({ name: 'Board', description: 'The whole page: a title, an optional subtitle, then its parts in a column. theme sets its accent colour (lime default, ember, ocean, orchid, rose, sun, mint); spectrum gives each option card its own accent', props: z.object({ title: z.string(), subtitle: z.string().optional(), children: kids, theme: z.enum(['lime', 'ember', 'ocean', 'orchid', 'rose', 'sun', 'mint', 'spectrum']).optional() }), component: Board }),
    defineComponent({ name: 'Grid', description: 'Parts side by side in equal columns (2–6), e.g. options to compare', props: z.object({ columns: z.number().optional(), children: kids }), component: Grid }),
    defineComponent({ name: 'Row', description: 'A wrapping row of small parts, e.g. chips or buttons', props: z.object({ children: kids, gap: z.enum(['tight', 'normal']).optional() }), component: Row }),
    defineComponent({ name: 'Option', description: 'One option card: a letter tag, a title, a one-line vibe, its content, and a Pick button that sends `pick` as the user\'s choice; accent gives it its own colour', props: z.object({ tag: z.string().optional(), title: z.string(), vibe: z.string().optional(), children: kids, pick: z.string().optional(), accent: z.enum(['lime', 'ember', 'ocean', 'orchid', 'rose', 'sun', 'mint']).optional() }), component: Option }),
    defineComponent({ name: 'Text', description: 'A paragraph; tone strong or accent stands out', props: z.object({ text: z.string(), tone: z.enum(['muted', 'strong', 'accent']).optional() }), component: Text }),
    defineComponent({ name: 'Heading', description: 'A small heading', props: z.object({ text: z.string() }), component: Heading }),
    defineComponent({ name: 'List', description: 'A bulleted (or numbered) list of short items', props: z.object({ items: z.array(z.string()), ordered: z.boolean().optional() }), component: List }),
    defineComponent({ name: 'ProsCons', description: 'An option\'s strength and weakness, in one line each', props: z.object({ pro: z.string().optional(), con: z.string().optional() }), component: ProsCons }),
    defineComponent({ name: 'Pick', description: 'A button that sends `text` to Claude as the user\'s choice', props: z.object({ text: z.string(), label: z.string().optional() }), component: Pick }),
    defineComponent({ name: 'Recommendation', description: 'Claude\'s own pick, with an optional button to go with it', props: z.object({ text: z.string(), pick: z.string().optional(), label: z.string().optional() }), component: Recommendation }),
    defineComponent({ name: 'Chip', description: 'A small pill label; on lights it lime', props: z.object({ label: z.string(), on: z.boolean().optional() }), component: Chip }),
    defineComponent({ name: 'Window', description: 'A wireframe of an app window: a title bar, then panes laid out by `columns` (a CSS grid-template-columns, e.g. "22% 1fr 26%")', props: z.object({ title: z.string().optional(), columns: z.string().optional(), children: kids, right: z.string().optional(), ratio: z.string().optional() }), component: Window }),
    defineComponent({ name: 'Pane', description: 'A region inside a Window: an optional label, its parts; border left/right; tone canvas makes it a page', props: z.object({ label: z.string().optional(), children: kids, border: z.enum(['left', 'right', 'none']).optional(), tone: z.enum(['plain', 'canvas']).optional() }), component: Pane }),
    defineComponent({ name: 'Lines', description: 'Placeholder text lines in a wireframe', props: z.object({ n: z.number().optional() }), component: Lines }),
    defineComponent({ name: 'Block', description: 'A placeholder box in a wireframe (a button, card, image); tone lime or selected highlights it', props: z.object({ label: z.string().optional(), tone: z.enum(['plain', 'lime', 'selected']).optional(), height: z.number().optional() }), component: Block }),
    defineComponent({ name: 'Ring', description: 'A lime ring drawn over a Pane, at x/y/w/h percent of it', props: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }), component: Ring }),
    defineComponent({ name: 'Plan', description: 'A plan as numbered cards with a progress bar; status done, doing, todo or dropped', props: z.object({ steps: z.array(z.object({ title: z.string(), detail: z.string().optional(), status: z.enum(['done', 'doing', 'todo', 'dropped']).optional() })) }), component: Plan }),
    defineComponent({ name: 'Code', description: 'Code with line numbers, syntax-coloured by lang (ts, js, py, css, html, vue, swift, sh) or by the file name\'s extension; highlight marks line numbers', props: z.object({ code: z.string(), file: z.string().optional(), start: z.number().optional(), highlight: z.array(z.number()).optional(), lang: z.string().optional() }), component: Code }),
    defineComponent({ name: 'Image', description: 'An image: a URL, or a file next to the .oui page', props: z.object({ src: z.string(), alt: z.string().optional() }), component: Image }),
    defineComponent({ name: 'Html', description: 'Free-form HTML (Tailwind classes in the house colours, st-* tags, data-pick buttons) in a sandboxed frame, for anything the other parts can\'t express', props: z.object({ html: z.string(), height: z.number().optional() }), component: Html }),
    ...moreParts,
    ...controlParts,
  ],
});
