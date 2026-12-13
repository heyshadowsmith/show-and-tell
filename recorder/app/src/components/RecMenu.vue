<script setup lang="ts">
// Record ▾: how you record, as a UI SDK Menu (keyboard, focus and dismissal handled by UI SDK).
// Screen › Change, Camera (a submenu: on/off and which camera), Hands-free, and the demo take.
import { computed, ref } from 'vue';
import {
  Menu, MenuCheckboxItem, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIndicator,
  MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger,
} from '@ui-sdk/vue/menu';
import { ui } from '../store';
import { reopenWithPicker, setHandsFree, toggleTake, takeRunning, screenTrack } from '../composables/recorder';
import { camLabel, loadCams, pickCam, toggleCam } from '../composables/camera';
import { voice, setVoice } from '../composables/voice';

const open = computed({ get: () => ui.recMenu.open, set: (v: boolean) => { ui.recMenu.open = v; } });
const shared = computed(() => { void ui.step; const t = screenTrack(); return t ? ((t.label || '').replace(/^screen:.*$/i, '') || 'Your screen') : 'Not shared'; });
const camNow = computed(() => { void ui.cam.on; void ui.cam.name; return camLabel(); });
const takeOn = computed(() => { void ui.take.on; return takeRunning(); });
const current = computed(() => ui.camMenu.rows.find((r) => r.checked)?.value || '');
const loaded = ref(false);
async function onCamSub(o: boolean) { if (o) { await loadCams(); loaded.value = true; } }

const item = 'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-ink outline-none data-[highlighted]:bg-[#1c2029]';
const icon = 'h-4 w-4 flex-none text-muted';
const value = 'ml-auto max-w-[62%] truncate pl-3 text-[13px] font-normal text-muted';
const sw = 'relative ml-auto h-[17px] w-[30px] flex-none rounded-full bg-[#262d3a] after:absolute after:left-[2px] after:top-[2px] after:h-[13px] after:w-[13px] after:rounded-full after:bg-ink after:transition-[left] after:duration-150';
const swOn = 'bg-lime after:left-[15px] after:bg-bg';
const panel = 'z-[60] min-w-[320px] rounded-xl border border-line bg-panel2 p-1.5 shadow-[0_18px_50px_rgba(0,0,0,.55)] outline-none transition-[opacity,translate] duration-150 data-[starting-style]:translate-y-1 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0';
</script>

<template>
  <Menu v-model:open="open">
    <MenuTrigger id="btnRecMenu" class="rec-caret" :hidden="ui.step !== 2" title="Recording set-up: screen, camera, hands-free, demo" aria-label="Recording set-up">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
    </MenuTrigger>
    <MenuContent id="recMenu" side="top" align="end" :side-offset="10" :collision-padding="12" :class="panel">
      <MenuGroup>
        <MenuGroupLabel class="px-2.5 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[.08em] text-muted">Recording</MenuGroupLabel>
        <MenuItem value="screen" :class="item" class="row" @select="() => { reopenWithPicker(); }">
          <svg :class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
          <span>Screen</span><span :class="value">{{ shared }} · Change</span>
        </MenuItem>
        <MenuSub @open-change="onCamSub">
          <MenuSubTrigger :class="item" class="row">
            <svg :class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 10l5-3v10l-5-3z"/><rect x="3" y="6" width="12" height="12" rx="2"/></svg>
            <span>Camera</span><span :class="value" data-cam-v>{{ camNow }} ›</span>
          </MenuSubTrigger>
          <MenuSubContent id="camMenu" :side-offset="6" :collision-padding="12" :class="panel">
            <MenuCheckboxItem value="camera-on" :checked="ui.cam.on" :class="item" :close-on-select="false" @checked-change="() => { toggleCam(); }">
              <span>Camera on</span><span :class="[sw, ui.cam.on && swOn]" role="presentation"></span>
            </MenuCheckboxItem>
            <MenuSeparator class="my-1 h-px bg-line" />
            <MenuRadioGroup :value="current" @value-change="(v: string) => { const r = ui.camMenu.rows.find((x) => x.value === v); if (r) pickCam(r.value, r.name); }">
              <MenuGroupLabel class="hd px-2.5 pb-1 pt-1 text-[10.5px] font-semibold uppercase tracking-[.08em] text-muted">Camera source</MenuGroupLabel>
              <MenuRadioItem v-for="r in ui.camMenu.rows" :key="r.value" :value="r.value" :class="item">
                <svg v-if="r.icon === 'phone'" :class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/></svg>
                <svg v-else :class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 10l5-3v10l-5-3z"/><rect x="3" y="6" width="12" height="12" rx="2"/></svg>
                <span class="flex flex-col">{{ r.name }}<small v-if="r.note" class="text-[11px] font-normal text-muted">{{ r.note }}</small></span>
                <MenuItemIndicator class="ml-auto text-lime">✓</MenuItemIndicator>
              </MenuRadioItem>
            </MenuRadioGroup>
            <div v-if="loaded && !ui.camMenu.rows.length" class="tip px-2.5 py-1.5 text-[12.5px] text-muted">No cameras found.</div>
            <div class="tip max-w-[300px] px-2.5 pb-1.5 pt-1 text-[12px] leading-snug text-muted">{{ ui.camMenu.tip }}</div>
          </MenuSubContent>
        </MenuSub>
        <MenuCheckboxItem value="hands-free" :checked="ui.handsFree" :class="item" class="row" @checked-change="(c: boolean) => setHandsFree(c)">
          <svg :class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v5h-5"/></svg>
          <span>Hands-free</span><span :class="[sw, ui.handsFree && swOn]" role="presentation"></span>
        </MenuCheckboxItem>
        <MenuCheckboxItem value="voice" :checked="voice.on" :class="item" class="row" @checked-change="(c: boolean) => setVoice(c)">
          <svg :class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>
          <span>Read replies aloud</span><span :class="[sw, voice.on && swOn]" role="presentation"></span>
        </MenuCheckboxItem>
        <MenuItem value="demo" :class="item" class="row" @select="() => { toggleTake(); }">
          <svg :class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18M3 15h18M8 5v4M16 5v4M8 15v4M16 15v4"/></svg>
          <span>{{ takeOn ? 'Stop the demo take' : 'Record a demo take' }}</span>
        </MenuItem>
      </MenuGroup>
    </MenuContent>
  </Menu>
</template>
