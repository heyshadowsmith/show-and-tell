<script setup lang="ts">
// The conversation panel: the set-up menus, the header (presence, Clear), the camera tile, the
// thread and the dock.
import { computed, onMounted, ref } from 'vue';
import { ui, server, conn } from '../store';
import { clearConversation } from '../composables/page';
import { setup, reopenWithPicker, toggleTake, takeRunning } from '../composables/recorder';
import { toggleCam } from '../composables/camera';
import { voice, setVoice } from '../composables/voice';
import Tip from './Tip.vue';
import CamSource from './CamSource.vue';
import { bindPreview } from '../composables/camera';
import Thread from './Thread.vue';
import Dock from './Dock.vue';
import SessionPanel from './SessionPanel.vue';
import VoicePanel from './VoicePanel.vue';
import { inApp, needsClaude, terminal } from '../composables/terminal';

const preview = ref<HTMLVideoElement | null>(null);
const voicePanel = ref(false);
onMounted(() => bindPreview(preview.value));
const working = computed(() => server.messages.some((m) => m.state === 'claimed'));
const now = ref(Date.now());
setInterval(() => { now.value = Date.now(); }, 1000);
// Up and answering: the app's own Claude, or one from another terminal. Right after Stop its listener can still
// look connected for a bit, so a Claude elsewhere only counts 30 s after the app's own one ended.
const connected = computed(() => working.value || (terminal.claude && !server.claudeAway)
  || (!terminal.claude && !terminal.starting && !terminal.launching && server.claudeListening && now.value - terminal.endedAt > 30000));
const takeOn = computed(() => { void ui.take.on; return takeRunning(); });
const presence = computed(() => (conn.lost ? 'Lost contact' : !ui.loaded ? 'Connecting…' : working.value ? 'Working' : server.claudeListening ? 'Listening'
  : needsClaude.value ? 'Not running' : inApp && (terminal.launching || terminal.claude) && server.claudeAway ? 'Starting…' : 'Busy, back soon'));
</script>

<template>
  <aside aria-label="Conversation">
    <div class="chat-head">
      <div>
        <h2>Conversation</h2>
        <div id="presence" class="presence" :data-on="!conn.lost && (server.claudeListening || working) ? '' : undefined"><i></i><span id="presenceText">{{ presence }}</span></div>
      </div>
      <!-- recording set-up and Clear: icons with names on hover, like the Canvas tools -->
      <div class="head-tools chat-tools" role="toolbar" aria-label="Recording set-up">
        <Tip :text="ui.shared ? 'Change screen' : 'Share screen'" v-slot="{ props }">
          <button v-bind="props" id="hdScreen" type="button" class="ht" :aria-label="ui.shared ? 'Change screen' : 'Share screen'" @click="ui.shared ? reopenWithPicker() : setup()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
          </button>
        </Tip>
        <Tip :text="ui.cam.on ? 'Camera on' : 'Camera off'" v-slot="{ props }">
          <button v-bind="props" id="hdCam" type="button" class="ht" aria-label="Camera" :aria-pressed="ui.cam.on" @click="toggleCam">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 10l5-3v10l-5-3z"/><rect x="3" y="6" width="12" height="12" rx="2"/><path v-if="!ui.cam.on" d="M3 3l18 18"/></svg>
          </button>
        </Tip>
        <Tip :text="voice.on ? 'Read aloud on' : 'Read aloud off'" v-slot="{ props }">
          <button v-bind="props" id="hdVoice" type="button" class="ht" aria-label="Read replies aloud" :aria-pressed="voice.on" @click="setVoice(!voice.on)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path v-if="voice.on" d="M19 5a10 10 0 0 1 0 14"/><path v-else d="m17 9 4 6m0-6-4 6" stroke-width="1.8"/></svg>
          </button>
        </Tip>
        <Tip text="Voice settings" v-slot="{ props }">
          <button v-bind="props" id="hdVoiceSettings" type="button" class="ht" aria-label="Voice settings" @click="voicePanel = true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/></svg>
          </button>
        </Tip>
        <Tip :text="takeOn ? 'Stop the demo recording' : 'Record a demo'" v-slot="{ props }">
          <button v-bind="props" id="hdTake" type="button" class="ht" :data-rec="takeOn ? '' : undefined" aria-label="Record a demo" :aria-pressed="takeOn" @click="toggleTake">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18M3 15h18M8 5v4M16 5v4M8 15v4M16 15v4"/></svg>
          </button>
        </Tip>
        <Tip :text="ui.clearConfirm ? 'Click again to clear everything' : 'Clear the conversation'" v-slot="{ props }">
          <button v-bind="props" id="btnClear" type="button" class="ht" aria-label="Clear the conversation" :data-confirm="ui.clearConfirm ? '' : undefined" @click="clearConversation">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>
            <span id="clearLabel" class="sr-only">{{ ui.clearConfirm ? 'Sure?' : 'Clear' }}</span>
          </button>
        </Tip>
      </div>
    </div>
    <div id="camTile" class="cam-tile" :data-on="ui.cam.on ? '' : undefined" :data-phone="ui.cam.phone ? '' : undefined">
      <div class="cam-frame">
        <img id="camPhone" alt="Your iPhone camera" :hidden="!ui.cam.phone" :src="ui.cam.phoneSrc || undefined">
        <video id="camPreview" ref="preview" muted playsinline autoplay aria-label="Your camera"></video>
        <i class="k tl"></i><i class="k tr"></i><i class="k br"></i><i class="k bl"></i>
        <CamSource />
      </div>
    </div>
    <!-- only while Claude isn't up: once it's connected, the presence line says so and Stop sits in the header -->
    <SessionPanel v-if="inApp && ui.loaded && !ui.ended && !connected" />
    <Thread />
    <Dock />
    <VoicePanel v-model:open="voicePanel" />
  </aside>
</template>
