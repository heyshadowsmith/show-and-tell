<script setup lang="ts">
// Which camera (the Mac's, an iPhone, …): a small UI SDK Menu from the button on the camera preview.
// The camera itself is switched on and off from the conversation header.
import { computed, mergeProps, ref } from 'vue';
import Tip from './Tip.vue';
import { Menu, MenuContent, MenuGroupLabel, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '@ui-sdk/vue/menu';
import { ui } from '../store';
import { loadCams, pickCam } from '../composables/camera';

const open = ref(false), loaded = ref(false);
const current = computed(() => ui.camMenu.rows.find((r) => r.checked)?.value || '');
async function onOpen(o: boolean) { open.value = o; if (o) { await loadCams(); loaded.value = true; } }
const item = 'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-ink outline-none data-[highlighted]:bg-[#1c2029]';
const icon = 'h-4 w-4 flex-none text-muted';
</script>

<template>
  <Menu :open="open" @open-change="onOpen">
    <Tip text="Switch camera" side="left" v-slot="{ props: tip }">
      <MenuTrigger>
        <template #render="{ props: menu }">
          <button v-bind="mergeProps(tip, menu)" id="btnCamPick" type="button" class="cam-pick" aria-label="Switch camera">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h13l-3.5-3.5M20 15H7l3.5 3.5"/></svg>
          </button>
        </template>
      </MenuTrigger>
    </Tip>
    <MenuContent id="camMenu" side="bottom" align="end" :side-offset="6" :collision-padding="12"
      class="z-[60] min-w-[280px] rounded-xl border border-line bg-panel2 p-1.5 shadow-[0_18px_50px_rgba(0,0,0,.55)] outline-none">
      <MenuRadioGroup :value="current" @value-change="(v: string) => { const r = ui.camMenu.rows.find((x) => x.value === v); if (r) pickCam(r.value, r.name); }">
        <MenuGroupLabel class="px-2.5 pb-1 pt-1 text-[10.5px] font-semibold uppercase tracking-[.08em] text-muted">Camera source</MenuGroupLabel>
        <MenuRadioItem v-for="r in ui.camMenu.rows" :key="r.value" :value="r.value" :class="item">
          <svg v-if="r.icon === 'phone'" :class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/></svg>
          <svg v-else :class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 10l5-3v10l-5-3z"/><rect x="3" y="6" width="12" height="12" rx="2"/></svg>
          <span class="flex flex-col">{{ r.name }}<small v-if="r.note" class="text-[11px] font-normal text-muted">{{ r.note }}</small></span>
          <MenuItemIndicator class="ml-auto text-lime">✓</MenuItemIndicator>
        </MenuRadioItem>
      </MenuRadioGroup>
      <div v-if="loaded && !ui.camMenu.rows.length" class="px-2.5 py-1.5 text-[12.5px] text-muted">No cameras found.</div>
      <div class="max-w-[300px] px-2.5 pb-1.5 pt-1 text-[12px] leading-snug text-muted">{{ ui.camMenu.tip }}</div>
    </MenuContent>
  </Menu>
</template>
