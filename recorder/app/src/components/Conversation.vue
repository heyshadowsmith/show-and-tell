<script setup lang="ts">
// The conversation panel: the set-up menus, the header (presence, Clear), the camera tile, the
// thread and the dock.
import { computed, onMounted, ref } from 'vue';
import { ui, server, conn } from '../store';
import { clearConversation } from '../composables/page';
import { bindPreview } from '../composables/camera';
import Thread from './Thread.vue';
import Dock from './Dock.vue';

const preview = ref<HTMLVideoElement | null>(null);
onMounted(() => bindPreview(preview.value));
const working = computed(() => server.messages.some((m) => m.state === 'claimed'));
const presence = computed(() => (conn.lost ? 'Lost contact' : !ui.loaded ? 'Connecting…' : working.value ? 'Working' : server.claudeListening ? 'Listening' : 'Busy, back soon'));
</script>

<template>
  <aside aria-label="Conversation">
    <div class="chat-head">
      <div>
        <h2>Conversation</h2>
        <div id="presence" class="presence" :data-on="!conn.lost && (server.claudeListening || working) ? '' : undefined"><i></i><span id="presenceText">{{ presence }}</span></div>
      </div>
      <button id="btnClear" type="button" class="clear-btn" title="Empty the conversation and the Canvas" :data-confirm="ui.clearConfirm ? '' : undefined" @click="clearConversation">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg><span id="clearLabel">{{ ui.clearConfirm ? 'Sure?' : 'Clear' }}</span>
      </button>
    </div>
    <div id="camTile" class="cam-tile" :data-on="ui.cam.on ? '' : undefined" :data-phone="ui.cam.phone ? '' : undefined">
      <div class="cam-frame">
        <img id="camPhone" alt="Your iPhone camera" :hidden="!ui.cam.phone" :src="ui.cam.phoneSrc || undefined">
        <video id="camPreview" ref="preview" muted playsinline autoplay aria-label="Your camera"></video>
        <i class="k tl"></i><i class="k tr"></i><i class="k br"></i><i class="k bl"></i>
      </div>
    </div>
    <Thread />
    <Dock />
  </aside>
</template>
