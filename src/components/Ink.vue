<script setup lang="ts">
import { computed, onUnmounted, useTemplateRef, watch } from 'vue'
import { call } from '../lib/call'
import { ARROW, beat, colorOf, handsOn, move, paintInk, tidy, type Point } from '../lib/ink'

/** Lo que se señala y se dibuja sobre una pantalla compartida. Mide lo mismo que su imagen. */
const { screen, pen } = defineProps<{
  /** De quién es la pantalla. */
  screen: string
  /** Aquí dibujo yo. */
  pen?: boolean
}>()

const root = useTemplateRef('root')
const canvas = useTemplateRef('canvas')
const all = computed(() => (beat.value, handsOn(screen)))
const drawn = computed(() => all.value.some(h => h.lines.length))
const pointers = computed(() => all.value.filter(h => h.at && h.id !== call.me?.id))

/** Junto a la orilla, el nombre va hacia dentro: fuera de la imagen se cortaría. */
function aside([x, y]: Point) {
  const { clientWidth: w, clientHeight: h } = root.value ?? { clientWidth: 1000, clientHeight: 600 }
  return { back: (1 - x) * w < 146, up: (1 - y) * h < 42 }
}

/* Pintar: solo cuando hay algo nuevo o se está borrando */

let frame = 0
let wait = 0
/** En la ventanita, los tiempos son los suyos: los de la ventana principal se paran al esconderla. */
const view = () => root.value?.ownerDocument.defaultView ?? window
function wake() {
  frame ||= view().requestAnimationFrame(paint)
}
function paint() {
  frame = 0
  view().clearTimeout(wait)
  const el = canvas.value
  const next = tidy(screen, performance.now())
  if (!el) return
  const dense = view().devicePixelRatio
  const [w, h] = [Math.round(el.clientWidth * dense), Math.round(el.clientHeight * dense)]
  if (el.width !== w || el.height !== h) Object.assign(el, { width: w, height: h })
  const c = el.getContext('2d')!
  c.clearRect(0, 0, w, h)
  paintInk(c, screen, { x: 0, y: 0, w, h }, dense)
  if (next < Infinity) wait = view().setTimeout(wake, next)
  // Ya no queda nada: se quita el lienzo.
  else beat.value++
}
watch([beat, canvas], () => drawn.value && wake(), { flush: 'post' })
onUnmounted(() => {
  view().cancelAnimationFrame(frame)
  view().clearTimeout(wait)
})

/* Mi lápiz */

let down = false
function at(e: PointerEvent): Point {
  const box = root.value!.getBoundingClientRect()
  const inside = (n: number) => Math.max(0, Math.min(n, 1))
  return [inside((e.clientX - box.x) / box.width), inside((e.clientY - box.y) / box.height)]
}
function press(e: PointerEvent) {
  if (e.button) return
  root.value!.setPointerCapture(e.pointerId)
  down = true
  move(screen, at(e), true, true)
}
function go(e: PointerEvent) {
  // Entre un aviso y otro el ratón ha pasado por más sitios: con ellos la curva sale limpia.
  const steps = (down && e.getCoalescedEvents?.()) || []
  for (const step of steps.length ? steps : [e]) move(screen, at(step), down)
}
function lift(e: PointerEvent) {
  down = false
  // El dedo no se queda señalando.
  move(screen, e.pointerType === 'touch' ? null : at(e))
}
const away = () => !down && move(screen, null)
watch(
  () => pen,
  now => !now && ((down = false), move(screen, null)),
)

/** El cursor es la punta, de mi color. */
const cursor = computed(() => {
  if (!pen || !call.me) return undefined
  const dot = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="6" fill="${colorOf(call.me.id)}" stroke="#fff" stroke-width="2"/></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(dot)}") 10 10, crosshair`
})
</script>

<template>
  <div
    ref="root"
    class="ink"
    :class="{ pen }"
    :style="{ cursor }"
    v-on="pen ? { pointerdown: press, pointermove: go, pointerup: lift, pointercancel: lift, pointerleave: away } : {}"
  >
    <canvas v-if="drawn" ref="canvas" />
    <TransitionGroup name="hand">
      <span v-for="h in pointers" :key="h.id" class="hand" :class="aside(h.at!)" :style="{ left: `${h.at![0] * 100}%`, top: `${h.at![1] * 100}%`, '--color': h.color }">
        <svg viewBox="0 0 20 20" width="20" height="20"><path :d="ARROW" /></svg>
        <b>{{ h.name }}</b>
      </span>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.ink {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.pen {
  pointer-events: auto;
  touch-action: none;
}
canvas {
  width: 100%;
  height: 100%;
}
.hand {
  position: absolute;
  width: 0;
  height: 0;
  /* Llegan treinta sitios por segundo: entre uno y otro se desliza. */
  transition:
    left 0.07s linear,
    top 0.07s linear,
    opacity 0.2s;
  pointer-events: none;
}
.hand svg {
  position: absolute;
  top: -2px;
  left: -2px;
  fill: var(--color);
  stroke: #fff;
  stroke-width: 1.5;
  stroke-linejoin: round;
  filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.4));
}
.hand b {
  position: absolute;
  top: 15px;
  left: 13px;
  max-width: 130px;
  padding: 3px 9px;
  border-radius: 99px;
  background: var(--color);
  color: #111;
  font-size: 12.5px;
  font-weight: 640;
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: 0 1px 5px rgb(0 0 0 / 0.3);
}
.back b {
  right: 3px;
  left: auto;
}
.up b {
  top: auto;
  bottom: 5px;
}
.hand-enter-from,
.hand-leave-to {
  opacity: 0;
}
</style>
