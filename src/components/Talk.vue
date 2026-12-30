<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue'
import { mac, open, reveal } from '../lib/desk'
import { closeTalk, giveUp, leave, moving, packing, talk, writeTo, type Letter } from '../lib/letters'
import { moodText } from '../lib/mates'
import { notify } from '../lib/notice'
import { callMate, mate, team } from '../lib/team'
import { extension, left, middle, onlyEmoji, pieces, weight } from '../lib/text'
import Icon from './Icon.vue'
import Mate from './Mate.vue'

/** El chat con un compañero. Sigue ahí al cerrar la app, y no hace falta que esté conectado. */
const who = computed(() => mate(talk.id))
const day = new Intl.DateTimeFormat('es', { weekday: 'long', day: 'numeric', month: 'long' })
const clock = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit' })
const PAUSE = 15 * 60_000
const lines = computed(() =>
  talk.lines.map((line, i, all) => {
    const before = all[i - 1]
    const other = !before || day.format(before.at) !== day.format(line.at)
    const paused = other || line.at - before.at > PAUSE
    return { line, day: other ? (day.format(line.at) === day.format(Date.now()) ? 'Hoy' : day.format(line.at)) : '', hour: clock.format(line.at), paused, first: paused || before.mine !== line.mine }
  }),
)
/** El último mío dice si ha llegado: los de antes, si este sí, también. */
const last = computed(() => talk.lines.findLast(l => l.mine))
const state = (l: Letter) => (l.there ? 'Entregado' : who.value?.mood === 'off' ? 'Le llegará cuando se conecte' : 'Enviando…')
const packs = computed(() => [...packing].filter(([, p]) => p.to === talk.id))

function about(l: Letter) {
  const { size } = l.file!
  const now = moving.get(l.id)
  if (now) return `${Math.floor(now.part * 100)} % de ${weight(size)}${left(size * (1 - now.part), now.speed, ', faltan ')}`
  if (l.taken) return l.mine ? `${weight(size)} · Lo tiene` : 'Guardado en Descargas'
  return `${weight(size)} · ${who.value?.mood === 'off' ? (l.mine ? 'Esperando' : 'Llegará cuando se conecte') : 'Preparando…'}`
}
const show = (l: Letter) => l.path && void reveal(l.path).catch(() => notify('Ya no está donde se guardó.'))

/* Escribir */

const text = ref('')
const box = useTemplateRef('box')
const input = useTemplateRef('input')
async function send() {
  const it = text.value.trim()
  if (!it) return
  text.value = ''
  await writeTo(talk.id, it).catch(e => ((text.value = it), notify(String(e), 5000)))
}
function enter(e: KeyboardEvent) {
  if (e.shiftKey || e.isComposing) return
  e.preventDefault()
  void send()
}
const choose = () => {
  void leave(talk.id, input.value?.files ?? [])
  if (input.value) input.value.value = ''
}
function drop(files?: FileList | null) {
  if (files?.length) void leave(talk.id, files)
}
function paste(e: ClipboardEvent) {
  if (!e.clipboardData?.files.length) return
  e.preventDefault()
  drop(e.clipboardData.files)
}
watch(text, async () => {
  await nextTick()
  if (!box.value) return
  box.value.style.height = 'auto'
  box.value.style.height = `${Math.min(box.value.scrollHeight, 132)}px`
})

/* Siempre al final */

const list = useTemplateRef('list')
const toEnd = () => list.value && (list.value.scrollTop = list.value.scrollHeight)
watch(
  () => [talk.id, talk.lines.length, packs.value.length],
  () => void nextTick(toEnd),
)
watch(
  () => talk.id,
  () => box.value?.focus(),
)
onMounted(() => (toEnd(), box.value?.focus()))
</script>

<template>
  <aside class="chat talk sq" :aria-label="`Chat con ${who?.name}`" @keydown.esc.stop="closeTalk()" @dragover.prevent.stop @drop.prevent.stop="drop($event.dataTransfer?.files)">
    <header v-if="who">
      <Mate :name="who.name" :photo="who.photo" :mood="who.mood" />
      <p>
        <b>{{ who.name }}</b>
        <span>{{ moodText(who, team.since) }}</span>
      </p>
      <button class="tool" :disabled="who.mood === 'off' || who.mood === 'busy'" :aria-label="`Llamar a ${who.name}`" title="Llamar" @click="callMate(who.id)"><Icon name="cam" :size="19" /></button>
      <button class="tool" aria-label="Cerrar chat" @click="closeTalk()"><Icon name="close" :size="18" /></button>
    </header>

    <ol ref="list" class="list" role="log">
      <li v-if="!lines.length && !packs.length" class="none">
        <h3>Escríbele cuando quieras</h3>
        <p>Si no está, le llega al conectarse. También los archivos. Solo se guarda en vuestros ordenadores.</p>
      </li>
      <template v-for="l in lines" :key="l.line.id + l.line.mine">
        <li v-if="l.day || l.paused" class="hour">{{ l.day ? `${l.day}, ${l.hour}` : l.hour }}</li>
        <li class="said" :class="{ mine: l.line.mine, first: l.first }" :title="l.hour">
          <component :is="l.line.path ? 'button' : 'div'" v-if="l.line.file" class="bubble doc sq" :aria-label="l.line.path ? `${mac ? 'Ver en Finder' : 'Ver en la carpeta'}: ${l.line.file.name}` : undefined" @click="show(l.line)">
            <span class="disc sq"
              ><b>{{ extension(l.line.file.name) || 'Archivo' }}</b></span
            >
            <span class="what">
              <b>{{ middle(l.line.file.name, 26) }}</b>
              <span>{{ about(l.line) }}</span>
            </span>
            <i v-if="moving.has(l.line.id)" class="part" :style="{ '--part': moving.get(l.line.id)!.part }" />
          </component>
          <p v-else-if="onlyEmoji(l.line.text)" class="big">{{ l.line.text }}</p>
          <p v-else class="bubble sq">
            <template v-for="(p, i) in pieces(l.line.text)" :key="i"
              ><a v-if="p.url" :href="p.t" @click.prevent="open(p.t)">{{ p.t }}</a
              ><template v-else>{{ p.t }}</template></template
            >
          </p>
        </li>
        <li v-if="l.line === last && !(l.line.file && l.line.there)" class="state">{{ state(l.line) }}</li>
      </template>
      <li v-for="[id, p] in packs" :key="id" class="said mine first">
        <div class="bubble doc sq">
          <span class="disc sq"
            ><b>{{ extension(p.name) || 'Archivo' }}</b></span
          >
          <span class="what"
            ><b>{{ middle(p.name, 26) }}</b
            ><span>Preparando, {{ Math.floor(p.part * 100) }} %</span></span
          >
          <button aria-label="Cancelar" @click="giveUp(id)"><Icon name="close" :size="14" /></button>
          <i class="part" :style="{ '--part': p.part }" />
        </div>
      </li>
    </ol>

    <form class="write sq" @submit.prevent="send" @paste="paste">
      <button type="button" class="tool" aria-label="Dejarle archivos" title="Dejarle archivos" @click="input?.click()"><Icon name="clip" :size="20" /></button>
      <input ref="input" type="file" multiple hidden @change="choose" />
      <textarea ref="box" v-model="text" rows="1" maxlength="4000" aria-label="Mensaje" :placeholder="`Escribe a ${who?.name ?? ''}`" @keydown.enter="enter" />
      <button class="send sq" aria-label="Enviar" :disabled="!text.trim()"><Icon name="send" :size="19" /></button>
    </form>
  </aside>
</template>

<style scoped>
.talk {
  --big: calc(18px * var(--round));
  --face: 34px;
  --behind: var(--s1);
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
  gap: 11px;
  flex: none;
  height: 62px;
  padding: 0 11px 0 16px;
}
header p {
  flex: 1;
  display: grid;
  min-width: 0;
  line-height: 1.3;
}
header p > * {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
header b {
  font-weight: 620;
}
header span {
  font-size: 13px;
  color: var(--ink3);
}
.tool {
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 40px;
  border-radius: calc(14px * var(--round));
  color: var(--ink3);
  transition: color 0.16s;
}
.tool:disabled {
  opacity: 0.35;
}
.list {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 12px 12px 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  mask-image: linear-gradient(transparent, #000 18px);
}
.list::after {
  content: '';
  flex: none;
  height: 14px;
}
.list > :first-child {
  margin-top: auto;
}
.none {
  margin: auto 0;
  padding: 0 16px;
  text-align: center;
}
h3 {
  font-size: 16px;
  font-weight: 600;
}
.none p {
  margin-top: 5px;
  font-size: 14px;
  color: var(--ink3);
  text-wrap: balance;
}
.hour,
.state {
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  color: var(--ink3);
}
.hour {
  padding-top: 16px;
  text-align: center;
}
.state {
  padding: 5px 4px 0;
  text-align: right;
}
.said {
  display: flex;
  margin-top: 3px;
}
.said.first {
  margin-top: 10px;
}
.said.mine {
  justify-content: flex-end;
}
.bubble {
  max-width: 86%;
  padding: 9px 13px;
  border-radius: var(--big);
  background: #27272c;
  line-height: 1.4;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  text-align: left;
}
.mine .bubble {
  background: var(--ink);
  color: var(--bg);
}
.said p {
  user-select: text;
  -webkit-user-select: text;
}
.said a {
  color: inherit;
  text-underline-offset: 2px;
}
.big {
  font-size: 44px;
  line-height: 1.2;
}
.doc {
  position: relative;
  display: flex;
  align-items: center;
  gap: 11px;
  width: 262px;
  max-width: 100%;
  padding: 9px 14px 9px 9px;
  overflow: hidden;
}
.disc {
  display: grid;
  place-items: center;
  flex: none;
  width: 42px;
  height: 42px;
  border-radius: calc(12px * var(--round));
  background: rgb(127 127 135 / 0.2);
  font-size: 11.5px;
}
.what {
  flex: 1;
  display: grid;
  min-width: 0;
  line-height: 1.32;
}
.what b {
  font-weight: 600;
}
.what span {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  opacity: 0.6;
}
.doc > button {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: 50%;
}
.part {
  position: absolute;
  inset: auto 0 0;
  height: 3px;
  background: var(--live);
  transform: scaleX(var(--part));
  transform-origin: left;
  transition: transform 0.4s linear;
}
.write {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  flex: none;
  margin: 0 10px 10px;
  padding: 5px;
  border-radius: calc(19px * var(--round));
  background: var(--s2);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.05);
}
.write:focus-within {
  box-shadow: inset 0 0 0 1.5px rgb(255 255 255 / 0.36);
}
textarea {
  flex: 1;
  min-width: 0;
  padding: 9px 6px 9px 4px;
  line-height: 22px;
  resize: none;
  outline: 0;
  scrollbar-width: none;
  user-select: text;
  -webkit-user-select: text;
}
textarea::placeholder {
  color: var(--ink3);
}
.send {
  display: grid;
  place-items: center;
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: calc(14px * var(--round));
  color: var(--ink3);
}
.send:not(:disabled) {
  background: var(--ink);
  color: var(--bg);
}
@media (hover: hover) {
  .tool:not(:disabled):hover {
    color: var(--ink);
  }
}
/* Ventana estrecha: por encima, como el chat de la llamada. */
@media (max-width: 699px), (max-height: 480px) {
  .talk {
    position: fixed;
    inset: 0;
    z-index: 25;
    border-radius: 0;
  }
  .talk header {
    /* Los botones de la ventana del Mac van en esa esquina. */
    height: 92px;
    padding-top: 30px;
  }
}
</style>
