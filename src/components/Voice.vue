<script setup lang="ts">
import { onMounted, onUnmounted, useTemplateRef } from 'vue'
import { media, micLevel } from '../lib/media'
import Icon from './Icon.vue'

/** El micrófono se llena de verde al hablar: se ve que te oyen. */
const { size = 22, bar } = defineProps<{ size?: number; bar?: boolean }>()
const root = useTemplateRef('root')
let frame = 0
let shown = 0

function paint() {
  frame = requestAnimationFrame(paint)
  const now = media.micOn || bar ? micLevel() : 0
  shown = now > shown ? shown + (now - shown) * 0.5 : shown * 0.9
  root.value?.style.setProperty('--level', shown.toFixed(3))
}
onMounted(paint)
onUnmounted(() => cancelAnimationFrame(frame))
</script>

<template>
  <span v-if="bar" ref="root" class="bar" aria-hidden="true"><i /></span>
  <span v-else ref="root" class="level">
    <Icon :name="media.micOn ? 'mic' : 'mic-off'" :size />
    <Icon v-if="media.micOn" name="mic" :size class="fill" />
  </span>
</template>

<style scoped>
.level {
  position: relative;
  display: block;
}
.fill {
  position: absolute;
  inset: 0;
  color: var(--live);
  clip-path: inset(calc(100% - var(--level, 0) * 100%) 0 0 0);
}
.bar {
  display: block;
  height: 6px;
  border-radius: 6px;
  background: var(--s3);
  overflow: hidden;
}
.bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--live);
  transform-origin: left;
  transform: scaleX(var(--level, 0));
}
</style>
