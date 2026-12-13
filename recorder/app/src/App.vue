<script setup lang="ts">
// The recorder: the Canvas on the left (header, stage), the conversation on the right.
import { onMounted } from 'vue';
import { ui, live } from './store';
import Switcher from './components/Switcher.vue';
import HeaderBar from './components/HeaderBar.vue';
import Stage from './components/Stage.vue';
import Conversation from './components/Conversation.vue';
import Spotlight from './components/Spotlight.vue';
import ScreenPicker from './components/ScreenPicker.vue';
import './composables/page';

onMounted(() => { live(); });
</script>

<template>
  <main>
    <Switcher />
    <div class="wrap">
      <HeaderBar />
      <Stage />
      <div id="alert" class="alert" role="alert" :style="{ display: ui.alert.title ? 'block' : 'none' }"><b>{{ ui.alert.title }} </b>{{ ui.alert.text }}</div>
    </div>
  </main>
  <Conversation />
  <Spotlight />
  <ScreenPicker />
  <div id="ended" class="ended" :data-show="ui.endedShow ? '' : undefined">
    <div><h2>Conversation ended</h2><p>The recordings were deleted. You can close this tab, or start a new video conversation from the terminal.</p></div>
  </div>
</template>
