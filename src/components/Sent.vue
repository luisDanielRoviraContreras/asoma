<script setup lang="ts">
import { computed } from 'vue'
import { call } from '../lib/call'
import { desktop, mac, reveal } from '../lib/desk'
import { bring, cancel, isPhoto, keep, stuff, trips, viewing } from '../lib/files'
import { phone } from '../lib/media'
import { notify } from '../lib/notice'
import type { Line } from '../lib/protocol'
import { extension, left, listed, weight } from '../lib/text'
import Icon from './Icon.vue'

/** Una foto o un archivo del chat. Las fotos llegan solas; lo demás, cuando se pide. */
const { line, mine } = defineProps<{ line: Line; mine: boolean }>()

const file = computed(() => line.file!)
const it = computed(() => stuff(file.value))
const done = computed(() => (file.value.size ? Math.min(1, it.value.got / file.value.size) : 1))
const percent = (part: number) => `${Math.floor(part * 100)} %`

/** Lo que falta, a la velocidad de ahora. */
const rest = computed(() => {
  const trip = [...trips.values()].find(t => t.file.id === file.value.id)
  return trip ? left(file.value.size * (1 - trip.part), trip.speed, ', faltan ') : ''
})
/** Lo mío: a quién le está llegando y quién lo tiene ya. */
const given = computed(() => {
  const all = Object.entries(it.value.given)
  const on = all.find(([, part]) => part < 1)
  if (on) return `${on[0]}: ${percent(on[1])}${rest.value}`
  return all.length ? `Lo ${all.length > 1 ? 'tienen' : 'tiene'} ${listed(all.map(([name]) => name))}` : ''
})
const note = computed(() => {
  const size = weight(file.value.size)
  switch (it.value.state) {
    case 'coming':
      return `${percent(done.value)} de ${size}${rest.value}`
    case 'lost':
      return 'Ya no lo tiene nadie'
    case 'failed':
      return it.value.why
    case 'here':
      if (mine && !it.value.path) return given.value || size
      return desktop ? 'Guardado en Descargas' : phone ? 'Toca para guardarlo' : `${size} · Descargado`
    default:
      return size
  }
})
const show = (path: string) => reveal(path).catch(() => notify('Ya no está donde se guardó.'))
const act = computed(() => {
  const { state, path } = it.value
  if (state === 'coming') return { icon: 'close', label: 'Cancelar', run: () => cancel(file.value) } as const
  if (state === 'there' || state === 'failed') return { icon: 'get', label: `Descargar ${file.value.name}`, run: () => void bring(line) } as const
  if (state === 'here' && path) return { icon: 'away', label: mac ? 'Ver en Finder' : 'Ver en la carpeta', run: () => void show(path) } as const
  if (state === 'here' && !mine) return { icon: 'get', label: `Guardar ${file.value.name}`, run: () => void keep(file.value) } as const
  return null
})

/** Tan ancha como quepa, sin estirar las pequeñas ni alargar las muy altas. */
const frame = computed(() => {
  const { w = 1, h = 1 } = file.value
  const ratio = Math.max(0.6, Math.min(w / h, 2.4))
  return { width: `${Math.round(Math.min(248, 300 * ratio, Math.max(110, w)))}px`, aspectRatio: ratio }
})
/** El principio se recorta; el final, con su extensión, siempre se lee. */
const cut = computed(() => Math.max(0, file.value.name.length - 9))
</script>

<template>
  <button
    v-if="isPhoto(file)"
    class="bubble photo sq"
    :style="frame"
    :aria-label="it.url ? 'Ver la foto en grande' : 'Foto'"
    :disabled="!it.url && it.state !== 'failed'"
    @click="it.url ? (viewing = line) : bring(line)"
  >
    <img v-if="it.url" :src="it.url" alt="" draggable="false" />
    <span v-else-if="it.state === 'lost' || it.state === 'failed'" class="none">{{ it.state === 'lost' ? 'Ya no la tiene nadie' : 'No ha llegado. Toca para reintentar' }}</span>
    <svg v-else class="ring" viewBox="0 0 40 40"><circle r="17" cx="20" cy="20" pathLength="100" /><circle r="17" cx="20" cy="20" pathLength="100" :stroke-dasharray="`${4 + done * 96} 100`" /></svg>
    <span v-if="mine && call.others.length && given" class="given">{{ given }}</span>
  </button>
  <component :is="act ? 'button' : 'div'" v-else class="bubble doc sq" :class="[it.state, { own: mine }]" :aria-label="act?.label" :title="file.name" @click="act?.run()">
    <span class="disc sq">
      <svg v-if="it.state === 'coming'" class="ring" viewBox="0 0 40 40"><circle r="17" cx="20" cy="20" pathLength="100" /><circle r="17" cx="20" cy="20" pathLength="100" :stroke-dasharray="`${done * 100} 100`" /></svg>
      <Icon v-if="it.state === 'coming'" name="close" :size="13" />
      <b v-else-if="extension(file.name)">{{ extension(file.name) }}</b>
      <Icon v-else name="doc" :size="20" />
    </span>
    <span class="what">
      <b
        ><span>{{ file.name.slice(0, cut) }}</span
        ><span>{{ file.name.slice(cut) }}</span></b
      >
      <span class="note">{{ note }}</span>
    </span>
    <Icon v-if="act && it.state !== 'coming'" :name="act.icon" :size="18" class="act" />
  </component>
</template>

<style scoped>
.bubble.photo {
  position: relative;
  display: grid;
  place-items: center;
  max-width: 100%;
  padding: 0;
  overflow: hidden;
}
img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  animation: come 0.3s;
}
@keyframes come {
  from {
    opacity: 0;
  }
}
.photo:disabled {
  color: inherit;
}
.none {
  padding: 12px;
  font-size: 13px;
  opacity: 0.7;
}
.given {
  position: absolute;
  right: 7px;
  bottom: 7px;
  max-width: calc(100% - 14px);
  padding: 3px 9px;
  border-radius: 99px;
  background: rgb(0 0 0 / 0.6);
  color: #fff;
  font-size: 12px;
  font-weight: 540;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ring {
  width: 38px;
  height: 38px;
  rotate: -90deg;
  fill: none;
  stroke: currentColor;
  stroke-width: 3;
  stroke-linecap: round;
}
.ring circle:first-child {
  opacity: 0.16;
}
.ring circle:last-child {
  transition: stroke-dasharray 0.2s linear;
}

.bubble.doc {
  display: flex;
  align-items: center;
  gap: 11px;
  width: 262px;
  max-width: 100%;
  padding: 9px 14px 9px 9px;
  text-align: left;
  white-space: nowrap;
  transition: background 0.16s;
}
.disc {
  position: relative;
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  flex: none;
  border-radius: calc(12px * var(--round));
  background: rgb(127 127 135 / 0.2);
}
.disc b {
  font-size: 11.5px;
  font-weight: 660;
  letter-spacing: 0.02em;
}
.coming .disc {
  background: none;
}
.disc .ring {
  position: absolute;
  inset: 2px;
}
.what {
  flex: 1;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  line-height: 1.32;
}
.what > b {
  display: flex;
  font-weight: 600;
}
.what > b > :first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: pre;
}
.what > b > :last-child {
  flex: none;
  white-space: pre;
}
.note {
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  opacity: 0.6;
}
.failed .note {
  white-space: normal;
  color: #ff8078;
  opacity: 1;
}
.lost {
  opacity: 0.6;
}
.act {
  opacity: 0.5;
  transition: opacity 0.16s;
}
@media (hover: hover) {
  button.doc:hover {
    background: #303037;
  }
  button.doc:hover .act {
    opacity: 1;
  }
  button.doc.own:hover {
    background: #e6e6ea;
  }
}
</style>
