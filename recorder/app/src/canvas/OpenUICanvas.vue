<script setup lang="ts">
// An OpenUI page on the Canvas, rendered natively (no frame), streaming: the file is read again while
// it grows, and each statement shows up as soon as it's complete. Edits after it's done are picked up
// too (a slower poll). A new page replaces the old one only once its first text has arrived, so the
// Canvas never flashes blank in between.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Renderer, type OpenUIError } from '@openuidev/vue-lang';
import { library } from './library';
import { ui, conn, page } from '../store';

const text = ref<string | null>(null);
const streaming = ref(true);
const errors = ref<OpenUIError[]>([]);
const box = ref<HTMLElement | null>(null);
let version = 0, shown = 0, timer: ReturnType<typeof setTimeout> | undefined, still = 0, alive = true;

// Pushed text (the normal case): it lands the moment the file changes. "Streaming" ends after a quiet second.
let quiet: ReturnType<typeof setTimeout> | undefined;
watch(() => [page.version, page.text] as const, ([v, t]) => {
  if (!v || v !== version) return;
  clearTimeout(timer);  // no need to read the file ourselves
  if (shown !== v) { shown = v; box.value?.scrollTo({ top: 0 }); }
  if (t !== text.value) { text.value = t; streaming.value = true; }
  clearTimeout(quiet);
  quiet = setTimeout(() => { streaming.value = false; }, 1200);
});

// Fallback: read the file (no live stream: an older server, or the stream dropped).
async function read() {
  clearTimeout(timer);
  if (!alive || !version) return;
  if (conn.live && page.version === version) return;  // pushed: nothing to do
  if (document.hidden) { timer = setTimeout(read, 2000); return; }
  const v = version;
  try {
    const r = await fetch('/canvas/?v=' + v, { cache: 'no-store' });
    if (r.ok && v === version) {
      const t = await r.text();
      if (shown !== v) { shown = v; text.value = t; still = 0; streaming.value = true; box.value?.scrollTo({ top: 0 }); }
      else if (t !== text.value) { text.value = t; still = 0; streaming.value = true; }
      else still++;
    }
  } catch { /* try again */ }
  if (still >= 4) streaming.value = false;  // nothing new for a moment: it's done (until edited)
  if (v === version) timer = setTimeout(read, streaming.value ? 300 : 1500);
}
watch(() => ui.canvas.now?.version, (v) => {
  if (!v || v === version) return;
  version = v; still = 0;
  if (page.version === v && page.text) {
    shown = v; text.value = page.text; box.value?.scrollTo({ top: 0 });
    clearTimeout(quiet); quiet = setTimeout(() => { streaming.value = false; }, 1200);  // done unless more arrives
  }
  setTimeout(read, conn.live ? 400 : 0);  // pushed text normally arrives first; read only if it doesn't
}, { immediate: true });
onMounted(() => { if (!text.value) setTimeout(read, conn.live ? 400 : 0); });
onBeforeUnmount(() => { alive = false; clearTimeout(timer); });
</script>

<template>
  <div id="openuiCanvas" ref="box" class="openui-canvas absolute inset-0 overflow-auto bg-bg" :data-streaming="streaming ? '' : undefined">
    <Renderer :response="text" :library="library" :is-streaming="streaming" @error="errors = $event" />
    <ul v-if="errors.length && !streaming" class="openui-errors m-0 list-none px-[34px] pb-6 font-mono text-xs text-rec">
      <li v-for="(e, i) in errors" :key="i">{{ e.message }}</li>
    </ul>
  </div>
</template>
