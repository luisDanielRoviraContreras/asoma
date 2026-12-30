<script setup lang="ts">
import { computed, onUnmounted, ref, useTemplateRef, watch, watchEffect } from 'vue'
import { visible, type Place } from '../lib/stage'
import Face from './Face.vue'
import Icon from './Icon.vue'

const p = withDefaults(
  defineProps<{
    place: Place
    name: string
    photo?: string
    /** Lo que pone en su etiqueta, si no es su nombre. Vacío: sin etiqueta, salvo que esté en silencio. */
    label?: string
    stream: MediaStream | null
    /** Esa persona tiene la cámara encendida o comparte pantalla. */
    on: boolean
    mic?: boolean
    me?: boolean
    screen?: boolean
    /** Lo que comparto va también con su sonido. */
    sound?: boolean
    mirror?: boolean
    talking?: boolean
    /** Llena siempre su marco, aunque se vea menos de la mitad de la imagen. */
    fill?: boolean
    status?: string
    failed?: boolean
    grown?: boolean
    /** Hay más de una imagen: tiene sentido elegir cuál va en grande. */
    growable?: boolean
    /** Se le puede cambiar el volumen o sacar: lleva un botón con sus opciones, y el botón derecho las abre. */
    options?: boolean
    asked?: boolean
    /** Se puede señalar y dibujar encima, y si se está haciendo. */
    drawable?: boolean
    drawing?: boolean
    /** Se puede pedir el mando a distancia, y cómo va: pedido o en la mano. */
    holdable?: boolean
    held?: '' | 'wait' | 'on'
  }>(),
  // Sin decir nada del micro no es lo mismo que tenerlo en silencio.
  { mic: undefined, label: undefined },
)
const emit = defineEmits<{ grow: []; retry: []; stop: []; swap: []; pen: []; hold: []; ask: [at: HTMLElement | MouseEvent]; shape: [ratio: number] }>()

function right(e: MouseEvent) {
  if (!p.options) return
  e.preventDefault()
  emit('ask', e)
}

const video = useTemplateRef('video')
const shape = ref(16 / 9)
/** Ya ha llegado una imagen de esta vez, no la última de antes de apagar. */
const seen = ref(false)
let turn = 0

watchEffect(
  () => {
    if (video.value && video.value.srcObject !== p.stream) video.value.srcObject = p.stream
  },
  { flush: 'post' },
)

watch(
  [() => p.stream, () => p.on, video],
  () => {
    const mine = ++turn
    seen.value = false
    const el = video.value
    if (!p.on || !p.stream || !el) return
    const show = () => mine === turn && (seen.value = true)
    el.requestVideoFrameCallback?.(show)
    // Por si no avisa: ventana tapada o navegador antiguo.
    setTimeout(() => el.videoWidth > 2 && show(), 1500)
    void el.play().catch(() => {})
  },
  { flush: 'post', immediate: true },
)
onUnmounted(() => turn++)

function measure() {
  const el = video.value
  if (!el || el.videoWidth <= 2) return
  shape.value = el.videoWidth / el.videoHeight
  emit('shape', shape.value)
}

const showing = computed(() => p.on && seen.value)
const whole = computed(() => p.screen || (!p.fill && visible(shape.value, p.place) < 0.5))
const box = computed(() => ({
  transform: `translate(${p.place.x}px, ${p.place.y}px)`,
  width: `${p.place.w}px`,
  height: `${p.place.h}px`,
  '--head': `${p.place.head ?? 0}px`,
  '--foot': `${p.place.foot ?? 0}px`,
}))
/** Dónde cae justo la imagen de una pantalla: sin su marco ni las franjas que la rodeen. */
const sheet = computed(() => {
  const { w, h, head = 0, foot = 0 } = p.place
  const rim = head ? 2.5 : 0
  const [across, down] = [w - 2 * rim, h - (head || foot) - rim]
  const wide = Math.min(across, down * shape.value)
  const tall = wide / shape.value
  return { left: `${rim + (across - wide) / 2}px`, top: `${head + (down - tall) / 2}px`, width: `${wide}px`, height: `${tall}px` }
})
const called = computed(() => p.label ?? (p.screen ? (p.me ? p.name : `Pantalla de ${p.name}`) : p.me ? 'Tú' : p.name))
</script>

<template>
  <div class="tile sq" :class="[place.role, { talking: talking && !me, screen, headed: place.head }]" :style="box" @contextmenu="right">
    <video
      ref="video"
      autoplay
      playsinline
      muted
      disablepictureinpicture
      :class="{ showing, whole, mirror }"
      @resize="measure"
      @loadedmetadata="measure"
    />
    <div class="cover" :class="{ gone: showing }">
      <slot name="idle">
        <Face v-if="!screen" :name :me :photo />
        <span v-else-if="!status" class="spin" />
        <p v-if="status" class="status" :class="{ failed }">{{ status }}</p>
        <button v-if="failed" class="btn sq" @click="$emit('retry')">Reintentar</button>
      </slot>
    </div>
    <div v-if="showing && $slots.sheet" class="sheet" :style="sheet"><slot name="sheet" /></div>
    <p v-if="showing && status" class="status over">{{ status }}</p>
    <div v-if="called || mic === false" class="tag" :class="{ dark: showing, brief: screen && showing && place.role === 'big' }">
      <Icon v-if="mic === false" name="mic-off" :size="15" class="muted" />
      <Icon v-if="screen" name="screen" :size="place.head ? 17 : 14" class="live" />
      <span v-if="called" class="name">{{ called }}</span>
      <span v-if="sound" class="live" role="img" aria-label="con sonido"><Icon name="speaker" :size="14" /></span>
    </div>
    <button
      v-if="growable"
      class="grow sq"
      :aria-label="grown ? 'Ver a todos igual' : `Ver en grande: ${called}`"
      :aria-pressed="grown"
      @click="$emit('grow')"
    >
      <Icon name="full" :size="16" />
    </button>
    <button
      v-if="options"
      class="dots sq"
      :aria-label="`Opciones de ${name}`"
      aria-haspopup="dialog"
      :aria-expanded="asked"
      @click="$emit('ask', $event.currentTarget as HTMLElement)"
    >
      <Icon name="more" :size="17" />
    </button>
    <button v-if="drawable && showing" class="pen" :aria-pressed="drawing" aria-label="Señalar y dibujar" @click="$emit('pen')">
      <Icon name="pen" :size="15" />
      <span>Señalar</span>
    </button>
    <button v-if="holdable && showing" class="pen hold" :aria-pressed="!!held" :aria-label="held === 'on' ? 'Soltar el control' : held ? 'Dejar de pedirlo' : 'Controlar su pantalla'" @click="$emit('hold')">
      <Icon name="mouse" :size="15" />
      <span>{{ held === 'on' ? 'Soltar' : held ? 'Esperando…' : 'Controlar' }}</span>
    </button>
    <div v-if="screen && me" class="own">
      <button class="swap" aria-label="Cambiar de ventana" @click="$emit('swap')">
        <Icon name="flip" :size="14" />
        <span class="word">Cambiar</span>
      </button>
      <button class="quit" aria-label="Dejar de compartir" @click="$emit('stop')">
        <span>Dejar<span class="rest"> de compartir</span></span>
        <Icon name="close" :size="14" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.tile {
  position: absolute;
  top: 0;
  left: 0;
  overflow: hidden;
  border-radius: calc(24px * var(--round));
  background: var(--s1);
  container-type: size;
  contain: strict;
}
.tile::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  corner-shape: inherit;
  pointer-events: none;
  box-shadow: inset 0 0 0 2.5px var(--live);
  opacity: 0;
  transition: opacity 0.22s;
}
.talking::after {
  opacity: 1;
}
.strip,
.mini {
  border-radius: calc(17px * var(--round));
}
.mini {
  z-index: 3;
  box-shadow: 0 10px 34px rgb(0 0 0 / 0.42);
}

video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transition: opacity 0.28s;
}
.showing {
  opacity: 1;
}
.whole {
  object-fit: contain;
}
.mirror {
  scale: -1 1;
}

.sheet {
  position: absolute;
}

.cover {
  --face: clamp(38px, 26cqmin, 124px);
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 16px;
  text-align: center;
  transition: opacity 0.28s;
}
.gone {
  opacity: 0;
  pointer-events: none;
}
.status {
  color: var(--ink2);
  font-size: 14px;
}
.strip .status,
.mini .status {
  font-size: 12px;
}
.failed {
  color: var(--stop);
}
.over {
  position: absolute;
  top: calc(12px + var(--head));
  left: 50%;
  translate: -50% 0;
  padding: 6px 12px;
  border-radius: 99px;
  background: rgb(0 0 0 / 0.62);
  color: var(--ink);
  font-size: 13px;
}

.tag {
  position: absolute;
  left: 12px;
  bottom: 12px;
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: calc(100% - 24px);
  padding: 5px 10px;
  border-radius: 99px;
  font-size: 13px;
  font-weight: 540;
  line-height: 1.3;
  transition: background 0.28s;
}
.tag.dark {
  background: rgb(0 0 0 / 0.5);
}
/* A pantalla completa no hay cabecera: el nombre se aparta para no tapar nada. */
.brief {
  animation: aside 0.4s 4s forwards;
}
.tile:hover .brief {
  animation: none;
}
@keyframes aside {
  to {
    opacity: 0;
  }
}
.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.muted {
  color: var(--stop);
}
.live {
  color: var(--live);
}
.strip .tag,
.mini .tag {
  left: 7px;
  bottom: 7px;
  max-width: calc(100% - 14px);
  padding: 3px 8px;
  font-size: 12px;
}
/* Muy baja, como con el chat abierto en el teléfono: la cara y el nombre se pisarían. */
@container (max-height: 74px) {
  .mini .tag:not(:has(.muted)),
  .mini .name {
    display: none;
  }
  .mini .tag {
    padding: 3px;
  }
}

.grow,
.dots {
  position: absolute;
  top: 12px;
  right: 12px;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: calc(12px * var(--round));
  background: rgb(0 0 0 / 0.5);
  opacity: 0;
  transition:
    opacity 0.16s,
    background 0.16s;
}
.big .grow ~ .dots {
  right: 54px;
}
:is(.grow, .dots):focus-visible,
.dots[aria-expanded='true'],
.tile:hover :is(.grow, .dots) {
  opacity: 1;
}
:is(.grow, .dots):hover,
.dots[aria-expanded='true'] {
  background: rgb(0 0 0 / 0.75);
}
/* En las pequeñas se pulsa en cualquier parte, para no tapar la cara con un botón. */
.strip .grow {
  inset: 0;
  place-items: start end;
  width: 100%;
  height: 100%;
  padding: 10px;
  border-radius: inherit;
  background: linear-gradient(rgb(0 0 0 / 0.4), transparent 50%);
}
.strip .dots {
  top: 4px;
  right: auto;
  left: 5px;
  width: 30px;
  height: 30px;
  border-radius: calc(10px * var(--round));
  background: none;
}
.strip .dots:hover,
.strip .dots[aria-expanded='true'] {
  background: rgb(0 0 0 / 0.55);
}
@media (hover: none) {
  .big :is(.grow, .dots) {
    opacity: 0.8;
  }
  /* En pequeño no hay sitio para dos botones: primero se ve en grande. */
  .strip .dots {
    display: none;
  }
}

/* Una pantalla compartida: marco verde por fuera de la imagen, con lo que es y, si es la mía, cómo pararla. */
.tile.screen {
  border-radius: calc(12px * var(--round));
  background: #000;
  animation: arrive 0.45s var(--spring);
}
@keyframes arrive {
  from {
    opacity: 0;
    scale: 0.95;
  }
}
.screen::after {
  box-shadow: inset 0 0 0 2.5px var(--live);
}
.headed::after,
.screen.strip::after {
  opacity: 1;
}
/* Lo que se comparte suele ser blanco. */
.screen .tag.dark {
  background: rgb(0 0 0 / 0.72);
}
.screen.strip video,
.screen.strip .cover {
  height: calc(100% - var(--foot));
}
.tile.headed {
  background: #12241a;
}
.headed video,
.headed .cover {
  inset: var(--head) 2.5px 2.5px;
  width: calc(100% - 5px);
  height: calc(100% - var(--head) - 2.5px);
  border-radius: 0 0 calc(9.5px * var(--round)) calc(9.5px * var(--round));
  corner-shape: inherit;
  background: #000;
}
.tile.headed .tag {
  top: 7px;
  bottom: auto;
  left: 8px;
  height: 25px;
  padding: 0 11px 0 9px;
  background: var(--live);
  color: #04200f;
  font-weight: 620;
  animation: none;
}
.headed .live {
  color: inherit;
}
/* La mía ya lleva el botón en verde: su nombre va sin fondo. */
.tile.headed .tag:has(~ .own) {
  max-width: calc(100% - 392px);
  background: none;
  color: var(--ink);
}
.headed .tag:has(~ .own) .live {
  color: var(--live);
}

/* El lápiz, en la cabecera. A pantalla completa no la hay: va arriba, y se aparta como los demás botones. */
.pen {
  position: absolute;
  top: 12px;
  right: 100px;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 13px 0 11px;
  border-radius: 99px;
  background: rgb(0 0 0 / 0.5);
  font-size: 13px;
  font-weight: 600;
  transition:
    background 0.16s,
    opacity 0.16s;
}
.tile:not(.headed, :hover) .pen:not([aria-pressed='true'], :focus-visible) {
  opacity: 0;
}
.tile.headed .pen {
  top: 7px;
  right: 8px;
  height: 25px;
  padding: 0 11px 0 8px;
  background: rgb(255 255 255 / 0.12);
}
.headed .pen:has(~ .own) {
  right: 282px;
}
.tile .pen[aria-pressed='true'] {
  background: var(--color);
  color: #111;
}
.headed .tag:has(~ .pen) {
  max-width: calc(100% - 128px);
}
/* El mando a distancia, al lado del lápiz. */
.tile .hold {
  right: 206px;
}
.tile.headed .hold {
  right: 108px;
}
.tile .hold[aria-pressed='true'] {
  background: var(--live);
}
.headed .tag:has(~ .hold) {
  max-width: calc(100% - 240px);
}
@media (hover: hover) {
  .headed .pen:not([aria-pressed='true']):hover {
    background: rgb(255 255 255 / 0.22);
  }
}
@media (hover: none) {
  .tile:not(.headed) .pen {
    opacity: 0.85;
  }
}
@container (max-width: 560px) {
  .headed .pen:is(:has(~ .own), .hold, :has(~ .hold)) span,
  .headed :is(.rest, .word) {
    display: none;
  }
  .headed .pen:has(~ .own) {
    right: 136px;
  }
  .tile.headed .hold {
    right: 50px;
  }
  .headed .tag:has(~ .hold) {
    max-width: calc(100% - 100px);
  }
  .tile.headed .tag:has(~ .own) {
    max-width: calc(100% - 190px);
  }
}

.own {
  position: absolute;
  z-index: 1;
  display: flex;
  gap: 6px;
}
.own button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: var(--live);
  color: #04200f;
  font-size: 13px;
  font-weight: 620;
  white-space: nowrap;
  transition: background 0.16s;
}
.own :deep(svg) {
  stroke-width: 2.6;
}
.strip .own {
  inset: auto 0 0;
  gap: 1px;
  height: var(--foot);
}
.strip .own button {
  flex: 1;
}
/* Las dos palabras, sin el dibujo. Si no caben, al revés. */
.strip .swap :deep(svg) {
  display: none;
}
@container (max-width: 150px) {
  .strip .swap :deep(svg) {
    display: block;
  }
  .strip .word {
    display: none;
  }
}
.strip .tag:has(~ .own) {
  bottom: calc(6px + var(--foot));
}
@container (max-width: 290px) {
  .strip .rest {
    display: none;
  }
}
.big .own {
  top: 7px;
  right: 8px;
  height: 25px;
}
.big .own button {
  padding: 0 8px 0 11px;
  border-radius: 99px;
}
.big .own .swap {
  padding: 0 11px 0 8px;
}
.headed :is(.grow, .dots) {
  top: calc(12px + var(--head));
}
.own button:focus-visible {
  outline-color: var(--ink);
  outline-offset: -4px;
}
@media (hover: hover) {
  .own button:hover {
    background: #6bf0aa;
  }
}
</style>
