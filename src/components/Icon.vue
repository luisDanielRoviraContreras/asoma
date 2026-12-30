<script setup lang="ts">
import { icons, lines, type IconName } from '../lib/icons'

const { name, size = 22 } = defineProps<{ name: IconName; size?: number }>()
const all: Record<string, string[]> = { ...icons, ...lines }
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" aria-hidden="true" :class="{ line: name in lines }">
    <path v-for="d in all[name]" :key="d" :d="d" />
  </svg>
</template>

<style scoped>
svg {
  display: block;
  flex: none;
  fill: currentColor;
}
.line {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
</style>
