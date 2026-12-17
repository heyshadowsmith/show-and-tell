<script setup lang="ts">
// The terminal panel: xterm.js on the app's shell. Drag its top edge to resize it.
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import { bridge, terminal, toggleTerminal } from '../composables/terminal';

const host = ref<HTMLElement | null>(null), dragging = ref(false);
const height = ref(Number(localStorage.getItem('st-term-h')) || 320);
const clampH = (h: number) => Math.round(Math.max(140, Math.min(h, innerHeight - 260)));
const api = bridge!;
const fit = new FitAddon();
const term = new Terminal({
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13, lineHeight: 1.2, scrollback: 10000, cursorBlink: true,
  macOptionClickForcesSelection: true,
  theme: { background: '#0b0d12', foreground: '#e8e6df', cursor: '#c4f141', cursorAccent: '#0b0d12', selectionBackground: '#3d4a1f' },
});
const size = () => ({ cols: term.cols, rows: term.rows });
const offs: (() => void)[] = [];
let watcher: ResizeObserver | undefined;

async function attach() {
  // Output that arrives while the shell's backlog is on its way is in the backlog too: skip it by number.
  let from = Infinity;
  const early: { seq: number; data: string }[] = [];
  offs.push(api.onData((d) => { if (from === Infinity) early.push(d); else if (d.seq > from) term.write(d.data); }));
  const s = await api.open(size());
  term.reset();
  term.write(s.buffer);
  from = s.seq;
  for (const d of early) if (d.seq > from) term.write(d.data);
  terminal.claude = s.claude;
  terminal.ready = true;
  if (s.buffer) {  // back after a reload: a new size makes a full-screen program draw itself again
    api.resize({ cols: term.cols, rows: term.rows - 1 });
    setTimeout(() => api.resize(size()), 60);
  }
}
function refit() { if (terminal.open && host.value?.clientHeight) fit.fit(); }

onMounted(async () => {
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, uri) => { window.open(uri); }));  // the app opens it in the browser
  term.open(host.value!);
  await nextTick();
  refit();
  term.onData((d) => api.write(d));
  term.onResize((s) => api.resize(s));
  watcher = new ResizeObserver(refit);
  watcher.observe(host.value!);
  offs.push(api.onExit(() => { offs.splice(0).forEach((f) => f()); terminal.ready = false; terminal.claude = false; terminal.used = false; toggleTerminal(false); }));
  await attach();
  term.focus();
});
onBeforeUnmount(() => { offs.forEach((f) => f()); watcher?.disconnect(); term.dispose(); });
watch(() => terminal.focus, () => { refit(); term.focus(); });
watch(height, (h) => localStorage.setItem('st-term-h', String(h)));

function drag(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement, y = e.clientY, h = height.value;
  el.setPointerCapture(e.pointerId);
  dragging.value = true;
  const move = (m: PointerEvent) => { height.value = clampH(h + y - m.clientY); };
  el.addEventListener('pointermove', move);
  const done = () => { dragging.value = false; el.removeEventListener('pointermove', move); };
  el.addEventListener('pointerup', done, { once: true });
  el.addEventListener('pointercancel', done, { once: true });
}
</script>

<template>
  <section id="terminal" class="term" aria-label="Terminal" :style="{ height: clampH(height) + 'px' }">
    <div class="term-grip" role="separator" aria-orientation="horizontal" aria-label="Terminal height" tabindex="0" :data-on="dragging ? '' : undefined"
         @pointerdown="drag" @keydown.up.prevent="height = clampH(height + 24)" @keydown.down.prevent="height = clampH(height - 24)"></div>
    <div class="term-bar">
      <b>Terminal</b><span id="termState">{{ terminal.claude ? 'Claude is running here' : 'Type claude to start one that’s connected' }}</span>
      <button type="button" aria-label="Hide the terminal" title="Hide (⌃`). It keeps running" @click="toggleTerminal(false)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </button>
    </div>
    <div ref="host" class="term-host"></div>
  </section>
</template>
