<script setup lang="ts">
import { computed } from 'vue'
import { call } from '../lib/call'
import { trips } from '../lib/files'
import { left, middle } from '../lib/text'
import Icon from './Icon.vue'

/** Lo que sigue saliendo o llegando de una llamada que ya se ha colgado: en el chat de ahora no está. */
const all = computed(() => [...trips.entries()].filter(([, t]) => call.phase !== 'in' || !call.chat.some(l => l.file?.id === t.file.id)))
</script>

<template>
  <div v-for="[key, t] in all" :key="key" class="trip float sq" role="status">
    <svg class="ring" viewBox="0 0 40 40" aria-hidden="true"><circle r="17" cx="20" cy="20" pathLength="100" /><circle r="17" cx="20" cy="20" pathLength="100" :stroke-dasharray="`${t.part * 100} 100`" /></svg>
    <p>
      <b>{{ middle(t.file.name, 30) }}</b>
      <span>{{ t.out ? `Enviando a ${t.who}` : `Llega de ${t.who}` }}, {{ Math.floor(t.part * 100) }} %{{ left(t.file.size * (1 - t.part), t.speed, ', ') }}</span>
    </p>
    <button aria-label="Cancelar" title="Cancelar" @click="t.stop()"><Icon name="close" :size="16" /></button>
  </div>
</template>

<style scoped>
.trip {
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: 100%;
  padding: 10px 10px 10px 14px;
  border-radius: calc(22px * var(--round));
  pointer-events: auto;
}
.ring {
  flex: none;
  width: 30px;
  height: 30px;
  transform: rotate(-90deg);
  fill: none;
  stroke: var(--live);
  stroke-width: 5;
  stroke-linecap: round;
}
.ring circle:first-child {
  stroke: rgb(255 255 255 / 0.13);
}
p {
  display: grid;
  min-width: 0;
  line-height: 1.35;
}
b,
span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
b {
  font-weight: 600;
}
span {
  color: var(--ink2);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
button {
  display: grid;
  flex: none;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
}
button:hover {
  background: rgb(255 255 255 / 0.09);
}
</style>
