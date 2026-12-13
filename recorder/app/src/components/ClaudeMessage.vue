<script setup lang="ts">
import { voice, hush } from '../composables/voice';
// A reply from Claude: Markdown (a small, safe subset), and a clip when Claude shows you back.
import { computed, onMounted, ref } from 'vue';
import { clock, ui, type Message } from '../store';
import { markdown } from '../lib/markdown';

const props = defineProps<{ m: Message; latest: boolean }>();
const html = computed(() => markdown(props.m.text || ''));
const fresh = ref(false);
const took = computed(() => {
  const s = props.m.steps || [];
  const secs = s.length ? Math.max(0, props.m.created - s[0].t) : 0;
  return secs >= 60 ? `${Math.round(secs / 60)} min` : `${Math.round(secs)} s`;
});
onMounted(() => { if (ui.loaded) { fresh.value = true; setTimeout(() => { fresh.value = false; }, 1200); } });
</script>

<template>
  <article class="msg claude" :class="{ latest, fresh }">
    <div class="who"><svg class="reply-mark" viewBox="0 0 32 32" aria-hidden="true"><path class="lc" d="M6 12V6h6M20 6h6v6M26 20v6h-6M12 26H6v-6"/><rect class="lb" x="10.4" y="13" width="2.4" height="6" rx="1.2"/><rect class="lb" x="14.8" y="10" width="2.4" height="12" rx="1.2"/><rect class="lb" x="19.2" y="12" width="2.4" height="8" rx="1.2"/></svg><span>Reply · <span class="time">{{ clock(m.created) }}</span></span></div>
    <div v-if="m.video" class="demo-clip"><video controls preload="metadata" playsinline :src="`/media/video?id=${m.id}`"></video></div>
    <div class="bubble" v-html="html"></div>
    <div v-if="voice.speakingId === m.id" class="st-say mt-1.5 flex items-start gap-2 rounded-lg border border-lime/25 bg-lime/[.06] px-2.5 py-1.5 text-[12.5px] leading-snug">
      <span class="st-say-wave mt-[3px] flex h-3 flex-none items-end gap-[2px]" aria-hidden="true"><i></i><i></i><i></i></span>
      <span class="min-w-0 flex-1 text-muted">{{ voice.before }}<b class="font-semibold text-lime">{{ voice.word }}</b>{{ voice.after }}</span>
      <button type="button" class="flex-none cursor-pointer rounded-full border-0 bg-transparent px-1.5 text-[11.5px] font-semibold text-muted hover:text-ink" title="Stop reading (Esc)" @click="hush()">Stop</button>
    </div>
    <details v-if="m.steps && m.steps.length" class="st-steps mt-1.5 text-[12px] text-muted">
      <summary class="cursor-pointer select-none hover:text-ink">{{ m.steps.length }} step{{ m.steps.length === 1 ? '' : 's' }} · {{ took }}</summary>
      <ol class="m-0 mt-1 list-decimal pl-5"><li v-for="s in m.steps" :key="s.t" class="py-px">{{ s.text }}</li></ol>
    </details>
  </article>
</template>
