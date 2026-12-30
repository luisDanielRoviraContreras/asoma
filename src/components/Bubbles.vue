<script setup lang="ts">
import { invoke } from '@tauri-apps/api/core'
import { nextTick, onMounted, ref, shallowRef } from 'vue'
import { getView, moodText, type Mate as Friend, type News } from '../lib/mates'
import Mate from './Mate.vue'

/**
 * Lo que se ve en la ventana de las burbujas, que va aparte de la principal: así siguen ahí con la otra cerrada. Aquí se
 * pintan y se pulsan; moverlas y llevarlas a su lado lo hace la app (`bubbles.rs`).
 */
const friends = shallowRef<Friend[]>([])
let since = Date.now()
/** Quien está llamando. */
const ringing = ref('')
/** Cogidas con el ratón. */
const held = ref(false)
const left = ref(false)

onMounted(async () => {
  const { listen } = await import('@tauri-apps/api/event')
  await listen<News>('team', ({ payload: n }) => {
    if (n.t === 'view') {
      friends.value = n.view.friends
      since = Date.now()
      if (named.value && !held.value) void name(named.value)
    } else if (n.t === 'ring') ringing.value = n.id
    else if (n.t === 'cancel' && ringing.value === n.id) ringing.value = ''
  })
  // Contestado o rechazado: deja de moverse.
  await listen('ring-over', () => (ringing.value = ''))
  friends.value = (await getView()).friends
  left.value = await invoke<boolean>('bubbles_left')
})

/* Arrastrar */

let from: { x: number; y: number; at: { x: number; y: number } } | null = null
/** Lo último ha sido arrastrarlas: ese clic no cuenta. */
let moved = false
let asking = false
function down(e: PointerEvent) {
  if (e.button) return
  from = { x: e.screenX, y: e.screenY, at: { x: e.clientX, y: e.clientY } }
  moved = false
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
}
async function move(e: PointerEvent) {
  if (!from) return
  if (!held.value) {
    if (Math.hypot(e.screenX - from.x, e.screenY - from.y) < 5) return
    held.value = moved = true
    named.value = ''
    await invoke('bubbles_grab', from.at)
  }
  // De una en una: la app mira dónde está el ratón cuando le llega.
  if (asking) return
  asking = true
  await invoke('bubbles_drag')
  asking = false
}
async function up() {
  from = null
  if (!held.value) return
  held.value = false
  left.value = await invoke<boolean>('bubbles_drop')
}

/* La etiqueta con su nombre, en otra ventana al lado: así esta no tapa nada más que las caras */

const named = ref('')
let tag: Window | null = null
let watching = 0
async function name(id: string) {
  const friend = friends.value.find(f => f.id === id)
  const face = document.getElementById(id)
  if (!friend || !face || held.value) return
  named.value = id
  if (!tag) {
    tag = window.open('about:blank', 'ficha', 'popup,width=200,height=60')
    if (!tag) return
    tag.document.head.append(...[...document.querySelectorAll('link[rel="stylesheet"], style')].map(s => tag!.document.importNode(s, true)))
    tag.document.documentElement.className = 'clear'
    tag.document.body.innerHTML = '<div class="named"><b></b><span></span></div>'
    await new Promise(done => setTimeout(done, 120))
  }
  const card = tag.document.querySelector<HTMLElement>('.named')!
  card.children[0].textContent = friend.name
  card.children[1].textContent = ringing.value === id ? 'Te está llamando' : friend.unread ? `${friend.unread} sin leer` : moodText(friend, since)
  await nextTick()
  if (named.value !== id) return
  const box = face.getBoundingClientRect()
  await invoke('bubbles_tag', { size: [Math.ceil(card.offsetWidth) + 24, Math.ceil(card.offsetHeight) + 24], middle: box.top + box.height / 2 })
  clearTimeout(watching)
  // Si el sistema no avisa de que el ratón se ha ido, tampoco se queda ahí.
  watching = window.setTimeout(unname, 6000)
}
function unname() {
  clearTimeout(watching)
  named.value = ''
  void invoke('bubbles_tag', { size: null, middle: 0 })
}

const ring = (id: string) => !moved && void invoke('team_call', { id })
</script>

<template>
  <ul class="bubbles" :class="{ held, left }" @pointermove="move" @pointerup="up" @pointercancel="up" @pointerleave="unname">
    <li v-for="f in friends" :key="f.id">
      <button
        :id="f.id"
        :class="{ ringing: ringing === f.id }"
        :aria-label="`${f.name}, ${moodText(f, since)}. Doble clic para ${f.room ? 'entrar' : 'llamar'}`"
        @pointerdown="down"
        @pointerenter="name(f.id)"
        @click="!moved && (f.unread ? invoke('team_talk', { id: f.id }) : name(f.id))"
        @dblclick="ring(f.id)"
        @keydown.enter.prevent="ring(f.id)"
        @contextmenu.prevent="invoke('bubbles_menu', { id: f.id })"
      >
        <Mate :name="f.name" :photo="f.photo" :mood="f.mood" :unread="f.unread" :room="!!f.room" />
      </button>
    </li>
  </ul>
</template>

<style scoped>
/* Los mismos números que `bubbles.rs`: 64 por cada una y 12 alrededor. */
.bubbles {
  --face: 52px;
  --behind: #000;
  height: 100dvh;
  padding: 6px 0;
  overflow: hidden auto;
  scrollbar-width: none;
}
li {
  display: grid;
  place-items: center;
  height: 64px;
}
button {
  position: relative;
  border-radius: 50%;
  outline-offset: 3px;
  transition: scale 0.35s var(--spring);
  touch-action: none;
}
/* Planas. Solo una línea fina, para que lo negro se vea sobre un fondo negro. */
button :deep(.face) {
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.16);
}
button:hover {
  scale: 1.07;
}
.held button {
  scale: 0.93;
}
.ringing {
  animation: ring 1.1s ease-in-out infinite;
}
.ringing::before {
  content: '';
  position: absolute;
  inset: -5px;
  border-radius: 50%;
  border: 3px solid var(--live);
}
@keyframes ring {
  10%,
  30%,
  50% {
    rotate: -9deg;
  }
  20%,
  40%,
  60% {
    rotate: 9deg;
  }
  70% {
    rotate: 0deg;
  }
}
</style>

<!-- Fuera de esta página, y por eso sin ámbito: la transparencia y la etiqueta de la otra ventana. -->
<style>
.clear,
.clear body {
  background: transparent !important;
}
.clear body {
  cursor: default;
}
.named {
  position: absolute;
  top: 12px;
  left: 12px;
  width: max-content;
  max-width: 240px;
  padding: 8px 13px 9px;
  border-radius: 14px;
  background: #000;
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.16);
  line-height: 1.3;
}
.named b,
.named span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.named b {
  font-weight: 620;
}
.named span {
  font-size: 13px;
  color: var(--ink2);
}
</style>
