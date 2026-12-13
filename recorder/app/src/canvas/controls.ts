// A two-way Canvas: real UI SDK controls (sliders, switches, a segmented choice) on OpenUI pages.
// You play with them; a Sample previews the result live; Send sends the values to Claude. Because
// they're UI SDK components, Claude can also read and set them through the agent bridge
// (`record.py --ui snapshot` / `--ui act '[{"ref": "Corner radius", "action": "setValue", "args": [24]}]'`),
// and every prompt carries their current values (page.ts → setup_line in record.py).
import { defineComponent as vueComponent, h, reactive, type PropType } from 'vue';
import { z } from 'zod/v4';
import { defineComponent } from '@openuidev/vue-lang';
import { Slider as USlider, SliderControl, SliderIndicator, SliderThumb, SliderTrack } from '@ui-sdk/vue/slider';
import { Switch as USwitch, SwitchThumb } from '@ui-sdk/vue/switch';
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from '@ui-sdk/vue/segmented-control';

/** Every control's current value on this page, by label (with its unit for sliders). */
export const knobs = reactive<Record<string, { value: number | boolean | string; unit?: string }>>({});
export function knobsLine() {
  return Object.entries(knobs).map(([k, v]) => `${k} ${typeof v.value === 'boolean' ? (v.value ? 'on' : 'off') : v.value + (v.unit ? ' ' + v.unit : '')}`).join(', ');
}

const props = { props: { type: Object as PropType<any>, required: true }, renderNode: Function, statementId: String };
const row = 'st-in flex items-center justify-between gap-4 rounded-[12px] border border-line bg-panel px-4 py-3';
const name = 'text-[13.5px] font-semibold text-ink';

const Slider: any = vueComponent({
  name: 'KnobSlider', props,
  setup(pr) {
    const p = pr.props;
    if (!(p.label in knobs)) knobs[p.label] = { value: p.value ?? p.min ?? 0, unit: p.unit };
    return () => {
      const k = knobs[p.label] ?? { value: p.value ?? 0 };
      return h('div', { class: row + ' flex-col items-stretch gap-2' }, [
        h('div', { class: 'flex justify-between' }, [h('span', { class: name }, p.label),
          h('span', { class: 'font-mono text-[13px] text-lime', 'data-knob': p.label }, `${k.value}${p.unit ? ' ' + p.unit : ''}`)]),
        h(USlider as any, {
          value: [Number(k.value)], min: p.min ?? 0, max: p.max ?? 100, step: p.step ?? 1, 'aria-label': p.label,
          'onUpdate:value': (v: number[]) => { knobs[p.label] = { value: v[0], unit: p.unit }; },
        }, () => h(SliderControl, { class: 'flex h-6 cursor-pointer items-center' }, () => h(SliderTrack, { class: 'relative h-1.5 w-full rounded-full bg-[#1c2029]' }, () => [
          h(SliderIndicator, { class: 'absolute h-full rounded-full bg-lime' }),
          h(SliderThumb, { 'aria-label': p.label, class: 'absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-lime bg-bg shadow has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-lime/50' }),
        ]))),
      ]);
    };
  },
});

const Switch: any = vueComponent({
  name: 'KnobSwitch', props,
  setup(pr) {
    const p = pr.props;
    if (!(p.label in knobs)) knobs[p.label] = { value: !!p.checked };
    return () => {
      const on = !!knobs[p.label]?.value;
      return h('label', { class: row + ' cursor-pointer' }, [
        h('span', { class: name }, p.label),
        h(USwitch as any, {
          checked: on, 'aria-label': p.label, 'data-knob': p.label,
          class: 'relative h-6 w-11 shrink-0 rounded-full border border-line bg-[#1c2029] transition-colors data-[checked]:border-lime data-[checked]:bg-lime',
          'onUpdate:checked': (v: boolean) => { knobs[p.label] = { value: v }; },
        }, () => h(SwitchThumb, { class: 'absolute left-0.5 top-0.5 size-[18px] rounded-full bg-ink transition-transform data-[checked]:translate-x-5 data-[checked]:bg-bg' })),
      ]);
    };
  },
});

const Choice: any = vueComponent({
  name: 'KnobChoice', props,
  setup(pr) {
    const p = pr.props;
    if (!(p.label in knobs)) knobs[p.label] = { value: p.value ?? p.options?.[0] ?? '' };
    return () => h('div', { class: row }, [
      h('span', { class: name }, p.label),
      h(SegmentedControl as any, {
        value: String(knobs[p.label]?.value ?? ''), 'aria-label': p.label, 'data-knob': p.label,
        class: 'relative isolate inline-flex rounded-full border border-line bg-[#12151b] p-0.5',
        'onUpdate:value': (v: string) => { knobs[p.label] = { value: v }; },
      }, () => [
        h(SegmentedControlIndicator, { class: 'st-seg-ind absolute -z-10 rounded-full bg-lime transition-all duration-200 [&:not([data-visible])]:hidden' }),
        ...(p.options || []).map((o: string) => h(SegmentedControlItem, {
          key: o, value: o, class: 'cursor-pointer rounded-full px-3 py-1 text-[12.5px] font-semibold text-muted transition-colors data-[checked]:text-bg',
        }, () => o)),
      ]),
    ]);
  },
});

// A live preview: CSS properties follow controls by label, e.g. {borderRadius: "Corner radius", hue: "Hue"}.
// Slider → its value with its unit (px by default); switch → on/off (boxShadow gets a real shadow);
// choice → the word; hue → the background colour.
function styleFor(bind: Record<string, string>) {
  const s: Record<string, string> = {};
  for (const [prop, label] of Object.entries(bind || {})) {
    const k = knobs[label];
    if (!k) continue;
    if (prop === 'hue') { s.background = `hsl(${k.value} 85% 62%)`; continue; }
    if (typeof k.value === 'boolean') {
      if (prop === 'boxShadow') s.boxShadow = k.value ? '0 14px 34px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.06)' : 'none';
      else if (prop === 'fontWeight') s.fontWeight = k.value ? '800' : '500';
      else if (prop === 'textTransform') s.textTransform = k.value ? 'uppercase' : 'none';
      continue;
    }
    if (prop === 'textTransform') { s.textTransform = /caps|upper/i.test(String(k.value)) ? 'uppercase' : 'none'; continue; }
    s[prop] = typeof k.value === 'number' ? `${k.value}${k.unit && k.unit !== 'px' ? '' : 'px'}` : String(k.value);
    if (prop === 'borderRadius' && k.value === 'pill') s.borderRadius = '999px';
    if (prop === 'borderRadius' && k.value === 'square') s.borderRadius = '0';
  }
  return s;
}
const Sample: any = vueComponent({
  name: 'KnobSample', props,
  setup(pr) {
    return () => h('div', { class: 'st-in grid min-h-[180px] place-items-center rounded-[14px] border border-dashed border-line bg-[repeating-conic-gradient(#11141a_0_25%,#0d1015_0_50%)] bg-[length:22px_22px] p-6' }, [
      h('div', { id: 'knobSample', class: 'bg-lime px-6 py-3 text-[16px] font-bold text-bg transition-all duration-150', style: styleFor(pr.props.bind) }, pr.props.text),
    ]);
  },
});

const SendValues: any = vueComponent({
  name: 'KnobSend', props,
  data: () => ({ sent: '' }),
  render() {
    const line = knobsLine();
    const done = this.sent === line;
    return h('button', {
      type: 'button', 'data-pick': line,
      class: 'st-in self-start cursor-pointer rounded-full border-0 bg-lime px-[18px] py-2 text-sm font-bold text-bg hover:brightness-95',
      onClick: () => { if (done) return; this.sent = line; import('../composables/canvas').then((m) => m.sendFromCanvas((this.props.label || 'These values') + ': ' + line)); },
    }, done ? 'Sent ✓' : (this.props.label || 'Send these'));
  },
});

export const controlParts = [
  defineComponent({ name: 'Slider', description: 'A real slider the user (or Claude, through the bridge) drags: label, value, min, max, step, unit (e.g. "px"). Its value drives Sample and is sent with SendValues', props: z.object({ label: z.string(), value: z.number(), min: z.number().optional(), max: z.number().optional(), step: z.number().optional(), unit: z.string().optional() }), component: Slider }),
  defineComponent({ name: 'Switch', description: 'An on/off switch with a label', props: z.object({ label: z.string(), checked: z.boolean().optional() }), component: Switch }),
  defineComponent({ name: 'Choice', description: 'A segmented control: pick one of a few words', props: z.object({ label: z.string(), options: z.array(z.string()), value: z.string().optional() }), component: Choice }),
  defineComponent({ name: 'Sample', description: 'A live preview button whose CSS follows controls: bind maps a CSS property (borderRadius, padding, fontSize, letterSpacing, boxShadow, fontWeight, textTransform, or hue for its colour) to a control label', props: z.object({ text: z.string(), bind: z.record(z.string(), z.string()) }), component: Sample }),
  defineComponent({ name: 'SendValues', description: 'A button that sends every control\'s current value to Claude', props: z.object({ label: z.string().optional() }), component: SendValues }),
];

// Keep Claude's picture current: the values go with the page's setup (merged on the server), and a
// new page on the Canvas starts with no controls.
import { watch } from 'vue';
import { post, ui } from '../store';
let t: ReturnType<typeof setTimeout> | undefined;
watch(() => knobsLine(), (line) => { clearTimeout(t); t = setTimeout(() => post('/api/ui-state', { knobs: line }), 150); });
watch(() => ui.canvas.now?.title,  // a new page (a patch of the same page keeps its title)
   () => { for (const k of Object.keys(knobs)) delete knobs[k]; });
