<script setup lang="ts">
// In the app, while no Claude is connected: start one in the terminal, in the folder it should work in.
import { computed } from 'vue';
import { server } from '../store';
import { terminal, chooseFolder, startClaude } from '../composables/terminal';

const name = computed(() => (/^\/Users\/[^/]+$/.test(terminal.folder) ? 'Home folder' : terminal.folder.split('/').pop() || '/'));
const waiting = computed(() => server.messages.filter((m) => m.role === 'user' && m.state === 'ready').length);
</script>

<template>
  <section id="connect" class="connect" aria-label="Connect Claude">
    <p><b>No Claude connected.</b> {{ waiting ? `${waiting} message${waiting === 1 ? ' is' : 's are'} waiting for it.` : 'Anything you send waits until one is.' }}</p>
    <div class="connect-row">
      <button id="startClaude" type="button" class="go" :disabled="terminal.starting" @click="startClaude">Start Claude</button>
      <button id="claudeFolder" type="button" class="where" :title="`Claude works in ${terminal.folder}. Click to change`" :aria-label="`Folder: ${name}. Change`" @click="chooseFolder">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
        <span>{{ name }}</span>
      </button>
    </div>
  </section>
</template>
