<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { call, openChat, say } from '../lib/call'
import Face from './Face.vue'
import Icon from './Icon.vue'
import Said from './Said.vue'
import Write from './Write.vue'

const PAUSE = 5 * 60_000
const quick = ['👋', '¿Me oyes?', 'No te oigo', 'Un momento']
const clock = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit' })

/** Los seguidos de la misma persona van juntos. La hora, solo después de una pausa. */
const lines = computed(() => {
  const all = call.chat
  const paused = (i: number) => !all[i - 1] || all[i]!.at - all[i - 1]!.at > PAUSE
  return all.map((line, i) => {
    const next = all[i + 1]
    return {
      line,
      hour: clock.format(line.at),
      paused: paused(i),
      mine: call.mine.includes(line.from),
      // Por nombre: quien recarga la página vuelve con otro identificador.
      first: paused(i) || all[i - 1]!.name !== line.name,
      last: !next || next.name !== line.name || paused(i + 1),
    }
  })
})
const writers = computed(() => call.others.filter(o => o.typing && !o.away))
/** Con una sola persona al otro lado, no hace falta decir de quién es cada mensaje. */
const named = computed(() => new Set([...call.others.map(o => o.name), ...lines.value.filter(l => !l.mine).map(l => l.line.name)]).size > 1)
/** Los que ya estaban al abrir no se animan. */
const known = call.chat.at(-1)?.id ?? -1

/* Siempre al final, salvo si alguien ha subido a leer lo de antes */

const list = useTemplateRef('list')
const still = matchMedia('(prefers-reduced-motion: reduce)')
const up = ref(false)
const missed = ref(0)
let glide = 0
let settling = 0
let room = ''

const left = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight
const measure = (el: HTMLElement) => `${el.clientWidth}×${el.clientHeight}`

/** Con el desplazamiento suave del navegador, Safari se pasa de largo al cerrar después el teclado. */
function toEnd(smooth = false) {
  const el = list.value
  if (!el) return
  stay()
  if (!smooth || still.matches) return void (el.scrollTop = el.scrollHeight)
  let last = performance.now()
  const step = (now: number) => {
    const rest = left(el)
    glide = rest > 1 ? requestAnimationFrame(step) : 0
    el.scrollTop += Math.ceil(rest * (1 - Math.exp((last - now) / 70)))
    last = now
  }
  glide = requestAnimationFrame(step)
}
function stay() {
  cancelAnimationFrame(glide)
  clearTimeout(settling)
  glide = settling = 0
}
function scrolled() {
  if (!list.value) return
  if (left(list.value) < 60) {
    up.value = false
    missed.value = 0
  } else if (!glide && !settling && room === measure(list.value)) up.value = true
}
watch(
  () => call.chat.length,
  async (now, was) => {
    if (up.value && !lines.value.at(-1)?.mine) return void (missed.value += now - was)
    await nextTick()
    toEnd(true)
  },
)
watch(writers, async () => {
  if (up.value) return
  await nextTick()
  toEnd(true)
})
// Al girar el teléfono, abrirse el teclado o crecer el campo, la lista se mueve sola: no es que alguien haya subido.
const eye = new ResizeObserver(() => {
  if (list.value) room = measure(list.value)
  if (up.value) return
  toEnd()
  settling = window.setTimeout(toEnd, 400)
})
onMounted(() => {
  toEnd()
  if (list.value) eye.observe(list.value)
})
onUnmounted(() => {
  eye.disconnect()
  stay()
})

/* Al abrir el teclado, el iPhone encoge la parte que se ve y además la desplaza. El chat la sigue. */

const view = window.visualViewport
const spot = shallowRef({})
const keys = ref(false)
const slim = ref(false)
function follow() {
  if (!view || view.scale > 1.01) return
  spot.value = { '--top': `${view.offsetTop}px`, '--view': `${view.height}px` }
  keys.value = document.documentElement.clientHeight - view.height > 150
  slim.value = keys.value && view.height < 200
}
onMounted(() => {
  follow()
  for (const change of ['resize', 'scroll']) view?.addEventListener(change, follow)
})
onUnmounted(() => {
  for (const change of ['resize', 'scroll']) view?.removeEventListener(change, follow)
})

/* En el teléfono es una hoja: se cierra tirando de ella hacia abajo */

const sheet = matchMedia('(max-width: 699px)')
const pulled = ref<number | null>(null)
let from = 0
function grab(e: PointerEvent) {
  if (!sheet.matches || e.button || (e.target as Element).closest('button')) return
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  from = e.clientY
  pulled.value = 0
}
function pull(e: PointerEvent) {
  if (pulled.value !== null) pulled.value = Math.max(0, e.clientY - from)
}
function drop() {
  if ((pulled.value ?? 0) > 80) return openChat(false)
  pulled.value = null
}
</script>

<template>
  <aside
    class="chat sq"
    :class="{ keys, slim, pulled: pulled !== null }"
    aria-label="Chat"
    :style="[spot, pulled !== null && { translate: `0 ${pulled}px` }]"
    @keydown.esc.stop="openChat(false)"
  >
    <header @pointerdown="grab" @pointermove="pull" @pointerup="drop" @pointercancel="drop">
      <h2>Chat</h2>
      <Face v-for="o in call.others" :key="o.id" :name="o.name" :photo="o.photo" />
      <button class="close" aria-label="Cerrar chat" @click="openChat(false)"><Icon name="close" :size="18" /></button>
    </header>

    <div class="body">
      <ol ref="list" class="list" role="log" @scroll.passive="scrolled" @wheel.passive="stay" @touchmove.passive="stay">
        <li v-if="!lines.length && !writers.length" class="none">
          <span class="disc sq"><Icon name="chat" :size="24" /></span>
          <h3>Aún no hay mensajes</h3>
          <p>Solo los ve quien esté en la llamada. Al terminar, se borran.</p>
          <div v-if="call.others.length" class="quick">
            <button v-for="q in quick" :key="q" @click="say(q)">{{ q }}</button>
          </div>
        </li>
        <template v-for="l in lines" :key="l.line.id">
          <li v-if="l.paused" class="hour">{{ l.hour }}</li>
          <Said v-bind="l" :named :fresh="l.line.id > known" />
        </template>
        <li v-for="o in writers" :key="o.id" class="typing" role="img" :aria-label="`${o.name} está escribiendo`">
          <Face :name="o.name" :photo="o.photo" />
          <span class="dots sq"><i /><i /><i /></span>
        </li>
      </ol>
      <Transition name="more">
        <button v-if="up" class="more float" aria-label="Ir al último mensaje" @click="toEnd(true)">
          <Icon name="down" :size="17" />
          <span v-if="missed">{{ missed === 1 ? '1 mensaje nuevo' : `${missed} mensajes nuevos` }}</span>
        </button>
      </Transition>
    </div>

    <Write :slim />
  </aside>
</template>

<style scoped>
.chat {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-radius: calc(24px * var(--round));
  background: var(--s1);
  overflow: hidden;
}
header {
  display: flex;
  align-items: center;
  flex: none;
  height: 56px;
  padding: 0 11px 0 20px;
}
h2 {
  flex: 1;
  font-size: 17px;
}
header :deep(.face) {
  --face: 28px;
}
/* La segunda pisa un poco a la primera, con un corte del color del fondo. */
header :deep(.face + .face) {
  margin-left: -6px;
  box-shadow: 0 0 0 2.5px var(--s1);
}
.close {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  margin-left: 8px;
  border-radius: 50%;
  color: var(--ink3);
  transition:
    background 0.16s,
    color 0.16s;
}
@media (hover: hover) {
  .close:hover {
    background: var(--s3);
    color: var(--ink);
  }
}

.body {
  position: relative;
  flex: 1;
  display: grid;
  grid-template-rows: minmax(0, 1fr);
  min-height: 0;
}
.list {
  display: flex;
  flex-direction: column;
  padding: 12px 12px 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  /* Lo que se va por arriba se desvanece. */
  mask-image: linear-gradient(transparent, #000 18px);
}
/* El hueco del final. Como `padding`, Safari no lo cuenta al desplazarse. */
.list::after {
  content: '';
  flex: none;
  height: 14px;
}
/* Los primeros mensajes, abajo: cerca de donde se escribe. */
.list > :first-child {
  margin-top: auto;
}
.hour {
  padding: 14px 0 0;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  color: var(--ink3);
  text-align: center;
}

.none {
  display: grid;
  justify-items: center;
  margin: auto 0;
  padding: 0 12px;
  text-align: center;
}
.disc {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  margin-bottom: 14px;
  border-radius: calc(18px * var(--round));
  background: var(--s2);
}
h3 {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.015em;
}
.none p {
  max-width: 30ch;
  margin-top: 4px;
  font-size: 14px;
  color: var(--ink3);
  text-wrap: balance;
}
.quick {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 7px;
  max-width: 250px;
  margin-top: 18px;
}
.quick button {
  height: 38px;
  padding: 0 15px;
  border-radius: 99px;
  background: var(--s2);
  font-size: 14.5px;
  font-weight: 540;
  transition:
    background 0.16s,
    scale 0.2s var(--ease);
}
.quick button:active {
  scale: 0.95;
}
@media (hover: hover) {
  .quick button:hover {
    background: var(--s3);
  }
}

.typing {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  margin-top: 14px;
  animation: up 0.35s var(--spring);
}
.typing :deep(.face) {
  --face: 28px;
}
.dots {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 39px;
  padding: 0 14px;
  border-radius: calc(18px * var(--round));
  border-bottom-left-radius: calc(8px * var(--round));
  background: #27272c;
}
i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ink);
  opacity: 0.45;
  animation: wave 1.2s ease-in-out infinite;
}
i:nth-child(2) {
  animation-delay: 0.15s;
}
i:nth-child(3) {
  animation-delay: 0.3s;
}
@keyframes wave {
  0%,
  60%,
  100% {
    opacity: 0.45;
  }
  30% {
    opacity: 1;
    transform: translateY(-4px);
  }
}
@keyframes up {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
}

.more {
  position: absolute;
  bottom: 10px;
  left: 50%;
  translate: -50%;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  min-width: 34px;
  padding: 0 8.5px;
  border-radius: 99px;
  font-size: 13.5px;
  font-weight: 560;
  white-space: nowrap;
}
.more span {
  padding-right: 5px;
}
.more-enter-active,
.more-leave-active {
  transition:
    opacity 0.16s,
    transform 0.3s var(--spring);
}
.more-enter-from,
.more-leave-to {
  opacity: 0;
  transform: translateY(12px) scale(0.9);
}

/* Tableta con el teclado abierto: en su columna, pero solo en lo que se ve. */
.keys {
  position: fixed;
  top: var(--top);
  right: var(--edge);
  z-index: 25;
  width: var(--chat);
  height: var(--view);
}
.slim {
  justify-content: center;
}
.slim header {
  display: none;
}
/* Teléfono tumbado: a la derecha, de arriba abajo. */
@media (max-height: 480px) {
  .chat {
    position: fixed;
    top: var(--top, 0);
    right: 0;
    z-index: 25;
    width: calc(var(--chat) + env(safe-area-inset-right));
    min-height: 30px;
    height: var(--view, 100dvh);
    padding-right: env(safe-area-inset-right);
    border-radius: 0;
  }
}
/* Teléfono: una hoja que deja ver el vídeo. Con el teclado abierto coge lo que queda. */
@media (max-width: 699px) {
  .chat {
    --tall: min(var(--view, 100dvh), var(--sheet));
    position: fixed;
    top: calc(var(--top, 0px) + var(--view, 100dvh) - var(--tall));
    right: 0;
    left: 0;
    z-index: 25;
    width: auto;
    height: var(--tall);
    padding: 0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
    border-radius: calc(26px * var(--round)) calc(26px * var(--round)) 0 0;
    transition: translate 0.3s var(--ease);
  }
  .chat.keys {
    padding-bottom: 0;
  }
  /* Lo que asoma detrás de la barra del navegador, entre la hoja y el teclado. */
  :global(body:has(.chat.keys)) {
    background: var(--s1);
  }
  .chat.pulled {
    transition: none;
  }
  header {
    height: 62px;
    padding-top: 8px;
    touch-action: none;
  }
  header::before {
    content: '';
    position: absolute;
    top: 7px;
    left: calc(50% - 18px);
    width: 36px;
    height: 4.5px;
    border-radius: 9px;
    background: rgb(255 255 255 / 0.2);
  }
}
</style>
