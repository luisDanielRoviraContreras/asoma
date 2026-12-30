<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { call, type Other } from '../lib/call'
import { canFull, desktop, mac, toggleFull } from '../lib/desk'
import { canMini, toggleMini } from '../lib/mini'
import type { Picture } from '../lib/peer'
import { team } from '../lib/team'
import { canNote, noting, startNotes, stopNotes } from '../lib/recap'
import { canRecord, record, recording, stopRecording } from '../lib/record'
import Icon from './Icon.vue'
import Logo from './Logo.vue'
import Mates from './Mates.vue'
import Pop from './Pop.vue'

const { full } = defineProps<{ full: boolean }>()

const now = ref(Date.now())
const tick = setInterval(() => (now.value = Date.now()), 1000)
onUnmounted(() => clearInterval(tick))

/** Lo que ha pasado desde entonces. */
function clock(from: number) {
  const s = Math.max(0, Math.floor((now.value - from) / 1000))
  const two = (n: number) => String(n).padStart(2, '0')
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60]
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
}
const time = computed(() => (call.began && call.phase === 'in' ? clock(call.began) : ''))
/** Quien graba, si no soy yo. */
const recorder = computed(() => call.others.find(o => o.media.rec))

/* Cómo va la conexión, en palabras y con sus números */

const open = ref(false)
type Health = 'good' | 'fair' | 'bad'
const health = (o: Other): Health => {
  if (o.link !== 'live') return 'bad'
  const n = o.numbers
  if (!n) return 'good'
  return n.loss > 0.08 || n.ms > 450 ? 'bad' : n.loss > 0.025 || n.ms > 220 ? 'fair' : 'good'
}
const worst = computed<Health>(() => {
  const all = call.others.map(health)
  return all.includes('bad') ? 'bad' : all.includes('fair') || !call.online ? 'fair' : 'good'
})
const lines = (p: Picture) => `${Math.min(p.w, p.h)}p`
const label = computed(() => {
  if (!call.online) return 'Reconectando'
  if (call.others.some(o => o.link !== 'live')) return 'Conectando'
  const seen = call.others.map(o => (o.media.screen && o.numbers?.screen) || (o.media.cam && o.numbers?.cam)).filter(p => !!p)
  const best = seen.sort((a, b) => Math.min(b.w, b.h) - Math.min(a.w, a.h))[0]
  return best ? lines(best) : 'Conectado'
})
/** Una pantalla quieta no manda imágenes nuevas: no hay cuántas por segundo. */
const picture = (p: Picture) => `${p.w} × ${p.h}${p.fps ? `, ${p.fps} fps` : ''}`
const mbps = (n: number) => `${n.toLocaleString('es', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} Mb/s`
</script>

<template>
  <header class="top" :class="{ lights: desktop && mac && !full }" data-tauri-drag-region>
    <p class="who">
      <template v-if="time">
        <b>{{ time }}</b>
      </template>
      <template v-else-if="call.phase === 'in'"><i class="wait" />{{ team.room ? 'Tu sala está abierta' : 'Esperando a que entre alguien' }}</template>
      <Logo v-else />
    </p>
    <button v-if="recording.since" class="rec mine" aria-label="Dejar de grabar" title="Dejar de grabar" @click="stopRecording"><i />{{ clock(recording.since) }}<Icon name="close" :size="13" /></button>
    <button v-if="noting.since" class="rec mine" aria-label="Dejar de tomar notas" title="Dejar de tomar notas" @click="stopNotes"><Icon name="notes" :size="14" />{{ clock(noting.since) }}<Icon name="close" :size="13" /></button>
    <p v-else-if="noting.making" class="making"><i class="wait" /><span>Resumiendo</span></p>
    <p v-if="recorder && !recording.since && !noting.since" class="rec"><i /><span>{{ recorder.media.notes ? 'Notas de' : 'Graba' }} {{ recorder.name }}</span></p>
    <div class="side">
      <Mates v-if="team.ready && call.phase === 'out'" />
      <div v-if="call.phase === 'in' && call.others.length" class="health">
        <button class="chip" :class="worst" :aria-expanded="open" aria-label="Estado de la conexión" @click="open = !open"><i />{{ label }}</button>
        <Pop v-if="open" align="end" side="bottom" label="Estado de la conexión" @close="open = false">
          <p v-if="!call.online && call.others.some(o => o.link === 'live')" class="note">El vídeo y la voz siguen. El chat vuelve solo en un momento.</p>
          <dl v-for="o in call.others" :key="o.id">
            <h2>{{ o.name }}</h2>
            <template v-if="o.link === 'live' && o.numbers">
              <template v-if="o.media.cam && o.numbers.cam"><dt>Cámara</dt><dd>{{ picture(o.numbers.cam) }}</dd></template>
              <template v-if="o.media.screen && o.numbers.screen"><dt>Pantalla</dt><dd>{{ picture(o.numbers.screen) }}</dd></template>
              <dt>Llega</dt><dd>{{ mbps(o.numbers.down) }}</dd>
              <dt>Sale</dt><dd>{{ mbps(o.numbers.up) }}</dd>
              <dt>Retraso</dt><dd>{{ o.numbers.ms }} ms</dd>
              <template v-if="o.numbers.loss > 0.01"><dt>Se pierde</dt><dd>{{ Math.round(o.numbers.loss * 100) }} %</dd></template>
              <dt>Camino</dt><dd>{{ o.numbers.relayed ? 'Por el ordenador de quien invita' : 'Directo' }}</dd>
            </template>
            <template v-else><dt>Conectando…</dt><dd /></template>
          </dl>
        </Pop>
      </div>
      <button v-if="call.phase === 'in' && canRecord && call.goal?.hostKey && !recording.since" class="icon" aria-label="Grabar la llamada" title="Grabar la llamada" :disabled="recording.starting" @click="record">
        <Icon name="rec" :size="18" />
      </button>
      <button v-if="call.phase === 'in' && canNote && call.goal?.hostKey && !noting.since" class="icon" aria-label="Tomar notas de la llamada" title="Tomar notas" :disabled="noting.starting" @click="startNotes">
        <Icon name="notes" :size="18" />
      </button>
      <button v-if="call.phase === 'in' && call.others.length && canMini && !full" class="icon" aria-label="Ventana pequeña con las caras" title="Ventana pequeña" @click="toggleMini">
        <Icon name="pip" :size="18" />
      </button>
      <button v-if="call.phase === 'in' && canFull" class="icon" :aria-label="full ? 'Salir de pantalla completa' : 'Pantalla completa'" title="Pantalla completa (F)" @click="toggleFull">
        <Icon name="full" :size="18" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.top {
  position: relative;
  min-width: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 12px;
  height: 46px;
  padding: 0 6px 0 8px;
  font-size: 14px;
}
.lights {
  padding-left: 82px;
}
.who {
  display: flex;
  align-items: center;
  gap: 9px;
  color: var(--ink3);
  pointer-events: none;
}
.wait {
  background: var(--ink2);
  animation: breathe 1.8s ease-in-out infinite;
}
@keyframes breathe {
  50% {
    opacity: 0.25;
  }
}
b {
  color: var(--ink);
  font-weight: 560;
  font-variant-numeric: tabular-nums;
}
/* Los botones y etiquetas no se encogen: antes se corta el nombre. */
.making {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--ink2);
  font-size: 13px;
}
/* Se está grabando: que se vea siempre. */
.rec {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  height: 28px;
  padding: 0 11px 0 10px;
  border-radius: 99px;
  background: color-mix(in srgb, var(--stop) 17%, var(--bg));
  color: #ff8d86;
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.rec span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rec i {
  flex: none;
  background: var(--stop);
  animation: breathe 1.8s ease-in-out infinite;
}
.rec.mine {
  padding-right: 8px;
  transition: background 0.16s;
}
.rec :deep(svg) {
  opacity: 0.7;
}
@media (hover: hover) {
  .rec.mine:hover {
    background: color-mix(in srgb, var(--stop) 28%, var(--bg));
  }
}
.side {
  min-width: 0;
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 2px;
}
.health {
  position: relative;
}
.chip {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 11px;
  border-radius: 99px;
  color: var(--ink2);
  font-variant-numeric: tabular-nums;
}
i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--live);
}
.fair i {
  background: #ffc24b;
}
.bad i {
  background: var(--stop);
}
.icon {
  display: grid;
  place-items: center;
  width: 36px;
  height: 32px;
  border-radius: 99px;
  color: var(--ink2);
}
@media (hover: hover) {
  .chip:hover,
  .icon:hover {
    background: var(--s1);
    color: var(--ink);
  }
}
/* Tan ancho como los datos, sin ensanchar el panel. */
.note {
  width: 0;
  min-width: 100%;
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
  text-wrap: pretty;
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 5px 16px;
  padding: 10px 12px;
  font-variant-numeric: tabular-nums;
}
dl + dl {
  border-top: 1px solid var(--line);
}
h2 {
  grid-column: 1 / -1;
  margin-bottom: 3px;
  font-size: 15px;
}
dt {
  color: var(--ink3);
}
dd {
  text-align: right;
}
@media (max-width: 640px) {
  .top {
    height: calc(44px + env(safe-area-inset-top));
    padding-top: env(safe-area-inset-top);
  }
}
</style>
