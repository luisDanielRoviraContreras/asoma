<script lang="ts">
import { ref } from 'vue'
/** Lo que se estaba escribiendo no se pierde al cerrar el chat. */
const draft = ref('')
const emojis =
  '😀 😂 😅 😊 😍 😎 🤔 😴 😮 😢 😭 😡 🥳 🤯 😬 🙃 👍 👎 👏 🙌 🙏 💪 👋 ✌️ 👌 🤝 🤞 👀 💯 ❤️ 🔥 ✨ 🎉 ✅ ❌ ⚠️ ❓ 💡 📎 ⏰ ☕️ 🍕 🎧 🎤 💻 🚀 🐶 🌙'.split(' ')
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, useTemplateRef, watch } from 'vue'
import { attach, detach, lightly, ready, sendReady, type Ready } from '../lib/files'
import { say, typing } from '../lib/call'
import { phone } from '../lib/media'
import { extension, middle, weight } from '../lib/text'
import Icon from './Icon.vue'
import Pop from './Pop.vue'
import Switch from './Switch.vue'

/** Teléfono tumbado con el teclado abierto: en los pocos píxeles que quedan, una sola línea. */
const { slim } = defineProps<{ slim: boolean }>()

const box = useTemplateRef('box')
const smiling = ref(false)

function fit() {
  const el = box.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, slim ? 30 : 132)}px`
}
watch(draft, now => {
  if (now.trim()) typing()
  void nextTick(fit)
})
watch(() => slim, fit, { flush: 'post' })
onMounted(() => {
  fit()
  if (!phone) box.value?.focus()
})

/** Vídeos que pueden pesar mucho menos. */
const heavy = computed(() => ready.value.filter(r => r.light && !r.go))
const light = computed({
  get: () => heavy.value.length > 0 && heavy.value.every(r => r.part !== null),
  set: on => heavy.value.forEach(r => lightly(r, on)),
})
const saves = computed(() => {
  const sum = (of: (r: Ready) => number) => weight(heavy.value.reduce((n, r) => n + of(r), 0))
  return `De ${sum(r => r.file.size)} a unos ${sum(r => r.light)}, en 1080p`
})

const sending = ref(false)
/** Queda algo por salir que no esté ya en marcha. */
const some = computed(() => ready.value.some(r => !r.go))
/** Primero los archivos, y debajo lo que se diga de ellos. */
async function send() {
  if (sending.value || !(draft.value.trim() || some.value)) return
  sending.value = true
  const sent = (await sendReady()) && (!draft.value.trim() || say(draft.value))
  sending.value = false
  if (!sent) return
  draft.value = ''
  smiling.value = false
  box.value?.focus()
}
const input = useTemplateRef('input')
function choose() {
  void attach(input.value?.files ?? [])
  // Para poder elegir el mismo otra vez.
  if (input.value) input.value.value = ''
}
/** Una captura recién hecha se pega y ya está. */
function paste(e: ClipboardEvent) {
  const files = e.clipboardData?.files
  if (!files?.length) return
  e.preventDefault()
  void attach(files)
}
// Se acaban de elegir: a escribir algo o a mandarlos con Intro.
watch(ready, (now, was) => now.length > was.length && !phone && box.value?.focus())
function enter(e: KeyboardEvent) {
  // En el teléfono, Intro baja de línea y se manda con el botón. Con teclados japoneses y chinos, confirma la palabra.
  if (e.shiftKey || e.isComposing || phone) return
  e.preventDefault()
  void send()
}

function smile() {
  smiling.value = !smiling.value
  box.value?.focus()
}
/** Donde esté el cursor. */
function put(emoji: string) {
  const el = box.value
  if (!el) return
  el.setRangeText(emoji, el.selectionStart, el.selectionEnd, 'end')
  draft.value = el.value
}
</script>

<template>
  <!-- Los botones no se llevan el foco: el teclado del teléfono sigue abierto al mandar. -->
  <form class="write sq" :class="{ slim }" @submit.prevent="send" @paste="paste">
    <ul v-if="ready.length && !slim" class="ready">
      <li v-for="({ file, url, part, go }, i) in ready" :key="i" class="sq" :class="{ photo: url }">
        <img v-if="url" :src="url" alt="" />
        <template v-else>
          <b>{{ extension(file.name) || 'Archivo' }}</b>
          <span>{{ go && part !== null ? 'Sale al acabar' : middle(file.name, 16) }}</span>
          <i v-if="part !== null" class="part" role="progressbar" aria-label="Aligerando" :aria-valuenow="Math.round(part * 100)" :style="{ '--part': part }" />
        </template>
        <button type="button" :aria-label="`Quitar ${file.name}`" @click="detach(i)"><Icon name="close" :size="11" /></button>
      </li>
    </ul>
    <div v-if="heavy.length && !slim" class="light"><Switch v-model="light" label="Enviar ligero" :note="saves" /></div>
    <button type="button" class="tool clip" aria-label="Mandar fotos o archivos" @mousedown.prevent @click="input?.click()"><Icon name="clip" :size="20" /></button>
    <input ref="input" type="file" multiple hidden @change="choose" />
    <textarea
      ref="box"
      v-model="draft"
      rows="1"
      maxlength="4000"
      aria-label="Mensaje"
      :placeholder="ready.length ? 'Añade un mensaje' : 'Escribe un mensaje'"
      enterkeyhint="enter"
      @keydown.enter="enter"
    />
    <div v-if="!phone" class="smile" @mousedown.prevent>
      <button type="button" class="tool" aria-label="Emojis" aria-haspopup="dialog" :aria-expanded="smiling" @click="smile"><Icon name="emoji" :size="21" /></button>
      <Pop v-if="smiling" label="Emojis" fit @close="smiling = false">
        <div class="emojis">
          <button v-for="e in emojis" :key="e" type="button" @click="put(e)">{{ e }}</button>
        </div>
      </Pop>
    </div>
    <button class="send sq" aria-label="Enviar" :disabled="sending || !(draft.trim() || some)" @mousedown.prevent><Icon name="send" :size="19" /></button>
  </form>
</template>

<style scoped>
.write {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 2px;
  flex: none;
  margin: 0 10px 10px;
  padding: 5px;
  border-radius: calc(19px * var(--round));
  background: var(--s2);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.05);
  transition: box-shadow 0.16s;
}
.write:focus-within {
  box-shadow: inset 0 0 0 1.5px rgb(255 255 255 / 0.36);
}
textarea {
  flex: 1;
  display: block;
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
/* Lo que saldrá con el mensaje. */
.ready {
  display: flex;
  gap: 7px;
  width: 100%;
  padding: 3px 3px 5px;
  overflow-x: auto;
  scrollbar-width: none;
}
.ready li {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  flex: none;
  width: 92px;
  height: 64px;
  padding: 8px 9px;
  border-radius: calc(13px * var(--round));
  background: var(--s3);
  font-size: 11.5px;
  line-height: 1.25;
  overflow: hidden;
  animation: put 0.3s var(--spring);
}
.ready .photo {
  width: 64px;
  padding: 0;
}
.ready img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.ready b {
  font-weight: 640;
  letter-spacing: 0.02em;
}
.ready span {
  color: var(--ink2);
  overflow-wrap: anywhere;
}
.ready button {
  position: absolute;
  top: 5px;
  right: 5px;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: rgb(0 0 0 / 0.6);
  color: #fff;
}
/* El dedo necesita más sitio que la vista. */
.ready button::after {
  content: '';
  position: absolute;
  inset: -8px;
}
.part {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 3px;
  background: var(--live);
  transform: scaleX(var(--part));
  transform-origin: left;
  transition: transform 0.4s linear;
}
.light {
  width: 100%;
  padding: 2px 8px 6px;
  font-size: 14px;
}
@keyframes put {
  from {
    opacity: 0;
    scale: 0.85;
  }
}
.slim {
  margin-bottom: 0;
  padding-block: 0;
}
.slim textarea {
  padding-block: 4px;
}
.slim .send {
  height: 30px;
}
/* Con menos de 16 px, el iPhone hace zoom al escribir. */
@media (hover: none) {
  textarea {
    font-size: 16px;
  }
}
.tool,
.send {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: calc(14px * var(--round));
  color: var(--ink3);
}
.tool {
  width: 36px;
  transition: color 0.16s;
}
.tool[aria-expanded='true'] {
  color: var(--ink);
}
.send {
  transition:
    background 0.18s,
    color 0.18s,
    scale 0.4s var(--spring);
}
.send:disabled {
  scale: 0.86;
}
.send:not(:disabled) {
  background: var(--ink);
  color: var(--bg);
}
.send:active:not(:disabled) {
  scale: 0.92;
}
.emojis {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
}
.emojis button {
  height: 36px;
  border-radius: 11px;
  font-size: 21px;
  line-height: 1;
  transition:
    background 0.12s,
    scale 0.25s var(--spring);
}
@media (hover: hover) {
  .tool:hover {
    color: var(--ink);
  }
  .send:hover:not(:disabled) {
    background: #dedee2;
  }
  .emojis button:hover {
    background: var(--s3);
    scale: 1.14;
  }
}
</style>
