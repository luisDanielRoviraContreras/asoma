<script setup lang="ts">
import Icon from './Icon.vue'

/** Un volumen, de 0 a 1. El altavoz lo quita de golpe y lo devuelve a como estaba. */
defineProps<{ label: string }>()
const level = defineModel<number>({ required: true })

let before = 1
function mute() {
  if (level.value) [before, level.value] = [level.value, 0]
  else level.value = before
}
</script>

<template>
  <div class="loud">
    <p>
      {{ label }}<b>{{ level ? `${Math.round(level * 100)} %` : 'Sin sonido' }}</b>
    </p>
    <button :aria-label="level ? `Quitar: ${label}` : `Devolver: ${label}`" @click="mute"><Icon :name="level ? 'speaker' : 'speaker-off'" :size="20" /></button>
    <input
      type="range"
      min="0"
      max="100"
      :value="Math.round(level * 100)"
      :aria-label="label"
      :style="{ '--level': level }"
      @input="level = Number(($event.target as HTMLInputElement).value) / 100"
    />
  </div>
</template>

<style scoped>
.loud {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 2px 8px;
  padding: 6px 12px 4px 6px;
}
p {
  grid-column: 1 / -1;
  display: flex;
  justify-content: space-between;
  padding-left: 6px;
  color: var(--ink2);
}
b {
  font-weight: 540;
  font-variant-numeric: tabular-nums;
  color: var(--ink);
}
button {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  color: var(--ink2);
}
input {
  width: 100%;
  height: 36px;
  appearance: none;
  -webkit-appearance: none;
  background: none;
  cursor: pointer;
}
input::-webkit-slider-runnable-track {
  height: 6px;
  border-radius: 6px;
  /* El blanco llega justo hasta el centro del botón. */
  background: linear-gradient(var(--ink) 0 0) no-repeat 0 / calc(10px + (100% - 20px) * var(--level)) var(--s3);
}
input::-moz-range-track {
  height: 6px;
  border-radius: 6px;
  background: linear-gradient(var(--ink) 0 0) no-repeat 0 / calc(10px + (100% - 20px) * var(--level)) var(--s3);
}
input::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 20px;
  height: 20px;
  margin-top: -7px;
  border-radius: 50%;
  background: var(--ink);
  box-shadow: 0 0 0 3px #1b1b1e;
}
input::-moz-range-thumb {
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 50%;
  background: var(--ink);
  box-shadow: 0 0 0 3px #1b1b1e;
}
@media (hover: hover) {
  button:hover {
    background: var(--s3);
    color: var(--ink);
  }
}
</style>
