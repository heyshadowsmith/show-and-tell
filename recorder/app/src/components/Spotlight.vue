<script setup lang="ts">
// Show me where: Claude rings a control anywhere in the page (by its label: aria-label, a menu item's
// text, a button's text) with a short note. It follows the control if it moves and fades after a while
// or once you press it.
import { onBeforeUnmount, ref, watch } from 'vue';
import { server, ui } from '../store';

const box = ref<{ x: number; y: number; w: number; h: number } | null>(null);
// The ring lives in the browser's top layer (a manual popover), like UI SDK's menus, so it draws over an
// open menu instead of under it. Shown again after it appears, so it's above anything opened earlier.
const el = ref<HTMLElement | null>(null);
watch(el, (e) => { if (e) { try { e.showPopover(); } catch { /* already open */ } } });
const note = ref('');
let target: Element | null = null, raf = 0, timer: ReturnType<typeof setTimeout> | undefined;

function find(label: string): Element | null {
  const low = label.toLowerCase().trim();
  const all = [...document.querySelectorAll<HTMLElement>('[aria-label], [role^="menuitem"], button, [role="tab"], a')]
    .filter((el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed');
  const text = (el: Element) => (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
  return all.find((el) => text(el) === low) || all.find((el) => text(el).startsWith(low)) || all.find((el) => text(el).includes(low)) || null;
}
function follow() {
  if (!target || !target.isConnected) { stop(); return; }
  const r = target.getBoundingClientRect();
  box.value = { x: r.left - 6, y: r.top - 6, w: r.width + 12, h: r.height + 12 };
  raf = requestAnimationFrame(follow);
}
function stop() { cancelAnimationFrame(raf); clearTimeout(timer); target?.removeEventListener('click', stop); target = null; box.value = null; }
async function show(label: string, text: string) {
  stop();
  for (let i = 0; i < 12 && !target; i++) { target = find(label); if (!target) await new Promise((r) => setTimeout(r, 120)); }  // a menu may still be opening
  if (!target) return;
  note.value = text || label;
  target.addEventListener('click', stop, { once: true });
  follow();
  timer = setTimeout(stop, 9000);
}
// Only spotlights sent after the page loaded (not one left over from before a reload).
let seen: number | null = null;
watch(() => [ui.loaded, server.spotlight] as const, ([loaded, s]: any) => {
  if (!loaded) return;
  if (seen === null) { seen = s?.version || 0; return; }
  if (!s || s.version === seen) return;
  seen = s.version;
  show(s.label, s.note);
}, { immediate: true });
onBeforeUnmount(stop);
</script>

<template>
  <div v-if="box" id="spotlight" ref="el" popover="manual" class="pointer-events-none fixed z-[80] m-0 overflow-visible bg-transparent p-0 rounded-xl border-2 border-lime shadow-[0_0_0_4px_rgba(196,241,65,.18),0_0_30px_rgba(196,241,65,.25)] st-spot"
       :style="{ inset: 'auto', left: box.x + 'px', top: box.y + 'px', width: box.w + 'px', height: box.h + 'px' }">
    <span class="absolute -top-8 right-0 whitespace-nowrap rounded-full bg-lime px-2.5 py-1 text-xs font-bold text-bg shadow-[0_4px_14px_rgba(0,0,0,.4)]">{{ note }}</span>
  </div>
</template>
