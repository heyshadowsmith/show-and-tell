<script setup lang="ts">
// The one way to close a dialog by pointer: a × in the top-right corner (UI SDK DialogClose). Every dialog also
// closes with Escape and a click outside, which UI SDK's Dialog does by itself.
import { DialogClose } from '@ui-sdk/vue/dialog';
</script>

<template>
  <DialogClose aria-label="Close"
    class="grid h-8 w-8 flex-none cursor-pointer place-items-center rounded-lg border-0 bg-transparent text-muted outline-none hover:bg-[#1c2029] hover:text-ink focus-visible:ring-2 focus-visible:ring-lime/60">
    <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
  </DialogClose>
</template>
