<script setup lang="ts">
import { computed } from 'vue'
import { SEATS } from '../lib/protocol'
import Face from './Face.vue'

/** Los sitios de la llamada: quién está, cuál es el mío y cuáles quedan. */
const { inside, me } = defineProps<{ inside: string[]; me: string }>()
const seats = computed(() => {
  const taken = inside.map(name => ({ name, me: false }))
  if (taken.length < SEATS) taken.push({ name: me, me: true })
  return Array.from({ length: SEATS }, (_, i) => taken[i] ?? { name: '', me: false })
})
</script>

<template>
  <ul class="seats" aria-hidden="true">
    <li v-for="(s, i) in seats" :key="i" :class="{ here: s.name && !s.me }">
      <Face :name="s.name" :me="s.me && !!s.name.trim()" />
    </li>
  </ul>
</template>

<style scoped>
.seats {
  --face: 46px;
  display: flex;
  gap: 8px;
}
li {
  position: relative;
}
.here::after {
  content: '';
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: var(--live);
  box-shadow: 0 0 0 3px var(--s1);
}
</style>
