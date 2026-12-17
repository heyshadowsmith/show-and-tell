<script setup lang="ts">
// The header: the logo, the demo-take pill, and the Canvas toolbar (draw, sketch, focus, save).
import { computed } from 'vue';
import { ui } from '../store';
import { toggleMark } from '../composables/markup';
import { toggleFocus } from '../composables/page';
import { saveCanvas } from '../composables/saved';
import { inApp, terminal, toggleTerminal } from '../composables/terminal';
import Tip from './Tip.vue';

const hasPage = computed(() => !!ui.canvas.now);
const lit = (on: boolean) => (on ? { color: 'var(--ui-primary)', borderColor: 'var(--ui-primary)' } : undefined);
</script>

<template>
  <div class="head">
    <h1><svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#0b0d12"/><path class="lc" d="M6 12V6h6M20 6h6v6M26 20v6h-6M12 26H6v-6" fill="none" stroke="#c4f141" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><g fill="#c4f141"><rect class="lb b1" x="10.4" y="13" width="2.4" height="6" rx="1.2"/><rect class="lb b2" x="14.8" y="10" width="2.4" height="12" rx="1.2"/><rect class="lb b3" x="19.2" y="12" width="2.4" height="8" rx="1.2"/></g><circle class="lrec" cx="16" cy="16" r="5"/><rect class="lscan" x="9" y="9" width="14" height="2.4" rx="1.2"/></svg>Show &amp; Tell</h1>
    <span id="takePill" class="take-pill" title="Recording a demo" :data-on="ui.take.on ? '' : undefined"><i></i>Demo <span id="takeTime">{{ ui.take.time }}</span></span>
    <div class="head-actions">
      <div class="head-tools" role="toolbar" aria-label="Canvas tools">
        <Tip text="Draw on the Canvas" v-slot="{ props }">
          <button v-bind="props" v-show="hasPage" id="hdMark" type="button" class="ht" aria-label="Draw on the Canvas"
                :style="lit(ui.marking === 'markup')" @click="toggleMark('markup')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>
        </button>
        </Tip>
        <Tip text="Sketch" v-slot="{ props }">
          <button v-bind="props" v-show="ui.step !== 3" id="hdSketch" type="button" class="ht" aria-label="Sketch"
                :style="lit(ui.marking === 'sketch')" @click="toggleMark('sketch')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 15c2-4 4-5 5-3s3 1 5-3"/></svg>
        </button>
        </Tip>
        <Tip text="Focus mode" v-slot="{ props }">
          <button v-bind="props" v-show="hasPage" id="hdFull" type="button" class="ht" aria-label="Focus mode" @click="toggleFocus">
          <svg class="i-enter" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>
        </button>
        </Tip>
        <Tip :text="ui.saved ? 'Saved · ⌘K to open' : 'Save'" v-slot="{ props }">
          <button v-bind="props" v-show="!!ui.canvas.now" id="btnSave" type="button" class="ht" aria-label="Save"
                :data-saved="ui.saved ? '' : undefined" @click="saveCanvas">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6L12 16.8 6.6 19.6l1.1-6L3.2 9.4l6.1-.8z"/></svg>
          <span id="saveLabel" class="sr-only">{{ ui.saved ? 'Saved' : 'Save' }}</span>
        </button>
        </Tip>
        <Tip v-if="inApp" text="Terminal (⌃`)" v-slot="{ props }">
          <button v-bind="props" id="hdTerm" type="button" class="ht" aria-label="Terminal" :aria-pressed="terminal.open" :style="lit(terminal.open)" @click="toggleTerminal()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/></svg>
          </button>
        </Tip>
      </div>
    </div>
  </div>
</template>
