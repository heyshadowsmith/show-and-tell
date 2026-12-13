<script setup lang="ts">
// The dock: Share screen, then the message box and Record ▾; while recording, Discard and Send (with
// the timer). Buttons are UI SDK's Button inside hosts that keep the classic ids (#btnStart > button).
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { Button } from '@ui-sdk/vue/button';
import { ui } from '../store';
import { setup, start, stop, discard, reportDock } from '../composables/recorder';
import { toggleMark } from '../composables/markup';
import { sendText } from '../composables/page';

const s = computed(() => ui.step);
const box = ref<HTMLTextAreaElement | null>(null), startBtn = ref<HTMLElement | null>(null);
const typing = computed(() => ui.composer.trim().length > 0);
function grow() { const t = box.value; if (!t) return; t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; }
watch(() => ui.composer, () => nextTick(grow));
function onKey(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendText(); }
  else if (e.key === 'Escape') box.value?.blur();
}

onMounted(() => {
  // Record's size, so Send (and focus mode's buttons) can match it exactly.
  const host = document.querySelector('#btnStart > button');
  if (host) new ResizeObserver(() => {
    const w = host.getBoundingClientRect().width;
    if (w > 0 && !document.body.hasAttribute('data-focus')) document.documentElement.style.setProperty('--rec-w', w + 'px');
  }).observe(host);
  addEventListener('resize', reportDock);
  document.addEventListener('fullscreenchange', () => setTimeout(reportDock, 350));  // after the layout settles
  new ResizeObserver(() => reportDock()).observe(document.querySelector('aside')!);
});
watch(() => ui.step, (n) => document.body.toggleAttribute('data-rec', n === 3), { immediate: true });
void startBtn;
</script>

<template>
  <div class="controls dock">
    <ui-button id="btnDiscard"><Button data-variant="ghost" :hidden="s !== 3" @click="discard()">Discard</Button></ui-button>
    <ui-button id="btnSetup"><Button data-variant="solid" :hidden="s !== 1" @click="setup()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
      Share screen</Button></ui-button>
    <ui-button id="btnSketch"><Button data-variant="ghost" :hidden="s === 3" :aria-pressed="ui.marking === 'sketch'" aria-label="Sketch" @click="toggleMark('sketch')">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 15c2-4 4-5 5-3s3 1 5-3"/></svg>
    </Button></ui-button>
    <div id="composer" class="composer" :hidden="s === 3" :data-typing="typing ? '' : undefined">
      <textarea id="msgInput" ref="box" v-model="ui.composer" rows="1" placeholder="Say or type what you want…" aria-label="Message" @keydown="onKey"></textarea>
      <button id="btnRound" type="button" class="round" aria-label="Send" title="Send (Enter)" :disabled="!typing" @click="sendText()">
        <svg class="i-send" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
      </button>
    </div>
    <ui-button id="btnStart"><Button ref="startBtn" data-variant="solid" :hidden="s !== 2 || ui.sending" @click="start()">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7" fill="currentColor"/></svg>
      <span id="startLabel">Record</span></Button></ui-button>
    <ui-button id="btnStop"><Button data-variant="solid" :hidden="s !== 3" @click="stop()">
      <svg class="send-mark" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path stroke-width="2.6" d="M5 11V5h6M21 5h6v6M27 21v6h-6M11 27H5v-6"/><g transform="translate(8.2 8.6) scale(.64)" stroke-width="3"><path d="M22 2 11 13M22 2l-7 20-4-9-9-4z"/></g></svg>
      {{ ui.editing ? 'Send edit' : 'Send' }}<span class="rec-time"><i></i><span id="timer">{{ ui.timer }}</span></span></Button></ui-button>
  </div>
  <div v-if="ui.take.countdown" class="take-countdown">{{ ui.take.countdown }}</div>
</template>
