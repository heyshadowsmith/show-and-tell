<script setup lang="ts">
// Voice settings: set up Claude's ElevenLabs voice from the page. The API key is sent once to the local server,
// which keeps it in the macOS Keychain; it's never read back (the panel only learns whether one is saved).
import { ref, watch } from 'vue';
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from '@ui-sdk/vue/dialog';
import DialogX from './DialogX.vue';
import { Button } from '@ui-sdk/vue/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/vue/field';
import { Input } from '@ui-sdk/vue/input';
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from '@ui-sdk/vue/password-input';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import { Select, SelectContent, SelectItem, SelectItemIndicator, SelectTrigger, SelectValue } from '@ui-sdk/vue/select';
import { HDR } from '../store';

const open = defineModel<boolean>('open', { default: false });
type Settings = { keySaved: boolean; voice_id: string; model_id: string; enabled: boolean; voice: string; error?: string };
const s = ref<Settings>({ keySaved: false, voice_id: '', model_id: 'eleven_v4', enabled: true, voice: '' });
const key = ref(''), voiceId = ref(''), model = ref('eleven_v4');
const note = ref(''), busy = ref(false), playing = ref(false);
const MODELS = [
  { value: 'eleven_v4', label: 'v4: newest, most natural' },
  { value: 'eleven_v3', label: 'v3: expressive' },
  { value: 'eleven_multilingual_v2', label: 'Multilingual v2' },
  { value: 'eleven_flash_v2_5', label: 'Flash v2.5: fastest' },
];

async function call(body: Record<string, unknown>) {
  busy.value = true;
  const r = await fetch('/api/voice-settings', { method: 'POST', headers: HDR, body: JSON.stringify(body) })
    .then((x) => x.json()).catch(() => null) as Settings | null;
  busy.value = false;
  if (!r) { note.value = 'Couldn’t reach Show & Tell.'; return null; }
  s.value = r;
  return r;
}
watch(open, async (o) => {
  if (!o) return;
  key.value = ''; note.value = '';
  const r = await call({});
  if (r) { voiceId.value = r.voice_id; model.value = r.model_id || 'eleven_v4'; }
});

async function save() {
  const body: Record<string, unknown> = { voice_id: voiceId.value.trim(), model_id: model.value };
  if (key.value.trim()) body.key = key.value.trim();
  const r = await call(body);
  key.value = '';  // never keep the key in the page
  if (r) note.value = r.error || (r.voice === 'elevenlabs' ? 'Saved. Replies now use your ElevenLabs voice.' : r.keySaved ? 'Saved. Add a voice ID to switch to ElevenLabs.' : 'Saved.');
}
// The switch saves at once: ElevenLabs on, or the built-in voice, keeping the key and voice ID either way.
async function setEnabled(on: boolean) {
  const r = await call({ enabled: on });
  if (r) note.value = r.error || (on ? (r.voice === 'elevenlabs' ? 'ElevenLabs is on.' : 'ElevenLabs is on, but needs a key and voice ID.') : 'Using the built-in voice.');
}
async function removeKey() {
  const r = await call({ removeKey: true });
  if (r) note.value = r.error || 'Key removed from the Keychain. Replies use the built-in voice.';
}
async function test() {
  playing.value = true; note.value = 'Speaking…';
  try {
    const r = await fetch('/api/tts?' + new URLSearchParams({ text: 'Hi! This is how I’ll sound when I read my replies to you.' }), { headers: HDR });
    if (!r.ok) { note.value = 'No voice answered. Check the key and voice ID.'; return; }
    const who = r.headers.get('X-Voice');
    const url = URL.createObjectURL(await r.blob());
    const a = new Audio(url);
    a.onended = () => URL.revokeObjectURL(url);
    await a.play();
    note.value = who === 'elevenlabs' ? 'That was ElevenLabs.' : 'That was the built-in voice: ElevenLabs didn’t answer, so check the key, voice ID and credits.';
  } catch { note.value = 'Couldn’t play the test line.'; }
  finally { playing.value = false; }
}
// UI SDK gives the behaviour (labels, focus, keyboard); the look is ours. Base styles cover buttons only.
const field = 'w-full rounded-lg border border-line bg-[#0f1218] px-3 py-2 text-sm text-ink outline-none placeholder:text-muted focus:border-lime';
const label = 'mb-1 block text-xs font-semibold text-muted';
const ghost = 'border-0 bg-transparent text-muted shadow-none hover:bg-[#1c2029] hover:text-ink';
</script>

<template>
  <Dialog v-model:open="open">
    <DialogBackdrop class="fixed inset-0 z-[60] bg-black/55 backdrop-blur-[2px] transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0" />
    <DialogContent id="voicePanel" initial-focus="#vpVoice" aria-label="Voice settings"
      class="fixed left-1/2 top-[12vh] z-[61] w-[min(480px,calc(100vw-40px))] -translate-x-1/2 rounded-2xl border border-line bg-panel2 p-5 shadow-[0_30px_80px_rgba(0,0,0,.6)] outline-none transition-[opacity,translate] duration-150 data-[starting-style]:-translate-y-1 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0">
      <div class="flex items-center justify-between">
        <DialogTitle class="m-0 text-lg font-semibold text-ink">Voice</DialogTitle>
        <DialogX class="-mr-1.5" />
      </div>
      <p class="mb-3 mt-1 text-sm text-muted">
        Now speaking: <b id="vpNow" class="text-ink">{{ s.voice === 'elevenlabs' ? 'ElevenLabs' : s.voice === 'kokoro' ? 'Built-in (Kokoro)' : 'Your Mac’s voice' }}</b>
      </p>
      <label class="mb-4 flex cursor-pointer items-center justify-between rounded-lg border border-line bg-[#0f1218] px-3 py-2.5">
        <span class="text-sm font-semibold text-ink">Use ElevenLabs</span>
        <Switch id="vpEnabled" :checked="s.enabled" aria-label="Use ElevenLabs" :disabled="busy" @update:checked="setEnabled"
          class="relative h-6 w-11 shrink-0 cursor-pointer rounded-full border border-line bg-[#1c2029] transition-colors data-[checked]:border-lime data-[checked]:bg-lime">
          <SwitchThumb class="absolute left-0.5 top-0.5 size-[18px] rounded-full bg-ink transition-transform data-[checked]:translate-x-5 data-[checked]:bg-bg" />
        </Switch>
      </label>

      <Field class="mb-3">
        <FieldLabel :class="label">ElevenLabs API key</FieldLabel>
        <div v-if="s.keySaved" class="mb-2 flex items-center gap-2 text-sm">
          <span id="vpKeySaved" class="text-lime">✓ Saved in your Keychain</span>
          <Button id="vpRemove" :class="ghost" class="ml-auto hover:!bg-[#2a1517] hover:!text-rec" :disabled="busy" @click="removeKey">Remove</Button>
        </div>
        <PasswordInput v-model:value="key" class="relative block">
          <PasswordInputControl id="vpKey" autocomplete="off" spellcheck="false" :class="field" class="pr-16"
            :placeholder="s.keySaved ? 'Paste a new key to replace it' : 'Paste your key'" />
          <PasswordInputToggle v-slot="{ state }" aria-label="Show key"
            class="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-xs text-muted hover:text-ink">
            {{ state.visible ? 'Hide' : 'Show' }}
          </PasswordInputToggle>
        </PasswordInput>
        <FieldDescription class="mt-1 text-xs text-muted">Stored in the macOS Keychain on this Mac. The page never sees it again.<br>
          <a href="https://elevenlabs.io/app/settings/api-keys" target="_blank" rel="noopener" class="text-lime">Get a key</a></FieldDescription>
      </Field>

      <Field class="mb-3">
        <FieldLabel :class="label">Voice ID</FieldLabel>
        <Input id="vpVoice" v-model="voiceId" autocomplete="off" spellcheck="false" :class="field" placeholder="From the Voices page, e.g. A8RlDMZNtqfeKLVhbbAS" />
      </Field>

      <Field class="mb-4">
        <FieldLabel :class="label">Model</FieldLabel>
        <Select v-model:value="model" :items="MODELS">
          <SelectTrigger id="vpModel" :class="field" class="flex cursor-pointer items-center justify-between text-left">
            <SelectValue />
            <svg class="h-4 w-4 text-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          </SelectTrigger>
          <SelectContent class="z-[70] min-w-[var(--anchor-width)] rounded-lg border border-line bg-[#1c212b] p-1 shadow-[0_12px_30px_rgba(0,0,0,.5)] outline-none">
            <SelectItem v-for="m in MODELS" :key="m.value" :value="m.value"
              class="flex cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-sm text-ink outline-none data-[highlighted]:bg-[#262d3a]">
              {{ m.label }}
              <SelectItemIndicator class="text-lime">✓</SelectItemIndicator>
            </SelectItem>
          </SelectContent>
        </Select>
      </Field>

      <div class="flex items-center gap-2">
        <Button id="vpSave" data-variant="solid" :disabled="busy" @click="save">Save</Button>
        <Button id="vpTest" class="border-0 bg-[#1c2029] text-ink shadow-none hover:bg-[#262d3a]" :disabled="busy || playing" @click="test">Test</Button>
      </div>
      <p id="vpNote" class="mb-0 mt-3 min-h-[1.25rem] text-sm text-muted" role="status">{{ note }}</p>
    </DialogContent>
  </Dialog>
</template>
