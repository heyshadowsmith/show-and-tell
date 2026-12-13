<script setup lang="ts">
// Your message: typed text (or a drawing's summary), a command you ran, or a clip with its video and
// what you said.
import { computed, ref } from 'vue';
import { clock, fmt, server, type Message } from '../store';

const props = defineProps<{ m: Message }>();
const STATUS: Record<string, [string, string]> = {
  recording: ['Recording', ''], queued: ['Waiting to process', ''], processing: ['Processing', ''],
  claimed: ['On it', 'wait'], answered: ['Seen', 'ok'], saved: ['Your demo · not sent', ''],
  running: ['Running…', 'wait'], error: ['Failed', 'err'],
};
const status = computed<[string, string]>(() => {
  const m = props.m;
  if (m.state === 'error') return ['Failed: ' + (m.error || '').split('\n')[0].slice(0, 120), 'err'];
  let s: [string, string] = m.state === 'ready' ? (server.claudeListening ? ['Sending…', 'wait'] : ['Queued, next up', '']) : (STATUS[m.state || ''] || [m.state || '', '']);
  if (m.kind === 'command' && m.output != null && m.code) s = [`Exit ${m.code} · ` + s[0], 'err'];
  return s;
});
const mode = computed(() => (props.m.video ? 'video' : props.m.state === 'recording' ? 'live' : props.m.state === 'error' ? 'error' : 'busy'));
const info = computed(() => [props.m.take ? 'Demo video' : '', props.m.duration ? fmt(props.m.duration) : '', props.m.shots ? `${props.m.shots} screenshot${props.m.shots === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · '));
const words = computed(() => (props.m.transcript || []).map((t) => t.text).join(' '));
const video = ref<HTMLVideoElement | null>(null);
function playFrom(t: number) { if (video.value) { video.value.currentTime = t; video.value.play(); } }
</script>

<template>
  <article class="msg user">
    <div v-if="m.kind === 'command'" class="bubble cmd"><pre class="line">$ {{ m.text }}</pre><pre class="out">{{ m.output != null ? (m.output.trimEnd() || '(no output)') : '' }}</pre></div>
    <div v-else-if="m.kind !== 'video'" class="bubble">{{ m.text }}</div>
    <div v-else class="clip">
      <div class="media" :data-mode="mode">
        <template v-if="mode === 'video'">
          <video ref="video" controls preload="metadata" playsinline :poster="m.thumb ? `/media/thumb?id=${m.id}` : undefined" :src="`/media/video?id=${m.id}`"></video>
          <a class="dl" :href="`/media/video?id=${m.id}&download=1`" download title="Download this clip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>Download</a>
        </template>
        <div v-else-if="mode === 'live'" class="ph"><span class="live"><span class="live-dot"></span>Recording…</span></div>
        <div v-else-if="mode === 'busy'" class="ph"><svg class="logo-scan" viewBox="0 0 32 32" aria-hidden="true"><path class="lc" d="M6 12V6h6M20 6h6v6M26 20v6h-6M12 26H6v-6"/><rect class="lscan" x="9" y="9" width="14" height="2.4" rx="1.2"/></svg><span>{{ (m.step || 'Processing') + '…' }}</span></div>
        <div v-else class="ph">Couldn't process this clip</div>
      </div>
      <div class="body">
        <template v-if="m.transcript">
          <div class="quote">{{ words ? '“' + words + '”' : 'No speech detected' }}</div>
          <details v-if="m.transcript.length">
            <summary>{{ 'Transcript' + (info ? ' · ' + info : '') }}</summary>
            <ol><li v-for="(t, i) in m.transcript" :key="i" style="cursor:pointer" title="Play from here" @click="playFrom(t.start)"><span>{{ fmt(t.start) }}</span><span>{{ t.text }}</span></li></ol>
          </details>
        </template>
        <div v-else-if="info" class="meta" style="justify-content:flex-start">{{ info }}</div>
      </div>
    </div>
    <div class="meta"><span class="time">{{ clock(m.created) }}</span><span>·</span><span class="st" :data-tone="status[1]">{{ status[0] }}</span></div>
  </article>
</template>
