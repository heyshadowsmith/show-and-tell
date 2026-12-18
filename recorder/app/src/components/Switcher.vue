<script setup lang="ts">
// ⌘K: the quick switcher for saved things, as a UI SDK Dialog (focus trap, Escape, outside press).
import { computed, watch } from 'vue';
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from '@ui-sdk/vue/dialog';
import DialogX from './DialogX.vue';
import { ui } from '../store';
import { swList, ago, swOpen, swRemove } from '../composables/saved';

const open = computed({ get: () => ui.switcher.open, set: (v: boolean) => { ui.switcher.open = v; } });
const list = computed(swList);
watch(() => ui.switcher.filter, () => { ui.switcher.sel = 0; });
const initial = (t: string) => (t.match(/[A-Za-z0-9]/) || ['•'])[0].toUpperCase();
function onKey(e: KeyboardEvent) {
  const n = list.value.length;
  if (e.key === 'ArrowDown') { e.preventDefault(); ui.switcher.sel = Math.min(n - 1, ui.switcher.sel + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); ui.switcher.sel = Math.max(0, ui.switcher.sel - 1); }
  else if (e.key === 'Enter') { e.preventDefault(); const it = list.value[ui.switcher.sel]; if (it) swOpen(it.id); }
}
const kbd = 'rounded border border-line px-1 font-mono text-[10.5px] text-muted';
</script>

<template>
  <Dialog v-model:open="open">
    <DialogBackdrop class="fixed inset-0 z-[60] bg-black/55 backdrop-blur-[2px] transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0" />
    <DialogContent id="switcher" initial-focus="#swFilter" aria-label="Open a saved thing"
      class="fixed left-1/2 top-[14vh] z-[61] w-[min(620px,calc(100vw-40px))] -translate-x-1/2 overflow-hidden rounded-2xl border border-line bg-panel2 shadow-[0_30px_80px_rgba(0,0,0,.6)] outline-none transition-[opacity,translate] duration-150 data-[starting-style]:-translate-y-1 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0">
      <DialogTitle class="sr-only">Open a saved thing</DialogTitle>
      <div class="flex items-center gap-2.5 border-b border-line px-4 py-3">
        <svg class="h-[18px] w-[18px] text-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
        <input id="swFilter" v-model="ui.switcher.filter" placeholder="Open a saved thing…" autocomplete="off" spellcheck="false"
          class="flex-1 border-0 bg-transparent text-[15px] text-ink outline-none placeholder:text-muted" @keydown="onKey">
        <DialogX />
      </div>
      <ul id="swList" class="m-0 max-h-[50vh] list-none overflow-auto p-1.5" role="listbox">
        <li v-for="(it, i) in list" :key="it.id" class="sw-item flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 aria-selected:bg-[#1c2029]"
            role="option" :aria-selected="i === ui.switcher.sel" :data-id="it.id" @mouseenter="ui.switcher.sel = i" @click="swOpen(it.id)">
          <span class="grid h-8 w-8 flex-none place-items-center rounded-lg bg-[#1c2029] font-bold text-lime">{{ it.url ? '↗' : initial(it.title) }}</span>
          <span class="flex min-w-0 flex-1 flex-col"><b class="truncate text-sm text-ink">{{ it.title }}</b><span class="truncate text-xs text-muted">{{ it.url || it.file || '' }} · saved {{ ago(it.saved) }}</span></span>
          <button type="button" class="sw-del rounded-md border-0 bg-transparent px-2 py-1 text-sm text-muted hover:bg-[#262d3a] hover:text-ink data-[confirm]:bg-rec data-[confirm]:text-white"
                  title="Remove from saved" aria-label="Remove" :data-confirm="ui.switcher.confirm === it.id ? '' : undefined"
                  @click.stop="swRemove(it.id)">{{ ui.switcher.confirm === it.id ? 'Remove?' : '×' }}</button>
        </li>
        <li v-if="!list.length" class="sw-empty px-3 py-6 text-center text-sm text-muted">{{ ui.switcher.items.length ? 'Nothing matches.' : 'Nothing saved yet. Press ☆ Save while something is on the Canvas.' }}</li>
      </ul>
      <div class="flex gap-4 border-t border-line px-4 py-2 text-xs text-muted">
        <span><kbd :class="kbd">↑</kbd><kbd :class="kbd">↓</kbd> choose</span><span><kbd :class="kbd">↵</kbd> open</span><span>× twice to remove</span><span><kbd :class="kbd">esc</kbd> close</span>
        <span class="ml-auto">☆ Save keeps what's on the Canvas</span>
      </div>
    </DialogContent>
  </Dialog>
</template>
