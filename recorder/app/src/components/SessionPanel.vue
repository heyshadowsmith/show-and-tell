<script setup lang="ts">
// In the app: Claude's session at a glance, in place of the terminal. Its state (stopped, starting,
// connected, working), the folder it works in, Start / Stop, and the terminal behind "Show log".
import { computed, ref } from 'vue';
import { server } from '../store';
import { terminal, chooseFolder, startClaude, toggleTerminal } from '../composables/terminal';

const name = computed(() => (/^\/Users\/[^/]+$/.test(terminal.folder) ? 'Home folder' : terminal.folder.split('/').pop() || '/'));
const waiting = computed(() => server.messages.filter((m) => m.role === 'user' && m.state === 'ready').length);
const working = computed(() => server.messages.some((m) => m.state === 'claimed'));
const now = ref(Date.now());
setInterval(() => { now.value = Date.now(); }, 1000);

type State = 'stopped' | 'starting' | 'connected' | 'working' | 'elsewhere';
const state = computed<State>(() => {
  if (terminal.starting || (terminal.claude && server.claudeAway && !working.value)) return 'starting';
  if (working.value) return 'working';
  if (terminal.claude) return 'connected';
  if (server.claudeListening && now.value - terminal.endedAt > 30000) return 'elsewhere';  // a Claude started from another terminal is answering
  return 'stopped';
});
const label = computed(() => ({
  stopped: 'Claude isn’t running', starting: 'Starting Claude…', connected: 'Connected', working: 'Working', elsewhere: 'Connected from another terminal',
}[state.value]));
// Starting for a while usually means Claude Code wants something in the terminal (a login, say).
const slow = computed(() => state.value === 'starting' && terminal.startedAt > 0 && now.value - terminal.startedAt > 20000);
</script>

<template>
  <section id="session" class="session" :data-state="state" aria-label="Claude session">
    <div class="session-row">
      <i class="session-dot" aria-hidden="true"></i>
      <b id="sessionState">{{ label }}</b>
      <button id="claudeFolder" type="button" class="where" :disabled="terminal.claude" :title="terminal.claude ? `Claude works in ${terminal.folder}` : `Claude works in ${terminal.folder}. Click to change`" :aria-label="`Folder: ${name}. Change`" @click="chooseFolder">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
        <span>{{ name }}</span>
      </button>
      <button v-if="state === 'stopped'" id="startClaude" type="button" class="go" :disabled="terminal.starting" @click="startClaude">Start Claude</button>
    </div>
    <p v-if="state === 'stopped'" id="connect">{{ waiting ? `${waiting} message${waiting === 1 ? ' is' : 's are'} waiting for it.` : 'Anything you send waits until it starts.' }}</p>
    <p v-else-if="slow" class="slow">Taking a while. Claude may need something from you in the log.</p>
    <button type="button" class="log" :aria-pressed="terminal.open" @click="toggleTerminal()">{{ terminal.open ? 'Hide log' : 'Show log' }}</button>
  </section>
</template>
