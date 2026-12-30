<script setup lang="ts">
import { computed } from 'vue'
import { mine } from '../lib/photo'

/** La foto de una persona, o sus iniciales en blanco sobre negro. Sin nombre, un sitio libre. */
const { name = '', me, photo } = defineProps<{ name?: string; me?: boolean; photo?: string  }>()
const image = computed(() => photo || (me ? mine.photo : ''))

const initials = computed(() => {
  const words = name.trim().split(/\s+/).filter(Boolean)
  return words
    .slice(0, 2)
    .map(w => [...w][0])
    .join('')
    .toUpperCase()
})
</script>

<template>
  <span class="face" :class="{ empty: !initials && !image }" aria-hidden="true"><img v-if="image" :src="image" alt="" draggable="false" /><template v-else>{{ initials }}</template></span>
</template>

<style scoped>
.face {
  display: grid;
  place-items: center;
  width: var(--face, 48px);
  height: var(--face, 48px);
  flex: none;
  border-radius: 50%;
  overflow: hidden;
  background: #000;
  color: #fff;
  font-size: calc(var(--face, 48px) * 0.38);
  font-weight: 600;
  letter-spacing: -0.02em;
}
img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.empty {
  background: none;
  box-shadow: inset 0 0 0 1.5px var(--line);
}
</style>
