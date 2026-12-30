<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { call } from '../lib/call'
import { stuff } from '../lib/files'
import { closeFilm, fetchFilm, film, lineOf, parts, position, steer } from '../lib/film'
import { canTurnDown } from '../lib/media'
import type { Place } from '../lib/stage'
import { listed, middle, weight } from '../lib/text'
import Icon from './Icon.vue'

/** El vídeo que se ve a la vez, como una pantalla más. */
const { place } = defineProps<{ place: Place; growable: boolean }>()
const emit = defineEmits<{ grow: []; shape: [ratio: number] }>()

const video = useTemplateRef('video')
const file = computed(() => lineOf(film.id)?.file)
const mine = computed(() => file.value && stuff(file.value))
const long = ref(0)
const at = ref(0)
const loud = ref(1)
/** El navegador no deja que suene sin que se toque algo. */
const blocked = ref(false)
const broken = ref(false)
/** Mientras se arrastra la barra, por dónde. */
const sliding = ref<number | null>(null)

const late = computed(() => call.others.filter(o => (parts.get(o.id) ?? 0) < 1))
const note = computed(() => {
  if (!late.value.length) return ''
  const [one] = late.value
  const part = parts.get(one!.id) ?? 0
  if (late.value.length > 1) return `Aún no lo tienen ${listed(late.value.map(o => o.name))}`
  return part ? `${one!.name} lo está bajando, ${Math.floor(part * 100)} %` : `${one!.name} aún no lo tiene`
})
const coming = computed(() => (mine.value?.state === 'coming' && file.value?.size ? mine.value.got / file.value.size : null))

/* Ir a la vez. Lejos, salta; cerca, va un poco más deprisa o más despacio, que no se nota */

let timer = 0
function follow() {
  const el = video.value
  if (!el || !film.url || broken.value) return
  let want = position()
  if (long.value && want >= long.value) {
    want = long.value
    if (film.playing && film.by === call.me?.id) steer(false, long.value)
  }
  at.value = want
  if (el.seeking || el.readyState < 1) return
  const off = el.currentTime - want
  if (!film.playing || want === long.value) {
    if (!el.paused) el.pause()
    if (Math.abs(off) > 0.04) el.currentTime = want
    return
  }
  if (el.paused && !blocked.value) void el.play().catch(e => (blocked.value = e.name === 'NotAllowedError'))
  if (Math.abs(off) > 0.5) el.currentTime = want
  else el.playbackRate = Math.abs(off) > 0.05 ? 1 - Math.max(-0.08, Math.min(off * 0.4, 0.08)) : 1
}
onMounted(() => (timer = window.setInterval(follow, 200)))
onUnmounted(() => clearInterval(timer))
watch(() => [film.n, film.url], follow, { flush: 'post' })
watch(
  () => film.id,
  () => ((long.value = 0), (broken.value = blocked.value = false)),
)
watch(loud, now => video.value && (video.value.volume = now))
function measure() {
  const el = video.value!
  long.value = Number.isFinite(el.duration) ? el.duration : 0
  if (el.videoWidth) emit('shape', el.videoWidth / el.videoHeight)
  else broken.value = true
}
function wake() {
  blocked.value = false
  follow()
}

const ended = computed(() => long.value > 0 && at.value >= long.value - 0.05)
const toggle = () => (ended.value ? steer(true, 0) : steer(!film.playing))
const jump = (by: number) => steer(film.playing, Math.min(Math.max(0, position() + by), long.value))
function slid(e: Event) {
  steer(film.playing, Number((e.target as HTMLInputElement).value))
  sliding.value = null
}
function clock(s: number) {
  const [h, m, r] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, Math.floor(s) % 60]
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(r).padStart(2, '0')}`
}
const shown = computed(() => sliding.value ?? Math.min(at.value, long.value))
</script>

<template>
  <section
    class="tile film sq"
    :class="[place.role, { headed: place.head }]"
    :style="{ transform: `translate(${place.x}px, ${place.y}px)`, width: `${place.w}px`, height: `${place.h}px`, '--head': `${place.head ?? 0}px` }"
    aria-label="Vídeo para ver juntos"
    @keydown.space.prevent.stop="film.url && toggle()"
    @keydown.left.stop="jump(-5)"
    @keydown.right.stop="jump(5)"
  >
    <video v-if="film.url && !broken" ref="video" :src="film.url" playsinline preload="auto" disablepictureinpicture disableremoteplayback @loadedmetadata="measure" @error="broken = true" @click="toggle" />
    <div v-else class="cover">
      <template v-if="broken">
        <p>Este vídeo no se puede ver aquí. Es de un tipo que {{ mine?.path ? 'la app' : 'el navegador' }} no conoce.</p>
      </template>
      <template v-else-if="coming !== null">
        <p>{{ Math.floor(coming * 100) }} % de {{ weight(file!.size) }}</p>
        <i class="bar"><i :style="{ transform: `scaleX(${coming})` }" /></i>
      </template>
      <template v-else-if="mine?.state === 'lost'"><p>Ya no lo tiene nadie</p></template>
      <span v-else-if="mine?.state === 'here'" class="spin" />
      <button v-else-if="file" class="btn main sq" @click="fetchFilm"><Icon name="get" :size="18" />Bajarlo y verlo · {{ weight(file.size) }}</button>
    </div>
    <button v-if="blocked" class="cover wake" @click="wake"><span class="btn main sq">Toca para verlo</span></button>

    <header v-if="place.role === 'big'">
      <Icon name="play" :size="15" class="live" />
      <b>{{ middle(file?.name ?? '', 34) }}</b>
      <button aria-label="Cerrar el vídeo para todos" title="Cerrar para todos" @click="closeFilm()"><Icon name="close" :size="15" /></button>
    </header>
    <button v-if="growable" class="grow sq" aria-label="Ver el vídeo en grande" @click="$emit('grow')"><Icon name="full" :size="16" /></button>

    <div v-if="film.url && !broken && place.role === 'big'" class="deck sq" :class="{ still: !film.playing || note }">
      <button :aria-label="film.playing && !ended ? 'Parar para todos' : 'Reproducir para todos'" @click="toggle"><Icon :name="film.playing && !ended ? 'pause' : 'play'" :size="20" /></button>
      <span>{{ clock(shown) }}</span>
      <input
        type="range"
        aria-label="Por dónde va"
        min="0"
        :max="long"
        step="0.1"
        :value="shown"
        :style="{ '--done': `${long ? (shown / long) * 100 : 0}%` }"
        @input="sliding = Number(($event.target as HTMLInputElement).value)"
        @change="slid"
      />
      <span>{{ clock(long) }}</span>
      <button v-if="canTurnDown" :aria-label="loud ? 'Quitar el sonido solo para mí' : 'Poner el sonido'" @click="loud = loud ? 0 : 1"><Icon :name="loud ? 'speaker' : 'speaker-off'" :size="19" /></button>
      <p v-if="note">{{ note }}</p>
    </div>
  </section>
</template>

<style scoped>
.film {
  position: absolute;
  top: 0;
  left: 0;
  overflow: hidden;
  border-radius: calc(24px * var(--round));
  background: var(--s1);
  container-type: size;
  contain: strict;
}
video,
.cover {
  position: absolute;
  inset: var(--head) 0 0;
  width: 100%;
  height: calc(100% - var(--head));
}
video {
  object-fit: contain;
  background: #000;
}
.cover {
  display: grid;
  place-content: center;
  place-items: center;
  gap: 14px;
  padding: 20px;
  color: var(--ink2);
  text-align: center;
}
.wake {
  background: rgb(0 0 0 / 0.55);
}
.bar {
  width: 180px;
  height: 4px;
  border-radius: 4px;
  background: var(--s3);
  overflow: hidden;
}
.bar i {
  display: block;
  height: 100%;
  background: var(--live);
  transform-origin: left;
  transition: transform 0.4s linear;
}
header {
  position: absolute;
  inset: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 7px 0 14px;
  font-size: 13.5px;
}
header b {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.film:not(.headed) header {
  background: rgb(0 0 0 / 0.55);
}
.live {
  color: var(--live);
}
header button,
.deck button {
  display: grid;
  place-items: center;
  flex: none;
  width: 38px;
  height: 38px;
  border-radius: 50%;
}
header button {
  width: 30px;
  height: 30px;
}
.grow {
  position: absolute;
  top: 8px;
  right: 8px;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: calc(12px * var(--round));
  background: rgb(0 0 0 / 0.5);
}
.deck {
  position: absolute;
  right: 12px;
  bottom: 12px;
  left: 12px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 8px;
  max-width: 720px;
  margin: 0 auto;
  padding: 5px 8px;
  border-radius: calc(19px * var(--round));
  background: rgb(18 18 20 / 0.92);
  transition: opacity 0.2s;
}
.deck span {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--ink2);
}
.deck p {
  flex: 1 0 100%;
  padding: 0 0 6px 10px;
  font-size: 13px;
  color: var(--ink2);
}
input {
  flex: 1;
  min-width: 0;
  height: 32px;
  margin: 0;
  appearance: none;
  background: linear-gradient(var(--ink), var(--ink)) left / var(--done) 4px no-repeat, linear-gradient(var(--s3), var(--s3)) center / 100% 4px no-repeat;
  cursor: pointer;
}
input::-webkit-slider-thumb {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  appearance: none;
  background: var(--ink);
}
input::-moz-range-thumb {
  width: 14px;
  height: 14px;
  border: 0;
  border-radius: 50%;
  background: var(--ink);
}
@media (hover: hover) {
  .film:not(:hover, :focus-within) .deck:not(.still) {
    opacity: 0;
  }
  header button:hover,
  .deck button:hover {
    background: rgb(255 255 255 / 0.1);
  }
}
@container (max-width: 420px) {
  .deck span:last-of-type {
    display: none;
  }
}
</style>
