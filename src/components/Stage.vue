<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { call, retry, seenAt, status } from '../lib/call'
import { canTurnDown, media, share, unshare, wake } from '../lib/media'
import { film } from '../lib/film'
import { canHold, drop as release, hold, holding, waiting } from '../lib/hand'
import { colorOf, pen } from '../lib/ink'
import { hidden, mini } from '../lib/mini'
import { notify } from '../lib/notice'
import { prefs } from '../lib/prefs'
import { arrange, nearest, type Place } from '../lib/stage'
import About from './About.vue'
import Door from './Door.vue'
import Face from './Face.vue'
import Film from './Film.vue'
import Ink from './Ink.vue'
import Pop from './Pop.vue'
import Reins from './Reins.vue'
import Tile from './Tile.vue'

/** `bare`: a pantalla completa, sin marcos. */
const { bare } = defineProps<{ bare: boolean }>()

const root = useTemplateRef('root')
const panel = useTemplateRef('panel')
const size = shallowRef({ w: 0, h: 0 })
const panelHeight = ref(320)

/* Las piezas */

const screens = computed(() => call.others.filter(o => o.media.screen))
/** El vídeo que se ve a la vez va como una pantalla más, y manda sobre las otras. */
const FILM = 'film/screen'
const keys = computed(() => [...(film.id && call.phase === 'in' ? [FILM] : []), ...call.others.flatMap(o => (o.media.screen ? [`${o.id}/screen`, o.id] : [o.id]))])
/** Lo que comparto. Lo ven los demás; aquí sale en pequeño, para no olvidarse de que se está compartiendo. */
const MINE = 'me/screen'
const sharing = computed(() => !!media.screen && call.phase === 'in')
/** Lo que alguien ha puesto en grande a mano. */
const picked = ref<string | null>(null)
const focus = computed(() => {
  if (picked.value && (keys.value.includes(picked.value) || (picked.value === MINE && sharing.value))) return picked.value
  if (keys.value.includes(FILM)) return FILM
  const last = [...screens.value].sort((a, b) => b.shared - a.shared)[0]
  return last ? `${last.id}/screen` : null
})
// Una pantalla nueva manda sobre lo elegido antes.
watch(
  () => [film.id, sharing.value, ...screens.value.map(o => o.id)].join(),
  () => (picked.value = null),
)
/* Señalar y dibujar en la pantalla que se ve en grande */
const drawable = computed(() => (focus.value?.endsWith('/screen') && focus.value !== FILM ? focus.value : null))
let told = false
watch([pen, drawable], ([on, screen]) => {
  if (!on) return
  if (!screen) return void (pen.value = false)
  if (!told) notify(matchMedia('(hover: none)').matches ? 'Dibuja con el dedo. Se borra solo.' : 'Mueve el ratón para señalar y arrastra para dibujar. Se borra solo.', 4500)
  told = true
})
// Al poner otra cosa en grande se suelta: lo que no se ve no se maneja.
watch(drawable, screen => holding.value && screen !== `${holding.value}/screen` && release())
const outside = computed(() => call.phase !== 'in')

/** La forma de cada imagen, para que su marco se le parezca. */
const shapes = reactive<Record<string, number>>({})
const shaped = (key: string, ratio: number) => (shapes[key] = Math.round(ratio * 100) / 100)

const places = computed(() =>
  arrange({
    ...size.value,
    others: keys.value,
    sharing: sharing.value,
    focus: focus.value,
    shapes,
    panel: outside.value,
    panelHeight: panelHeight.value,
    corner: prefs.corner,
    bare,
  }),
)
const nowhere: Place = { x: 0, y: 0, w: 0, h: 0, role: 'big' }

function grow(key: string) {
  picked.value = focus.value === key ? null : key
}
/** Si ya es la única en grande, no hay nada que agrandar. */
const single = computed(() => {
  const big = Object.keys(places.value).filter(k => places.value[k]!.role === 'big')
  return big.length === 1 ? big[0] : null
})
const growable = (key: string) => picked.value === key || single.value !== key

const mine = computed(() => media.cam && new MediaStream([media.cam]))
const shared = computed(() => media.screen && new MediaStream([media.screen]))

watch([places, mini, hidden], ([now]) => {
  // Mientras se ve la ventanita y no esto, la imagen que hace falta la dice ella.
  if (mini.value && hidden.value) return
  for (const o of call.others) {
    const p = now[o.id]
    if (p) seenAt(o.id, Math.min(p.w, p.h) * devicePixelRatio)
  }
})

/* Las opciones de una persona, junto al botón que las pide o donde se pulse con el derecho */

const asked = shallowRef<{ id: string; key: string; opener: HTMLElement | null; x: number; y: number; w: number; h: number } | null>(null)
const about = computed(() => call.others.find(o => o.id === asked.value?.id))
const options = computed(() => canTurnDown || !!call.goal?.hostKey)
function ask(id: string, key: string, from: HTMLElement | MouseEvent) {
  if (from instanceof HTMLElement && asked.value?.opener === from) return void (asked.value = null)
  const stage = root.value!.getBoundingClientRect()
  const at = from instanceof HTMLElement ? from.getBoundingClientRect() : { x: from.clientX, y: from.clientY, width: 0, height: 0 }
  asked.value = { id, key, opener: from instanceof HTMLElement ? from : null, x: at.x - stage.x, y: at.y - stage.y, w: at.width, h: at.height }
}
// Al moverse las imágenes, el menú señalaría a otra.
watch(places, () => (asked.value = null))

/* Movimiento: solo al cambiar la disposición, no al estirar la ventana */

const moving = ref(false)
let still = 0
watch(
  () => [outside.value, focus.value, keys.value.join(), sharing.value, bare, prefs.corner, call.chatOpen, Object.values(shapes)].join('|'),
  () => {
    moving.value = true
    clearTimeout(still)
    still = window.setTimeout(() => (moving.value = false), 460)
  },
)

let eye: ResizeObserver | undefined
onMounted(() => {
  eye = new ResizeObserver(() => {
    const el = root.value
    if (el) size.value = { w: el.clientWidth, h: el.clientHeight }
    const inner = panel.value?.firstElementChild
    if (inner instanceof HTMLElement) panelHeight.value = inner.offsetHeight
  })
  if (root.value) eye.observe(root.value)
})
watch(
  () => panel.value?.firstElementChild,
  el => el && eye?.observe(el),
  { flush: 'post' },
)
onUnmounted(() => eye?.disconnect())

/* Mi miniatura se arrastra a cualquier esquina */

const drag = shallowRef<{ x: number; y: number; dx: number; dy: number } | null>(null)
const me = computed(() => {
  const p = places.value.me ?? nowhere
  return drag.value ? { ...p, x: p.x + drag.value.dx, y: p.y + drag.value.dy } : p
})
function grab(e: PointerEvent) {
  if (places.value.me?.role !== 'mini' || e.button) return
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  drag.value = { x: e.clientX, y: e.clientY, dx: 0, dy: 0 }
}
function pull(e: PointerEvent) {
  const d = drag.value
  if (d) drag.value = { ...d, dx: e.clientX - d.x, dy: e.clientY - d.y }
}
function drop() {
  if (!drag.value) return
  const p = me.value
  const corner = nearest(p.x + p.w / 2, p.y + p.h / 2, size.value.w, size.value.h)
  moving.value = true
  clearTimeout(still)
  still = window.setTimeout(() => (moving.value = false), 460)
  drag.value = null
  prefs.corner = corner
}

const camTrouble = computed(
  () =>
    ({
      denied: 'No hay permiso para la cámara',
      missing: 'No se encuentra ninguna cámara',
      busy: 'La cámara la usa otro programa',
      unsupported: 'Este navegador no deja usar la cámara. Abre el link en Chrome o Safari.',
      '': '',
    })[media.camTrouble],
)
</script>

<template>
  <main ref="root" class="stage" :class="{ moving, dragging: drag }" :style="{ '--color': call.me ? colorOf(call.me.id) : undefined }">
    <Tile
      v-for="o in call.others"
      :key="o.id"
      :place="places[o.id] ?? nowhere"
      :name="o.name"
      :photo="o.photo"
      :stream="o.cam"
      :on="o.media.cam && o.link !== 'failed'"
      :mic="o.media.mic"
      :talking="o.talking"
      :status="status(o)"
      :failed="o.link === 'failed' && !o.away"
      :grown="picked === o.id"
      :growable="growable(o.id)"
      :options
      :asked="asked?.key === o.id"
      @ask="ask(o.id, o.id, $event)"
      @grow="grow(o.id)"
      @shape="shaped(o.id, $event)"
      @retry="retry(o.id)"
    />
    <Film v-if="keys.includes(FILM)" :place="places[FILM] ?? nowhere" :growable="focus !== FILM" @grow="grow(FILM)" @shape="shaped(FILM, $event)" />
    <Tile
      v-for="o in screens"
      :key="`${o.id}/screen`"
      screen
      :place="places[`${o.id}/screen`] ?? nowhere"
      :name="o.name"
      :stream="o.screen"
      :on="o.media.screen"
      :status="status(o)"
      :grown="picked === `${o.id}/screen`"
      :growable="focus !== `${o.id}/screen`"
      :options
      :asked="asked?.key === `${o.id}/screen`"
      :drawable="drawable === `${o.id}/screen`"
      :drawing="pen"
      @ask="ask(o.id, `${o.id}/screen`, $event)"
      @grow="grow(`${o.id}/screen`)"
      :holdable="drawable === `${o.id}/screen` && canHold(o.id)"
      :held="holding === o.id ? 'on' : waiting === o.id ? 'wait' : ''"
      @hold="hold(o.id)"
      @pen="pen = !pen"
      @shape="shaped(`${o.id}/screen`, $event)"
    >
      <template #sheet>
        <Ink :screen="o.id" :pen="pen && drawable === `${o.id}/screen`" />
        <Reins v-if="holding === o.id && drawable === `${o.id}/screen`" />
      </template>
    </Tile>
    <Tile
      v-if="sharing"
      me
      screen
      :place="places[MINE] ?? nowhere"
      :name="`Compartes ${media.what}`"
      :stream="shared"
      :sound="!!media.sound"
      on
      :grown="picked === MINE"
      growable
      :drawable="drawable === MINE"
      :drawing="pen"
      @grow="grow(MINE)"
      @pen="pen = !pen"
      @stop="unshare"
      @swap="share"
      @shape="shaped(MINE, $event)"
    >
      <template v-if="call.me" #sheet><Ink :screen="call.me.id" :pen="pen && drawable === MINE" /></template>
    </Tile>
    <Tile
      me
      :class="{ grab: me.role === 'mini' }"
      :place="me"
      :name="prefs.name || call.me?.name || ''"
      :stream="mine"
      :on="!!media.cam"
      :mic="media.awake && !media.asking ? media.micOn && (!!media.mic || media.opening) : undefined"
      :talking="call.talking"
      :mirror="prefs.mirror && !media.rear"
      @pointerdown="grab"
      @pointermove="pull"
      @pointerup="drop"
      @pointercancel="drop"
      @shape="shaped('me', $event)"
    >
      <template #idle>
        <Face :name="prefs.name || call.me?.name" me />
        <template v-if="me.role === 'big'">
          <button v-if="!media.awake && call.phase === 'out' && !call.ended" class="btn sq" @click="wake">Encender cámara y micro</button>
          <p v-else-if="media.asking" class="note">Acepta el permiso de cámara y micrófono</p>
          <p v-else-if="media.opening" class="note"><span class="spin" /> Encendiendo la cámara</p>
          <p v-else-if="camTrouble" class="note">{{ camTrouble }}</p>
        </template>
      </template>
    </Tile>

    <div v-if="asked && about" class="asked" :style="{ left: `${asked.x}px`, top: `${asked.y}px`, width: `${asked.w}px`, height: `${asked.h}px` }">
      <Pop
        :label="`Opciones de ${about.name}`"
        :opener="asked.opener"
        :align="asked.x + asked.w > 320 ? 'end' : 'start'"
        :side="asked.y > size.h / 2 ? 'top' : 'bottom'"
        @close="asked = null"
      >
        <About :who="about" @done="asked = null" />
      </Pop>
    </div>

    <section v-if="outside" ref="panel" class="panel sq" :style="{ transform: `translate(${places.panel?.x ?? 0}px, ${places.panel?.y ?? 0}px)`, width: `${places.panel?.w ?? 0}px`, height: `${places.panel?.h ?? 0}px` }">
      <Door :below="places.panel?.role === 'below'" />
    </section>
  </main>
</template>

<style scoped>
.stage {
  position: relative;
  min-width: 0;
  min-height: 0;
}
.moving :deep(.tile),
.moving .panel {
  transition:
    transform 0.44s var(--ease),
    width 0.44s var(--ease),
    height 0.44s var(--ease);
}
.grab {
  cursor: grab;
  touch-action: none;
}
.dragging .grab {
  cursor: grabbing;
  transition: none;
}
/* Encima de los avisos, que también flotan sobre las imágenes. */
.asked {
  position: absolute;
  z-index: 10;
  pointer-events: none;
}
.asked :deep(.veil > *),
.asked :deep(.veil) {
  pointer-events: auto;
}
.panel {
  position: absolute;
  top: 0;
  left: 0;
  overflow-y: auto;
  border-radius: calc(24px * var(--round));
  background: var(--s1);
}
.note {
  display: flex;
  align-items: center;
  gap: 9px;
  max-width: 32ch;
  color: var(--ink2);
}
</style>
