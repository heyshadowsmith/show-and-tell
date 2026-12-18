<script setup lang="ts">
// The thread: your messages and clips, Claude's replies, and "working on it". It stays pinned to the
// bottom while things arrive, until you scroll up yourself.
import { computed, onMounted, ref, watch } from 'vue';
import { ui, server } from '../store';
import { openSwitcher } from '../composables/saved';
import UserMessage from './UserMessage.vue';
import ClaudeMessage from './ClaudeMessage.vue';
import ApprovalCard from './ApprovalCard.vue';
import { terminal } from '../composables/terminal';

const thread = ref<HTMLElement | null>(null);
const visible = computed(() => server.messages);
const working = computed(() => server.messages.some((m) => m.state === 'claimed'));
// The progress log while Claude works: elapsed time, and the last few steps (all, if you ask).
const steps = computed(() => server.progress || []);
const all = ref(false);
watch(() => steps.value.length === 0, (empty) => { if (empty) all.value = false; });
const shownSteps = computed(() => (all.value ? steps.value : steps.value.slice(-6)));
const hidden = computed(() => steps.value.length - shownSteps.value.length);
const now = ref(Date.now() / 1000);
setInterval(() => { now.value = Date.now() / 1000; }, 1000);
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const elapsed = computed(() => (working.value && steps.value.length ? mmss(Math.max(0, now.value - steps.value[0].t)) : ''));
const since = (t: number) => (steps.value.length ? '+' + mmss(Math.max(0, t - steps.value[0].t)) : '');
const latestClaude = computed(() => { const c = server.messages.filter((m) => m.role === 'claude'); return c.length ? c[c.length - 1].id : -1; });

function pin() { const t = thread.value; if (t && ui.pinned) t.scrollTo({ top: t.scrollHeight, behavior: 'instant' as ScrollBehavior }); }
watch(() => ui.pinned, (p) => { if (p) pin(); });
// Any activity (a new message, a clip's progress, Claude's status) brings you down to it.
watch(() => JSON.stringify([server.messages.map((m) => [m.id, m.state, m.step]), server.status, terminal.approvals.map((a) => a.id)]), () => { ui.pinned = true; requestAnimationFrame(pin); });
onMounted(() => {
  const t = thread.value!;
  const grow = new ResizeObserver(pin);
  new ResizeObserver(pin).observe(t);
  new MutationObserver(() => { for (const el of t.children) grow.observe(el); }).observe(t, { childList: true, subtree: false });
  t.addEventListener('load', pin, true);
  t.addEventListener('loadedmetadata', pin, true);
  t.addEventListener('scroll', () => { ui.pinned = t.scrollHeight - t.scrollTop - t.clientHeight <= 40; }, { passive: true });
});
</script>

<template>
  <div id="thread" ref="thread" class="thread" aria-live="polite">
    <div id="welcome" class="welcome" :style="{ display: server.messages.length ? 'none' : '' }">
      <svg class="welcome-logo" viewBox="0 0 32 32" aria-hidden="true"><path class="lc" d="M6 12V6h6M20 6h6v6M26 20v6h-6M12 26H6v-6"/><rect class="lb b1" x="10.4" y="13" width="2.4" height="6" rx="1.2"/><rect class="lb b2" x="14.8" y="10" width="2.4" height="12" rx="1.2"/><rect class="lb b3" x="19.2" y="12" width="2.4" height="8" rx="1.2"/></svg>
      <h3>Your conversation lands here</h3>
      <ol class="how">
        <li><span>1</span><div><span><b>Record</b> a clip</span><small><kbd>⌥</kbd><kbd>Space</kbd> from any app</small></div></li>
        <li><span>2</span><div><span><b>Point</b> and talk</span><small>"make <i>this</i> bigger"</small></div></li>
        <li><span>3</span><div><span><b>Send</b>, and get a reply</span><small>and see it on the Canvas</small></div></li>
      </ol>
      <p class="how-sub">While you record</p>
      <ul class="tools-grid">
        <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 4 7 17 2.5-7.5L21 11z"/></svg><div><b>Point and ask</b><small>Click or hold still and say "this"</small></div></li>
        <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg><div><b>Draw on screen</b><small><kbd>⌥</kbd><kbd>D</kbd> to circle or underline</small></div></li>
        <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2 11 13M22 2l-7 20-4-9-9-4z"/></svg><div><b>Send from anywhere</b><small><kbd>⌥</kbd><kbd>Space</kbd> or <kbd>⌥</kbd><kbd>R</kbd> in any app</small></div></li>
      </ul>
      <p class="how-sub">Anytime</p>
      <ul class="tools-grid">
        <li id="openSaved" class="tool-link" role="button" tabindex="0" @click="openSwitcher" @keydown.enter.prevent="openSwitcher" @keydown.space.prevent="openSwitcher">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6L12 16.8 6.6 19.6l1.1-6L3.2 9.4l6.1-.8z"/></svg><div><b>Open saved things</b><small><kbd>⌘</kbd><kbd>K</kbd> to bring one back</small></div>
        </li>
      </ul>
    </div>
    <template v-for="m in visible" :key="m.id">
      <ClaudeMessage v-if="m.role === 'claude'" :m="m" :latest="m.id === latestClaude" />
      <UserMessage v-else :m="m" />
    </template>
    <ApprovalCard v-for="a in terminal.approvals" :key="a.id" :a="a" />
    <div id="working" class="working" :data-show="working ? '' : undefined">
      <svg class="logo-live" viewBox="0 0 32 32" aria-hidden="true"><path class="lc" d="M6 12V6h6M20 6h6v6M26 20v6h-6M12 26H6v-6"/><rect class="lb b1" x="10.4" y="10" width="2.4" height="12" rx="1.2"/><rect class="lb b2" x="14.8" y="10" width="2.4" height="12" rx="1.2"/><rect class="lb b3" x="19.2" y="10" width="2.4" height="12" rx="1.2"/></svg>
      <span id="workingText">{{ server.status || 'Working on it…' }}</span>
      <span v-if="elapsed" class="ml-auto pl-3 font-mono text-[11px] text-muted">{{ elapsed }}</span>
    </div>
    <!-- The progress log: every step Claude posts while it works, newest last (older ones fold away). -->
    <ol v-if="working && steps.length > 1" id="progressLog" class="m-0 mb-2 ml-3 list-none border-l border-line py-0.5 pl-4">
      <li v-if="hidden" class="py-0.5 text-[11.5px] text-muted">
        <button type="button" class="cursor-pointer border-0 bg-transparent p-0 text-[11.5px] text-muted underline-offset-2 hover:text-ink hover:underline" @click="all = true">+ {{ hidden }} earlier step{{ hidden === 1 ? '' : 's' }}</button>
      </li>
      <li v-for="(s, i) in shownSteps" :key="s.t" class="st-step relative py-[3px] text-[12.5px] leading-snug"
          :class="i === shownSteps.length - 1 ? 'text-ink' : 'text-muted'">
        <i class="absolute -left-[21px] top-[9px] block h-[9px] w-[9px] rounded-full border-2 border-bg"
           :class="i === shownSteps.length - 1 ? 'animate-pulse bg-lime' : 'bg-[#3a4150]'"></i>
        {{ s.text }}<span class="ml-2 font-mono text-[10.5px] text-muted">{{ since(s.t) }}</span>
      </li>
    </ol>
  </div>
</template>
