<script setup lang="ts">
// A named tooltip (UI SDK Tooltip): the trigger is whatever the slot renders, bound to the tooltip's
// props. Opens after a short rest or on keyboard focus; once one is open, the next opens at once.
import { Tooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/vue/tooltip';

defineProps<{ text: string; side?: 'top' | 'bottom' | 'left' | 'right' }>();
</script>

<template>
  <Tooltip :delay="250">
    <TooltipTrigger>
      <template #render="{ props }"><slot :props="props" /></template>
    </TooltipTrigger>
    <TooltipContent :side="side || 'bottom'" :side-offset="8" :collision-padding="8"
      class="z-[70] whitespace-nowrap rounded-[7px] border border-line bg-[#1c212b] px-[9px] py-1 text-xs font-medium text-ink shadow-[0_6px_18px_rgba(0,0,0,.4)] transition-[opacity,translate] duration-150 data-[starting-style]:-translate-y-0.5 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 data-[instant]:transition-none">
      {{ text }}
    </TooltipContent>
  </Tooltip>
</template>
