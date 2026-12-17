<script setup lang="ts">
// Show & Tell's own screen picker (a UI SDK Dialog): your screens and windows with thumbnails, from the
// screen bridge. Picking one shares it at once, in place: no relaunch, no Chrome picker. Without the
// bridge (or permission for it), it explains and offers Chrome's picker instead.
import { computed, ref, watch } from 'vue';
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from '@ui-sdk/vue/dialog';
import { ui, post, toast } from '../store';
import { useNative, chromePicker } from '../composables/recorder';
import { inApp } from '../composables/terminal';

const theirs = inApp ? 'the Mac’s picker' : "Chrome's picker";

type Src = { id: number; name?: string; title?: string; app?: string; w: number; h: number; thumb: string; here?: boolean };
const open = computed({ get: () => ui.screenPicker.open, set: (v: boolean) => { ui.screenPicker.open = v; } });
const state = ref<'loading' | 'list' | 'permission' | 'none'>('loading');
const displays = ref<Src[]>([]), windows = ref<Src[]>([]), busy = ref<string>('');

async function load() {
  state.value = 'loading';
  const j = await fetch('/api/screens').then((r) => r.json()).catch(() => ({ none: 'no answer' }));
  if (j.permission === false) { state.value = 'permission'; return; }
  if (!j.displays) { state.value = 'none'; return; }
  displays.value = j.displays; windows.value = j.windows || []; state.value = 'list';
}
watch(open, (o) => { if (o) load(); });

async function pick(kind: 'display' | 'window', s: Src) {
  const key = kind + s.id;
  if (busy.value) return;
  busy.value = key;
  const name = kind === 'window' ? `${s.title}${s.app && s.app !== s.title ? ' · ' + s.app : ''}` : (s.name || 'Entire screen');
  const r = await post<any>('/api/screen/start', { kind, id: s.id, name });
  busy.value = '';
  if (!r?.url) { toast('Couldn’t share that: ' + (r?.none || 'no answer')); return; }
  await useNative({ url: r.url, name, kind });
  open.value = false;
  toast(kind === 'window' && s.here === false ? `Sharing “${name}”. Switch to its desktop to see it` : `Sharing “${name}”. It’s your default now`);
}
function settings() { post('/api/screen/settings'); }
const img = (t: string) => (t ? 'data:image/jpeg;base64,' + t : '');
const card = 'group flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-xl border border-line bg-[#12151c] p-2 text-left text-ink outline-none transition-colors hover:border-lime focus-visible:border-lime data-[busy]:opacity-60';
</script>

<template>
  <Dialog v-model:open="open">
    <DialogBackdrop class="fixed inset-0 z-[60] bg-black/55 backdrop-blur-[2px] transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0" />
    <DialogContent id="screenPicker" aria-label="Share a screen or window"
      class="fixed left-1/2 top-[8vh] z-[61] flex max-h-[84vh] w-[min(860px,calc(100vw-40px))] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-line bg-panel2 shadow-[0_30px_80px_rgba(0,0,0,.6)] outline-none transition-[opacity,translate] duration-150 data-[starting-style]:-translate-y-1 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0">
      <div class="flex items-center gap-3 border-b border-line px-5 py-3.5">
        <DialogTitle class="m-0 text-[17px] font-bold">Share a screen or window</DialogTitle>
        <span class="text-[13px] text-muted">Change it any time; it's remembered for next time.</span>
        <button type="button" class="ml-auto rounded-lg border-0 bg-transparent px-2 py-1 text-lg leading-none text-muted hover:bg-[#1c2029] hover:text-ink" aria-label="Close" @click="open = false">×</button>
      </div>
      <div class="min-h-0 flex-1 overflow-auto px-5 py-4">
        <!-- while it finds them: placeholder cards in the same layout, shimmering -->
        <div v-if="state === 'loading'" id="spSkeleton" aria-busy="true" aria-label="Finding your screens and windows">
          <div class="st-sk mb-2 h-3 w-16 rounded"></div>
          <div class="mb-5 grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
            <div class="flex flex-col gap-1.5 rounded-xl border border-line bg-[#12151c] p-2"><div class="st-sk aspect-video w-full rounded-lg"></div><div class="st-sk h-3.5 w-1/2 rounded"></div></div>
          </div>
          <div class="st-sk mb-2 h-3 w-20 rounded"></div>
          <div class="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
            <div v-for="i in 6" :key="i" class="flex flex-col gap-1.5 rounded-xl border border-line bg-[#12151c] p-2" :style="{ animationDelay: i * 60 + 'ms' }">
              <div class="st-sk aspect-video w-full rounded-lg"></div><div class="st-sk h-3.5 w-3/4 rounded"></div><div class="st-sk h-2.5 w-1/3 rounded"></div>
            </div>
          </div>
        </div>
        <div v-else-if="state === 'permission'" class="flex flex-col items-start gap-3 py-4 text-sm">
          <b class="text-[15px]">Allow “Show &amp; Tell” to record your screen</b>
          <span class="text-muted">It's the small helper that shares a screen or window without {{ theirs }}. Turn it on in System Settings › Privacy &amp; Security › Screen Recording (macOS may ask you to quit and reopen it), then check again.</span>
          <div class="flex gap-2">
            <button id="spSettings" type="button" class="cursor-pointer rounded-full border-0 bg-lime px-4 py-2 text-sm font-bold text-bg" @click="settings">Open System Settings</button>
            <button type="button" class="cursor-pointer rounded-full border border-line bg-transparent px-4 py-2 text-sm font-semibold text-ink hover:border-lime" @click="load">Check again</button>
          </div>
        </div>
        <p v-else-if="state === 'none'" class="m-0 py-6 text-sm text-muted">The screen helper isn't available here, so {{ theirs }} is the way to share.</p>
        <template v-else>
          <h3 class="m-0 mb-2 text-[11px] font-semibold uppercase tracking-[.08em] text-muted">Screens</h3>
          <div class="mb-5 grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
            <button v-for="s in displays" :key="'d' + s.id" type="button" :class="card" :data-busy="busy === 'display' + s.id ? '' : undefined" data-kind="display" :data-id="s.id" @click="pick('display', s)">
              <img :src="img(s.thumb)" alt="" class="aspect-video w-full rounded-lg bg-black object-contain">
              <span class="truncate px-0.5 text-[13px] font-semibold">{{ s.name }}</span>
            </button>
          </div>
          <h3 v-if="windows.length" class="m-0 mb-2 text-[11px] font-semibold uppercase tracking-[.08em] text-muted">Windows</h3>
          <div class="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
            <button v-for="s in windows" :key="'w' + s.id" type="button" :class="card" :data-busy="busy === 'window' + s.id ? '' : undefined" data-kind="window" :data-id="s.id" @click="pick('window', s)">
              <img :src="img(s.thumb)" alt="" class="aspect-video w-full rounded-lg bg-black object-contain">
              <span class="flex min-w-0 flex-col px-0.5"><b class="truncate text-[13px]">{{ s.title }}</b><small class="truncate text-[11.5px] text-muted">{{ s.app }}<template v-if="s.here === false"> · on another desktop</template></small></span>
            </button>
          </div>
        </template>
      </div>
      <div class="flex items-center border-t border-line px-5 py-2.5 text-xs text-muted">
        <span v-if="ui.screenName">Sharing now: <b class="text-ink">{{ ui.screenName }}</b></span>
        <button id="spChrome" type="button" class="ml-auto cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-xs text-muted underline-offset-2 hover:text-ink hover:underline" @click="open = false; chromePicker()">Use {{ theirs }} instead</button>
      </div>
    </DialogContent>
  </Dialog>
</template>
