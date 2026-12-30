<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from 'vue'
import { call, say } from '../lib/call'
import { copy, reveal } from '../lib/desk'
import { notify } from '../lib/notice'
import { asText, clock, reading } from '../lib/recap'
import Icon from './Icon.vue'

/** El resumen de una llamada. */
const box = useTemplateRef('box')
watch(reading, async now => {
  await nextTick()
  if (now && !box.value?.open) box.value?.showModal()
  if (!now) box.value?.close()
})
async function take() {
  const it = reading.value!
  await copy(asText(it.call, it, !it.title))
  notify('Copiado')
  reading.value = null
}
function send() {
  const it = reading.value!
  if (!say(asText(it.call, it).trim().slice(0, 4000))) return
  notify('Está en el chat')
  reading.value = null
}
</script>

<template>
  <dialog ref="box" class="recap sq" aria-label="Resumen de la llamada" @close="reading = null" @click.self="reading = null">
    <template v-if="reading">
      <header>
        <div>
          <h2>{{ reading.title || 'Notas' }}</h2>
          <p>{{ reading.call }}</p>
        </div>
        <button aria-label="Cerrar" @click="reading = null"><Icon name="close" :size="18" /></button>
      </header>
      <div class="body" tabindex="0">
        <p v-if="reading.why" class="why">{{ reading.why }}</p>
        <ul v-if="reading.points.length">
          <li v-for="point in reading.points" :key="point">{{ point }}</li>
        </ul>
        <template v-if="reading.tasks.length">
          <h3>Pendiente</h3>
          <ul class="tasks">
            <li v-for="task in reading.tasks" :key="task">{{ task }}</li>
          </ul>
        </template>
        <details :open="!reading.title">
          <summary>Lo que se ha dicho</summary>
          <p v-for="(line, i) in reading.lines" :key="i"><b>{{ line.who }}</b><time>{{ clock(line.at) }}</time><br />{{ line.text }}</p>
        </details>
      </div>
      <footer>
        <button class="btn main sq" @click="take">Copiar</button>
        <button v-if="call.phase === 'in' && reading.title" class="btn sq" @click="send">Mandar al chat</button>
        <button class="btn sq" @click="reveal(reading.path)">Ver en Finder</button>
      </footer>
      <small>Lo ha hecho tu Mac, sin mandar nada fuera. Puede equivocarse.</small>
    </template>
  </dialog>
</template>

<style scoped>
.recap {
  width: min(520px, calc(100vw - 24px));
  max-height: min(680px, calc(100dvh - 40px));
  margin: auto;
  padding: 0;
  border: 0;
  border-radius: calc(26px * var(--round));
  background: var(--s1);
  color: var(--ink);
  outline: 0;
}
.recap[open] {
  display: flex;
  flex-direction: column;
  animation: rise 0.35s var(--spring);
}
.recap::backdrop {
  background: rgb(0 0 0 / 0.6);
}
@keyframes rise {
  from {
    opacity: 0;
    translate: 0 14px;
  }
}
header {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 22px 16px 14px 24px;
}
header div {
  flex: 1;
  min-width: 0;
}
h2 {
  font-size: 21px;
  letter-spacing: -0.02em;
  text-wrap: balance;
}
header p {
  margin-top: 3px;
  font-size: 13.5px;
  color: var(--ink3);
}
header button {
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  color: var(--ink2);
}
.body {
  flex: 0 1 auto;
  min-height: 0;
  padding: 0 24px 18px;
  overflow-y: auto;
  overscroll-behavior: contain;
  line-height: 1.45;
  outline: 0;
}
ul {
  display: grid;
  gap: 9px;
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  position: relative;
  padding-left: 18px;
  text-wrap: pretty;
}
li::before {
  content: '';
  position: absolute;
  top: 0.55em;
  left: 2px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ink3);
}
.tasks li::before {
  background: var(--live);
}
h3 {
  margin: 20px 0 10px;
  font-size: 15px;
}
h3:first-child {
  margin-top: 0;
}
.why {
  margin-bottom: 14px;
  color: var(--ink2);
}
details {
  margin-top: 20px;
  border-top: 1px solid var(--line);
}
summary {
  padding: 13px 0;
  font-size: 15px;
  color: var(--ink2);
  cursor: pointer;
}
details p {
  margin-bottom: 12px;
  color: var(--ink2);
  user-select: text;
}
details b {
  color: var(--ink);
  font-weight: 600;
}
time {
  margin-left: 8px;
  font-size: 13px;
  color: var(--ink3);
  font-variant-numeric: tabular-nums;
}
footer {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 14px 20px 0;
  border-top: 1px solid var(--line);
}
footer .btn {
  flex: 1;
  min-height: 44px;
  padding: 0 14px;
  white-space: nowrap;
}
small {
  padding: 11px 24px 17px;
  font-size: 12.5px;
  text-align: center;
  color: var(--ink3);
}
@media (hover: hover) {
  header button:hover {
    background: var(--s3);
  }
}
</style>
