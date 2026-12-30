<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue'
import Bar from './components/Bar.vue'
import Check from './components/Check.vue'
import Calling from './components/Calling.vue'
import Chat from './components/Chat.vue'
import Ear from './components/Ear.vue'
import Face from './components/Face.vue'
import Icon from './components/Icon.vue'
import Knock from './components/Knock.vue'
import Lend from './components/Lend.vue'
import Look from './components/Look.vue'
import Mini from './components/Mini.vue'
import Pass from './components/Pass.vue'
import Recap from './components/Recap.vue'
import Stage from './components/Stage.vue'
import Talk from './components/Talk.vue'
import Top from './components/Top.vue'
import Trips from './components/Trips.vue'
import { call, enter, freeSeats, leave, openChat, visit, wasInside } from './lib/call'
import { beforeClosing, closeWindow, desktop, frame, isFull, link, listenToLink, onMuteKey, onFrame, setMuteKey, toggleFull } from './lib/desk'
import { drop, over } from './lib/files'
import { asking, guest } from './lib/hand'
import { pen } from './lib/ink'
import { talk } from './lib/letters'
import { showing } from './lib/phone'
import Mobile from './components/Mobile.vue'
import { canShare, media, share, toggleCam, toggleMic, unshare, wakeIfKnown, warmUp } from './lib/media'
import { mini } from './lib/mini'
import { dismiss, notice, notify } from './lib/notice'
import { hasName, prefs } from './lib/prefs'
import { stopNotes } from './lib/recap'
import { stopRecording } from './lib/record'
import { play } from './lib/sounds'
import { incoming, outgoing, startTeam, stays, tuck } from './lib/team'
import { listed } from './lib/text'
import './lib/care'

/* Al abrir: la app empieza en su inicio; el navegador, en la llamada de su dirección */
onMounted(async () => {
  warmUp()
  void listenToLink()
  void onFrame(unshare, share)
  // Al recargar la página se deja de compartir sin que nadie quite el marco.
  frame(null)
  const room = location.pathname.match(/^\/r\/([a-z-]+)$/i)?.[1]
  if (room) visit({ server: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`, room, link: `${location.origin}/r/${room}` })
  const tucked = await startTeam(quit).catch(() => false)
  const before = wasInside(room)
  if (before && hasName()) {
    if (!room) visit(before)
    return enter(before)
  }
  // Abierta sola al encender el ordenador: sin ventana, tampoco cámara.
  if (!tucked) await wakeIfKnown()
})

/* Atajos */
addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return
  if (e.target instanceof HTMLElement && e.target.closest('input, textarea')) return
  if (document.querySelector('dialog[open]')) return
  const inside = call.phase === 'in'
  const run = {
    KeyM: () => toggleMic(),
    KeyV: () => toggleCam(),
    KeyS: () => inside && canShare && (media.screen && !e.shiftKey ? unshare() : share()),
    KeyC: () => inside && openChat(),
    KeyD: () => inside && (pen.value = !pen.value),
    Escape: () => (pen.value = false),
    KeyF: () => inside && toggleFull(),
  }[e.code]
  if (!run) return
  e.preventDefault()
  void run()
})

/* Desde otra app, silenciarse suena: no se está mirando la llamada para comprobarlo */
if (desktop) {
  void onMuteKey(async () => {
    await toggleMic()
    void play(media.micOn ? 'unmute' : 'mute')
  })
  watch(
    () => call.phase === 'in' && prefs.muteKey,
    on => void setMuteKey(on),
  )
}

/* En pantalla completa, y con el teléfono tumbado, la imagen lo llena todo y los controles se apartan solos */
const full = ref(false)
const low = matchMedia('(max-height: 480px)')
const lying = ref(low.matches)
low.addEventListener('change', () => (lying.value = low.matches))
const filled = computed(() => full.value || (lying.value && call.phase === 'in' && call.others.length > 0))
/** Nadie ha tocado nada en un rato. Sin ratón cuenta siempre: los botones de encima de cada imagen salen al tocar. */
const idle = ref(false)
const finger = matchMedia('(hover: none)')
let timer = 0
const check = async () => (full.value = await isFull())
addEventListener('resize', () => void check())
document.addEventListener('fullscreenchange', () => void check())
function stir() {
  idle.value = false
  clearTimeout(timer)
  if (call.phase !== 'in' || !(filled.value || finger.matches)) return
  timer = window.setTimeout(() => (idle.value = !document.querySelector('[aria-expanded="true"]')), filled.value ? 2600 : 4000)
}
for (const event of ['pointermove', 'keydown']) addEventListener(event, stir)
addEventListener(
  'pointerdown',
  e => {
    // Con los controles escondidos, el primer toque solo los enseña: si no, se podría colgar sin querer.
    if (idle.value && e.pointerType === 'touch' && !(e.target as Element).closest('.notes')) {
      const all = filled.value
      const ignore = (click: Event) => {
        if (!all && !(click.target as Element).closest('.big :is(.grow, .dots)')) return
        click.stopPropagation()
        click.preventDefault()
      }
      addEventListener('click', ignore, { capture: true, once: true })
      setTimeout(() => removeEventListener('click', ignore, true), 500)
    }
    stir()
  },
  true,
)
watch([filled, () => call.phase], stir)
/* Al cerrarse el teclado, el iPhone a veces deja la página un poco desplazada */
const view = window.visualViewport
view?.addEventListener('resize', () => view.scale < 1.01 && document.documentElement.clientHeight - view.height < 150 && scrollTo(0, 0))
/* Si el navegador no dejaba sonar, le vale cualquier toque */
addEventListener('click', () => (call.muted = false), true)

/* La pantalla no se apaga durante la llamada */
let awake: WakeLockSentinel | undefined
async function keepAwake() {
  if (call.phase === 'in' && document.visibilityState === 'visible') awake ??= await navigator.wakeLock?.request('screen').catch(() => undefined)
  else {
    await awake?.release()
    awake = undefined
  }
  awake?.addEventListener('release', () => (awake = undefined), { once: true })
}
watch(() => call.phase, keepAwake)
document.addEventListener('visibilitychange', () => void keepAwake())

/* Título de la pestaña */
watch(
  () => {
    const names = call.others.map(o => o.name).join(', ')
    const door = call.phase === 'out' && call.door?.host && `${call.door.state === 'waiting' ? 'Esperando a' : 'Llamada de'} ${call.door.host}`
    return `${call.unread ? `(${call.unread}) ` : ''}${names || door || 'Asoma'}`
  },
  title => (document.title = title),
)

/* Cerrar la app corta la llamada a todos: mejor preguntar */
const closing = useTemplateRef('closing')
/** Salir del todo. Con compañeros, cerrar la ventana solo la esconde. */
let quitting = false
const talking = () => call.phase === 'in' && call.others.length > 0
void beforeClosing(() => {
  quitting = false
  if (!talking() && !stays()) return false
  void (talking() ? closing.value?.showModal() : hide())
  return true
})
async function hide() {
  if (call.phase !== 'out') leave()
  await tuck()
}
function quit() {
  quitting = true
  if (talking()) closing.value?.showModal()
  else void closeWindow()
}
/** El botón de un aviso. Primero se quita: al pulsarlo puede salir otro. */
function act() {
  const run = notice.value?.action?.run
  dismiss()
  run?.()
}

async function closeAnyway() {
  leave()
  const soon = (ms: number) => new Promise(r => setTimeout(r, ms))
  // Que dé tiempo a despedirse y a guardar el final de la grabación.
  await Promise.all([soon(200), Promise.race([Promise.all([stopRecording(), stopNotes()]), soon(4000)])])
  closing.value?.close()
  await (stays() && !quitting ? tuck() : closeWindow())
}

/* Lo que se suelte en cualquier parte de la ventana se prepara para mandarlo por el chat */
let leaving = 0
const land = () => (clearTimeout(leaving), (over.value = false))
addEventListener('dragover', e => {
  if (!e.dataTransfer?.types.includes('Files')) return
  // Sin esto, el navegador abriría el archivo encima de la llamada.
  e.preventDefault()
  if (call.phase !== 'in') return void (e.dataTransfer.dropEffect = 'none')
  over.value = true
  // No todos avisan de que se ha salido de la ventana: deja de llegar esto y ya está.
  clearTimeout(leaving)
  leaving = window.setTimeout(land, 500)
})
addEventListener('drop', e => {
  if (!e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  land()
  if (call.phase === 'in') drop(e.dataTransfer)
})

/* Sin el menú de «Recargar» del navegador dentro de la app */
if (desktop) addEventListener('contextmenu', e => !(e.target as Element).closest('input, textarea, .chat') && e.preventDefault())

/* Se avisa una vez, y solo si aún cabe alguien: con la llamada llena, el link ya no hace falta */
watch(
  () => call.phase === 'in' && !!call.goal?.hostKey && link.value.state === 'failed' && call.others.length > 0 && freeSeats() > 0,
  lost => lost && notify('El link se ha caído. La llamada sigue, y pronto habrá otro.', 6000),
)
</script>

<template>
  <div class="app" :class="{ full: filled, idle, chatting: call.chatOpen || talk.id }">
    <Top :full />
    <div class="middle">
      <div class="view">
        <Stage :bare="filled" />
        <div class="notes">
          <TransitionGroup name="drop"><Knock v-for="k in call.knocks" :key="k.id" :who="k" /></TransitionGroup>
          <Transition name="drop"><Lend v-if="asking || guest" :key="asking ? 'ask' : 'on'" /></Transition>
          <Transition name="drop"><Mobile v-if="showing.step && showing.step !== 'live'" /></Transition>
          <Trips />
          <Transition name="drop"><Calling v-if="incoming || outgoing" /></Transition>
          <Transition name="drop"><Pass v-if="call.passing && !call.knocks.length && !outgoing" /></Transition>
          <div class="says" role="status">
            <button v-if="call.muted && call.phase === 'in'" class="note loud">
              <Icon name="speaker" :size="18" />
              Toca para oír la llamada
            </button>
            <Transition name="drop">
              <div v-if="notice" :key="`${notice.who}${notice.text}`" class="note float" :class="{ said: notice.said, from: notice.who }">
                <Face v-if="notice.who" :name="notice.who" />
                <p>
                  <b v-if="notice.who">{{ notice.who }}</b> {{ notice.text }}
                </p>
                <button v-if="notice.action" @click="act">{{ notice.action.label }}</button>
              </div>
            </Transition>
          </div>
        </div>
      </div>
      <Transition name="chat"><Talk v-if="talk.id" /><Chat v-else-if="call.chatOpen" /></Transition>
    </div>
    <Bar />

    <template v-for="o in call.others" :key="o.id">
      <Ear :stream="o.voice" :volume="o.voiceVolume" />
      <Ear :stream="o.sound" :volume="o.soundVolume" />
    </template>

    <Mini v-if="mini" :win="mini" />
    <Look />
    <Check />
    <Recap v-if="desktop" />
    <Transition name="over">
      <div v-if="over" class="over">
        <div class="float sq">
          <Icon name="clip" :size="30" />
          <b>Suéltalo para mandarlo</b>
          <span>{{ call.others.length ? `Va directo a ${listed(call.others.map(o => o.name))}` : 'Le llegará a quien entre' }}</span>
        </div>
      </div>
    </Transition>

    <dialog ref="closing" class="ask sq">
      <h2>¿Terminar la llamada?</h2>
      <p>Tu ordenador es el servidor. Si cierras la app, se corta para todos.</p>
      <div class="do">
        <button class="btn sq" autofocus @click="closing?.close()">Seguir en la llamada</button>
        <button class="btn stop sq" @click="closeAnyway">Terminar y cerrar</button>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.app {
  /* Lo ancho que es el chat a un lado, y lo alto que es en el teléfono, donde sale por debajo. */
  --chat: clamp(300px, 30vw, 360px);
  --sheet: max(62dvh, 380px);
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  height: 100dvh;
  padding: 0 max(var(--edge), env(safe-area-inset-right)) 0 max(var(--edge), env(safe-area-inset-left));
}
.middle {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-height: 0;
}
.view {
  position: relative;
  display: grid;
  min-width: 0;
  min-height: 0;
}
@media (min-width: 700px) {
  .chatting .middle {
    grid-template-columns: minmax(0, 1fr) var(--chat);
    gap: 10px;
  }
  .full.chatting > .bar {
    right: var(--chat);
  }
}
@media (max-width: 699px) {
  .chatting > .bar {
    display: none;
  }
}
@media (max-width: 699px) and (min-height: 481px) {
  .chatting .view {
    margin-bottom: calc(var(--sheet) + var(--edge));
  }
}
.chat-enter-active {
  transition:
    opacity 0.24s,
    transform 0.44s var(--ease);
}
.chat-leave-active {
  transition:
    opacity 0.14s,
    transform 0.24s var(--ease);
}
.chat-enter-from,
.chat-leave-to {
  opacity: 0;
  transform: translateX(28px);
}
@media (min-width: 700px) and (min-height: 481px) {
  /* Al irse, la imagen ya ocupa su columna. */
  .chat-leave-active {
    position: absolute;
    inset: 0 0 0 auto;
    width: var(--chat);
  }
}
@media (max-width: 699px) {
  .chat-enter-from,
  .chat-leave-to {
    opacity: 1;
    transform: translateY(100%);
  }
}

/* La imagen ocupa todo y los controles flotan encima */
.full {
  padding: 0 env(safe-area-inset-right) 0 env(safe-area-inset-left);
  grid-template-rows: minmax(0, 1fr);
}
.full > .top,
.full > .bar {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 10;
  transition:
    opacity 0.3s,
    transform 0.4s var(--ease);
}
.full > .top {
  top: 0;
  padding: 0 calc(12px + env(safe-area-inset-right)) 0 calc(12px + env(safe-area-inset-left));
  background: linear-gradient(rgb(0 0 0 / 0.5), transparent);
}
.full > .top :deep(.chip) {
  background: rgb(0 0 0 / 0.42);
  color: var(--ink);
}
.full > :has([aria-expanded='true']) {
  z-index: 11;
}
.full > .bar {
  bottom: 0;
  pointer-events: none;
}
.full > .bar > :deep(*) {
  pointer-events: auto;
}
.full.idle {
  cursor: none;
}
/* No del todo a cero: si un toque hace aparecer algo invisible, Safari se lo queda y no llega a pulsarse nada. */
.full.idle > .top,
.full.idle > .bar,
.full.idle :deep(.tile:not(.headed) .pen:not([aria-pressed='true'])),
.app.idle :deep(.tile.big :is(.grow, .dots)) {
  opacity: 0.001;
}
.full.idle > .top {
  transform: translateY(-10px);
}
.full.idle > .bar {
  transform: translateY(14px);
}

/* Lo que avisa baja desde arriba, encima de la imagen, y no le quita sitio. */
.notes,
.says {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}
.notes {
  position: absolute;
  inset: 12px 12px auto;
  z-index: 9;
  pointer-events: none;
}
.full .notes {
  top: calc(56px + env(safe-area-inset-top));
}
.says {
  max-width: 100%;
}
.notes > :deep(.pass),
.notes > :deep(.knock),
.note {
  pointer-events: auto;
}
.note {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: min(460px, 100%);
  min-height: 44px;
  padding: 8px 16px;
  border-radius: 22px;
  font-size: 14px;
}
.note :deep(.face) {
  --face: 28px;
}
.from {
  padding-left: 8px;
}
.note p {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.note b {
  font-weight: 620;
}
.note button {
  flex: none;
  min-height: 32px;
  margin: -4px -8px -4px 2px;
  padding: 0 12px;
  border-radius: 99px;
  background: rgb(255 255 255 / 0.13);
  font-weight: 560;
  transition: background 0.16s;
}
.note button:hover {
  background: rgb(255 255 255 / 0.22);
}
/* Un mensaje: quién, y debajo lo que dice. */
.said {
  gap: 12px;
  padding: 11px 18px 11px 12px;
  border-radius: 24px;
  line-height: 1.35;
}
.said :deep(.face) {
  --face: 38px;
}
.said b {
  display: block;
  font-size: 13px;
  color: var(--ink2);
}
.said button {
  min-height: 36px;
  background: var(--ink);
  color: var(--bg);
}
.said button:hover {
  background: #dedee2;
}
.loud {
  background: var(--ink);
  color: var(--bg);
  font-weight: 560;
}

.over {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: grid;
  place-items: center;
  background: rgb(7 7 8 / 0.7);
  pointer-events: none;
}
.over > div {
  display: grid;
  justify-items: center;
  padding: 26px 34px;
  border-radius: calc(28px * var(--round));
}
.over b {
  margin-top: 12px;
  font-size: 18px;
  font-weight: 620;
  letter-spacing: -0.02em;
}
.over span {
  color: var(--ink2);
}
.over-enter-active,
.over-leave-active {
  transition: opacity 0.16s;
}
.over-enter-active > div {
  transition: transform 0.4s var(--spring);
}
.over-enter-from,
.over-leave-to {
  opacity: 0;
}
.over-enter-from > div {
  transform: scale(0.92);
}

.drop-enter-active {
  transition:
    opacity 0.24s,
    filter 0.3s,
    transform 0.55s var(--spring);
}
.drop-leave-active {
  position: absolute;
  top: 0;
  transition:
    opacity 0.16s,
    transform 0.2s;
}
.drop-enter-from {
  opacity: 0;
  filter: blur(5px);
  transform: translateY(-22px) scale(0.95);
}
.drop-leave-to {
  opacity: 0;
  transform: translateY(-8px) scale(0.98);
}
</style>
