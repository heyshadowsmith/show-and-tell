<script setup lang="ts">
// Claude asks before it does something: Allow or Deny here, or answer in the terminal as usual.
import { computed } from 'vue';
import { answer, type Approval } from '../composables/terminal';

const props = defineProps<{ a: Approval }>();
const i = computed(() => props.a.input || {});
const rel = (p: string) => (props.a.cwd && p.startsWith(props.a.cwd + '/') ? p.slice(props.a.cwd.length + 1) : p);
// What it wants, in words, and the detail that matters (the command, the file, the address).
const what = computed(() => {
  const t = props.a.tool, x = i.value;
  if (t === 'Bash') return { verb: 'run a command', detail: String(x.command || ''), note: String(x.description || '') };
  if (t === 'Edit' || t === 'MultiEdit') return { verb: 'edit a file', detail: rel(String(x.file_path || '')), note: '' };
  if (t === 'Write') return { verb: 'write a file', detail: rel(String(x.file_path || '')), note: '' };
  if (t === 'NotebookEdit') return { verb: 'edit a notebook', detail: rel(String(x.notebook_path || '')), note: '' };
  if (t === 'Read') return { verb: 'read a file', detail: String(x.file_path || ''), note: '' };
  if (t === 'WebFetch') return { verb: 'open a web page', detail: String(x.url || ''), note: '' };
  if (t === 'WebSearch') return { verb: 'search the web', detail: String(x.query || ''), note: '' };
  if (t.startsWith('mcp__')) { const [, srv, tool] = t.split('__'); return { verb: `use ${tool || t} (${srv})`, detail: JSON.stringify(x, null, 1).slice(0, 400), note: '' }; }
  return { verb: `use ${t}`, detail: JSON.stringify(x, null, 1).slice(0, 400), note: '' };
});
</script>

<template>
  <div class="approval" role="group" :aria-label="`Needs your OK to ${what.verb}`" :data-tool="a.tool">
    <div class="approval-head">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z"/><path d="M12 8v5M12 16.5v.5"/></svg>
      <b>Needs your OK to {{ what.verb }}</b>
    </div>
    <p v-if="what.note" class="approval-note">{{ what.note }}</p>
    <pre v-if="what.detail" class="approval-detail">{{ what.detail }}</pre>
    <div class="approval-row">
      <button type="button" class="allow" @click="answer(a.id, 'allow')">Allow</button>
      <button type="button" class="deny" @click="answer(a.id, 'deny')">Deny</button>
      <button type="button" class="other" title="More choices, like always allowing this" @click="answer(a.id, 'terminal')">More options…</button>
    </div>
  </div>
</template>
