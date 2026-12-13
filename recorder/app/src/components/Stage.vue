<script setup lang="ts">
// The stage: what's on the Canvas (an HTML page in a sandboxed frame, a live URL, or an OpenUI page
// rendered natively), the drawing layers over it, and the empty states.
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue';
import { ui, server, poll, post } from '../store';
import { bindFrame, canvasSrc, frameLoaded, isOpenUI, setTab } from '../composables/canvas';
import { markSend, markClear, markStop, toggleMark } from '../composables/markup';
import { toggleFocus } from '../composables/page';
import { lattice } from '../composables/lattice';
// The OpenUI renderer, its library and zod load on first use, so the recorder's first paint is lighter.
const OpenUICanvas = defineAsyncComponent(() => import('../canvas/OpenUICanvas.vue'));

const stage = ref<HTMLElement | null>(null), field = ref<HTMLElement | null>(null), frame = ref<HTMLIFrameElement | null>(null);
onMounted(() => {
  bindFrame(frame.value);
  if (stage.value && field.value) lattice(stage.value, field.value);
  // warm the OpenUI chunk once the page is idle, so the first OpenUI page doesn't wait for it
  (window.requestIdleCallback || ((f: () => void) => setTimeout(f, 1500)))(() => { import('../canvas/OpenUICanvas.vue'); });
});

const openui = computed(() => isOpenUI(ui.canvas.now));
const src = computed(() => (openui.value ? '' : canvasSrc()));
// Pages Claude wrote run sandboxed with no access to this page's API. A URL (your own app) is
// another origin anyway, so it keeps its own storage and cookies.
const sandbox = computed(() => (ui.canvas.now?.url ? 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals' : 'allow-scripts allow-popups allow-popups-to-escape-sandbox'));
watch(src, (s) => { if (frame.value) { if (s) frame.value.src = s; else frame.value.removeAttribute('src'); } });

const marks = computed(() => (server.points?.marks || []).filter((m) => m.x != null));

// The instant skeleton: from the moment Claude picks up your message until something new lands on the
// Canvas, the stage shows it's on it (and, on an empty Canvas, the shape of what's coming).
const working = computed(() => server.messages.some((m) => m.state === 'claimed'));
const since = ref(0);
// Each message Claude picks up starts it again (even while it's still on an earlier one).
const claimedIds = computed(() => server.messages.filter((m) => m.state === 'claimed').map((m) => m.id).join(','));
watch(claimedIds, (now, before) => {
  const fresh = now.split(',').filter((id) => id && !(before || '').split(',').includes(id));
  if (fresh.length) since.value = ui.canvas.version;
}, { immediate: true });
const thinking = computed(() => working.value && ui.canvas.version === since.value && !ui.marking);
// What you said last (typed, or a clip's transcript), for the thinking view.
const words = computed(() => {
  const m = [...server.messages].reverse().find((x) => x.role === 'user' && x.state === 'claimed');
  const t = m ? (m.kind === 'video' ? (m.transcript || []).map((s) => s.text).join(' ') : (m.text || '')) : '';
  const all = t.replace(/^From the Canvas \([^)]*\):\s*/, '').trim().split(/\s+/).filter(Boolean);
  return all.length > 40 ? [...all.slice(0, 40), '…'] : all;
});
const TRIES: [string, string][] = [
  ['Show me three directions for a landing page hero, side by side, so I can pick one.', 'Three hero designs to pick from'],
  ['Make a plan for adding dark mode to my app, as cards I can start or skip.', 'A plan I can start or skip'],
  ['Build a tiny pomodoro timer and run it here so I can play with it.', 'A tiny app, running live'],
  ['Wireframe a settings page with a few layout options I can pick from.', 'Wireframe a settings page'],
  ['Draw a diagram of how my current project fits together, with numbered boxes I can point at.', 'Diagram how my app fits together'],
  ['Give me five headline options for my homepage, side by side, with Pick buttons.', 'Five headlines for my homepage'],
  ['Make a few color palettes that go with my logo and show them on swatches I can pick from.', 'A color palette from my logo'],
  ['Show me the code behind what I point at next, highlighted, and explain it.', 'Explain this code, highlighted'],
  ["I'm going to show you a bug on my screen. Find it and show me where it comes from.", 'Find the bug on my screen'],
  ['Show me three ways to make a primary button feel more clickable, as options.', 'Make this button feel clickable'],
  ['Design a three-tier pricing table and show me two variations to pick from.', 'A pricing table, three tiers'],
  ['Load my app on the Canvas and record a short demo of its main flow for me.', 'Demo my app for me'],
  ['Put two layouts for my dashboard side by side so I can compare and pick.', 'Compare two layouts'],
  ["I'll draw a rough layout on screen. Turn it into a real page on the Canvas.", 'Turn my sketch into a page'],
];
// A starter goes straight to Claude. It's disabled only while it's being sent (so a double click
// doesn't send it twice), then it works again: you can ask for the same thing after a Clear.
const sending = ref(new Set<string>());
async function tryOne(text: string) {
  if (sending.value.has(text)) return;
  sending.value.add(text);
  try { await post('/api/text', { text }); poll(); } finally { sending.value.delete(text); }
}
</script>

<template>
  <div id="stage" ref="stage" class="stage" data-view="canvas" :data-shared="ui.shared ? '' : undefined"
       :data-has-source="ui.canvas.hasSource ? '' : undefined" :data-openui="openui ? '' : undefined"
       :data-thinking="thinking && !ui.canvas.now ? '' : undefined">
    <div id="empty" class="empty" :style="{ display: ui.shared ? 'none' : '' }">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
      <div>Click <b>Share screen</b> once. It stays shared for the whole conversation.</div>
    </div>
    <video id="screen" autoplay muted playsinline></video>
    <iframe id="canvas" ref="frame" :title="ui.canvas.now?.title || 'Canvas'" :sandbox="sandbox"
            :data-swapping="ui.canvas.swapping ? '' : undefined" @load="frameLoaded"></iframe>
    <OpenUICanvas v-if="openui" />
    <div id="canvasTabs" class="canvas-tabs" role="tablist" aria-label="Canvas view">
      <button type="button" role="tab" data-tab="preview" :aria-selected="ui.canvas.tab === 'preview'" @click="setTab('preview')">Preview</button>
      <button type="button" role="tab" data-tab="code" :aria-selected="ui.canvas.tab === 'code'" @click="setTab('code')">Code</button>
    </div>
    <div id="markLayer" class="mark-layer"></div>
    <div id="sketchLayer" class="mark-layer sketch-layer"></div>
    <div id="markBar" class="mark-bar" role="toolbar" aria-label="Drawing on the Canvas">
      <button id="markSend" type="button" class="go" title="Send it (⌘Enter). Text in the message box goes with it" @click="markSend">{{ ui.marking === 'sketch' ? 'Send sketch' : 'Send drawing' }}</button>
      <button id="markClear" type="button" title="Erase everything you drew" @click="markClear">Clear</button>
      <button id="markDone" type="button" title="Stop drawing (Esc)" @click="markStop">Done</button>
      <span id="markHint">{{ ui.marking === 'sketch' ? 'Sketch an idea, layout or flow, then send' : 'Draw on the page, then send' }}</span>
    </div>
    <button id="btnMark" type="button" class="fs-btn mark-btn" aria-label="Draw on the Canvas" :aria-pressed="ui.marking === 'markup'" @click="toggleMark('markup')"></button>
    <button id="btnFull" type="button" class="fs-btn" :aria-label="ui.focus ? 'Leave focus mode' : 'Focus mode'"
            :title="ui.focus ? 'Leave focus mode (Esc)' : 'Focus mode: Canvas fullscreen, just the Record button'" @click="toggleFocus">
      <svg class="i-enter" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>
      <svg class="i-exit" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>
    </button>
    <div class="maker canvas-maker">Made by <a href="https://shadowsmith.com" target="_blank" rel="noopener">Shadow Smith</a> with only his spacebar and voice.</div>
    <div id="field" ref="field" class="field" aria-hidden="true"><canvas></canvas></div>
    <div id="canvasEmpty" class="empty canvas-empty">
      <h2 class="cta">What should we make?</h2>
      <p class="cta-sub">Press <kbd>Space</kbd> to record, point at anything and say what you want, or pick one below. Whatever gets made lands right here.</p>
      <div class="tries" aria-label="Try one">
        <button v-for="[text, label] in TRIES" :key="text" type="button" :data-try="text" :disabled="sending.has(text)" @click="tryOne(text)">{{ label }}</button>
      </div>
    </div>
    <div v-if="thinking" id="stageThinking" class="pointer-events-none absolute inset-0 z-[5]" aria-live="polite">
      <div class="absolute inset-x-0 top-0 h-[3px] overflow-hidden bg-lime/10"><i class="st-shimmer absolute inset-y-0 block w-1/3 bg-lime"></i></div>
      <!-- On an empty Canvas: your own words, lit up as they're read, and what Claude is doing. No boxes:
           nothing here promises the shape of what's coming. -->
      <div v-if="!ui.canvas.now" class="st-fade absolute inset-0 grid place-items-center px-12">
        <div class="flex max-w-[720px] flex-col items-center gap-6 text-center">
          <svg class="st-scan h-14 w-14" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M6 12V6h6M20 6h6v6M26 20v6h-6M12 26H6v-6" fill="none" stroke="#c4f141" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            <rect class="st-scanline" x="8" y="8" width="16" height="1.6" rx=".8" fill="#c4f141"/>
          </svg>
          <p v-if="words.length" class="m-0 text-[22px] leading-relaxed">
            <span v-for="(w, i) in words" :key="i" class="st-read mr-[.3em] inline-block" :style="{ animationDelay: Math.min(i * 90, 4000) + 'ms' }">{{ w }}</span>
          </p>
          <p class="st-status m-0 font-mono text-[12.5px] tracking-wide text-muted">{{ server.status || 'thinking it through' }}<span class="st-dots"></span></p>
        </div>
      </div>
    </div>
    <div id="toast" class="toast" role="status" :data-show="ui.toast.show ? '' : undefined">{{ ui.toast.text }}</div>
    <div id="marks" class="marks">
      <div v-for="(m, i) in marks" :key="i" class="pmark" :style="{ left: m.x + '%', top: m.y + '%' }"><b v-if="m.label">{{ m.label }}</b></div>
    </div>
  </div>
</template>
