<script setup lang="ts">
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import { call, leave, seenAt, status, type Other } from '../lib/call'
import { comeBack, desktop, dragMini } from '../lib/desk'
import { media, toggleCam, toggleMic, unshare } from '../lib/media'
import { closeMini, goBack, hidden } from '../lib/mini'
import { notice } from '../lib/notice'
import { prefs } from '../lib/prefs'
import { split } from '../lib/stage'
import Face from './Face.vue'
import Icon from './Icon.vue'
import Ink from './Ink.vue'
import Knock from './Knock.vue'
import Tile from './Tile.vue'

/** Lo que se ve en la ventanita: las caras y, debajo, lo justo para seguir en la llamada sin volver a ella. */
const { win } = defineProps<{ win: Window }>()

const BAR = 48
const measure = () => ({ w: win.innerWidth, h: win.innerHeight - BAR })
const size = shallowRef(measure())
const resized = () => (size.value = measure())
win.addEventListener('resize', resized)
onUnmounted(() => win.removeEventListener('resize', resized))

/** Lo que alguien comparte manda sobre las caras. */
const screen = computed(() => call.others.filter(o => o.media.screen).sort((a, b) => b.shared - a.shared)[0])
/** Con cuatro personas salgo yo también: así se reparten en dos filas iguales. */
const withMe = computed(() => call.others.length > 2)
const boxes = computed(() => split(screen.value ? 1 : call.others.length + (withMe.value ? 1 : 0), size.value.w, size.value.h))
const place = (i: number) => ({ ...(boxes.value[i] ?? { x: 0, y: 0, w: 0, h: 0 }), role: 'strip' as const })
const mine = computed(() => media.cam && new MediaStream([media.cam]))
const label = (o: Other) => (call.others.length > 1 ? o.name : '')

// Con la llamada escondida, la imagen que hace falta es la que se ve aquí.
watch(
  [boxes, hidden, screen],
  () => {
    if (!hidden.value) return
    call.others.forEach((o, i) => {
      const box = screen.value ? undefined : boxes.value[i]
      seenAt(o.id, box ? Math.min(box.w, box.h) * win.devicePixelRatio : 0)
    })
  },
  { immediate: true },
)

/** Se mueve desde cualquier parte. Con doble clic se vuelve a la llamada. */
function hold(e: MouseEvent) {
  if (!desktop || e.button || (e.target as Element).closest('button')) return
  void (e.detail === 2 ? comeBack() : dragMini())
}
</script>

<template>
  <Teleport :to="win.document.body">
    <div class="mini">
      <div class="faces" :class="{ many: boxes.length > 1 }" @mousedown="hold">
        <Tile v-if="screen" :key="`${screen.id}/screen`" screen :place="place(0)" :name="screen.name" :stream="screen.screen" on :status="status(screen)">
          <template #sheet><Ink :screen="screen.id" /></template>
        </Tile>
        <template v-else>
          <Tile
            v-for="(o, i) in call.others"
            :key="o.id"
            fill
            :place="place(i)"
            :name="o.name"
            :photo="o.photo"
            :label="label(o)"
            :stream="o.cam"
            :on="o.media.cam && o.link !== 'failed'"
            :mic="o.media.mic"
            :talking="o.talking && call.others.length > 1"
            :status="status(o)"
          />
          <Tile v-if="withMe" me fill :place="place(call.others.length)" :name="prefs.name" :stream="mine" :on="!!media.cam" :mic="media.micOn && !!media.mic" :mirror="prefs.mirror && !media.rear" />
        </template>
      </div>

      <div class="notes">
        <Knock v-if="call.knocks[0]" :key="call.knocks[0].id" :who="call.knocks[0]" />
        <p v-else-if="notice" class="say float">
          <Face v-if="notice.who" :name="notice.who" />
          <span
            ><b v-if="notice.who">{{ notice.who }}</b> {{ notice.text }}</span
          >
        </p>
      </div>
      <button v-if="desktop" class="close" aria-label="Quitar la ventanita" @click="closeMini"><Icon name="close" :size="13" /></button>

      <nav aria-label="Controles">
        <button class="sq" :class="{ off: !media.micOn }" :aria-label="media.micOn ? 'Silenciar' : 'Activar micro'" @click="toggleMic()">
          <Icon :name="media.micOn ? 'mic' : 'mic-off'" :size="19" />
        </button>
        <button class="sq" :class="{ off: !media.camOn }" :aria-label="media.camOn ? 'Apagar cámara' : 'Encender cámara'" @click="toggleCam()">
          <Icon :name="media.camOn ? 'cam' : 'cam-off'" :size="19" />
        </button>
        <button v-if="media.screen" class="sq live" aria-label="Dejar de compartir" @click="unshare()"><Icon name="screen" :size="18" /></button>
        <button class="sq" aria-label="Volver a la llamada" @click="goBack"><Icon name="full" :size="18" /></button>
        <button class="sq stop" :aria-label="call.goal?.hostKey && call.others.length > 1 ? 'Terminar para todos' : 'Colgar'" @click="leave()"><Icon name="phone" class="hang" :size="20" /></button>
      </nav>
    </div>
  </Teleport>
</template>

<style scoped>
.mini {
  position: fixed;
  inset: 0;
  display: grid;
  grid-template-rows: minmax(0, 1fr) 48px;
  background: var(--bg);
  cursor: default;
}
.faces {
  position: relative;
  overflow: hidden;
}
/* Una sola imagen llega hasta el borde: las esquinas ya las pone la ventana. */
.faces :deep(.tile) {
  border-radius: 0;
  animation: none;
}
.many :deep(.tile) {
  border-radius: calc(11px * var(--round));
}
.faces :deep(.tile.screen)::after {
  opacity: 0;
}

/* No hay ratón que valga en una ventana que no está activa: lo que se pueda pulsar está siempre a la vista. */
nav {
  display: flex;
  gap: 6px;
  padding: 6px;
}
nav button {
  flex: 1;
  display: grid;
  place-items: center;
  border-radius: calc(12px * var(--round));
  background: var(--s2);
  transition:
    background 0.16s,
    scale 0.2s var(--ease);
}
nav button:active {
  scale: 0.95;
}
nav .off {
  background: color-mix(in srgb, var(--stop) 17%, var(--bg));
  color: #ff8078;
}
nav .live {
  background: var(--live);
  color: #04200f;
}
nav .stop {
  background: var(--stop);
  color: #1c0402;
}
.hang {
  rotate: 135deg;
}

/* Abajo, para no tapar las caras. */
.notes {
  position: absolute;
  inset: auto 6px 54px;
  z-index: 5;
}
.close {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 4;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 99px;
  background: rgb(0 0 0 / 0.5);
}
.say {
  --face: 28px;
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 8px 11px 8px 9px;
  border-radius: 17px;
  font-size: 13px;
  line-height: 1.35;
}
.say span {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.say b {
  font-weight: 620;
}
@media (hover: hover) {
  nav button:not(.off, .live, .stop):hover {
    background: var(--s3);
  }
  nav .stop:hover {
    background: #ff7a72;
  }
  .close:hover {
    background: rgb(0 0 0 / 0.75);
  }
}
</style>
