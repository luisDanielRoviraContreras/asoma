<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { call } from '../lib/call'
import { desktop, mac, reveal } from '../lib/desk'
import { isPhoto, keep, stuff, viewing } from '../lib/files'
import { weight } from '../lib/text'
import Icon from './Icon.vue'

/** Una foto del chat, a toda la ventana. Con las flechas se pasa a las demás. */
const box = useTemplateRef('box')
const photos = computed(() => call.chat.filter(l => l.file && isPhoto(l.file) && stuff(l.file).url))
const at = computed(() => photos.value.findIndex(l => l.id === viewing.value?.id))
const file = computed(() => viewing.value?.file)
const it = computed(() => file.value && stuff(file.value))

watch(viewing, async now => {
  await nextTick()
  if (now && !box.value?.open) box.value?.showModal()
  if (!now) box.value?.close()
})
// Al terminar la llamada ya no está.
watch(at, now => now < 0 && (viewing.value = null))

function go(by: number) {
  const next = photos.value[at.value + by]
  if (next) viewing.value = next
}
</script>

<template>
  <dialog ref="box" class="look" :class="{ lights: desktop && mac }" aria-label="Foto" @close="viewing = null" @click.self="viewing = null" @keydown.left.stop="go(-1)" @keydown.right.stop="go(1)">
    <template v-if="viewing && file && it">
      <img :src="it.url" :alt="`Foto de ${viewing.name}`" draggable="false" @click="viewing = null" />
      <header>
        <p>
          <b>{{ viewing.name }}</b>
          <span>{{ file.name }} · {{ weight(file.size) }}</span>
        </p>
        <button v-if="it.path" class="btn sq" @click="reveal(it.path)"><Icon name="away" :size="18" />{{ mac ? 'Ver en Finder' : 'Ver en la carpeta' }}</button>
        <button v-else class="btn sq" @click="keep(file)"><Icon name="get" :size="18" />Guardar</button>
        <button class="btn sq shut" aria-label="Cerrar" @click="viewing = null"><Icon name="close" :size="18" /></button>
      </header>
      <button v-if="at > 0" class="btn go back" aria-label="Foto anterior" @click="go(-1)"><Icon name="up" :size="20" /></button>
      <button v-if="at < photos.length - 1" class="btn go" aria-label="Foto siguiente" @click="go(1)"><Icon name="up" :size="20" /></button>
    </template>
  </dialog>
</template>

<style scoped>
.look {
  width: 100vw;
  height: 100dvh;
  max-width: none;
  max-height: none;
  border: 0;
  padding: 72px max(16px, env(safe-area-inset-right)) max(20px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  background: rgb(7 7 8 / 0.97);
  color: var(--ink);
  outline: 0;
}
.look[open] {
  display: grid;
  place-items: center;
  animation: fade 0.2s;
}
.look::backdrop {
  background: none;
}
@keyframes fade {
  from {
    opacity: 0;
  }
}
img {
  max-width: 100%;
  max-height: calc(100dvh - 92px - env(safe-area-inset-bottom));
  border-radius: calc(10px * var(--round));
  animation: grow 0.35s var(--spring);
}
@keyframes grow {
  from {
    scale: 0.96;
  }
}
header {
  position: absolute;
  top: env(safe-area-inset-top);
  right: env(safe-area-inset-right);
  left: env(safe-area-inset-left);
  display: flex;
  align-items: center;
  gap: 8px;
  height: 72px;
  padding: 0 14px 0 20px;
}
p {
  flex: 1;
  display: grid;
  min-width: 0;
  line-height: 1.35;
}
/* En la app del Mac, ahí están los botones de la ventana. */
.lights p {
  padding-left: 70px;
}
b {
  font-weight: 600;
}
p span {
  font-size: 13px;
  color: var(--ink2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.btn {
  min-height: 42px;
  padding: 0 16px;
  border-radius: calc(13px * var(--round));
}
.shut {
  width: 42px;
  padding: 0;
}
.go {
  position: absolute;
  top: calc(50% + 14px);
  right: 14px;
  width: 44px;
  padding: 0;
  border-radius: 50%;
  background: rgb(33 33 37 / 0.8);
}
.go :deep(svg) {
  rotate: 90deg;
}
.back {
  right: auto;
  left: 14px;
}
.back :deep(svg) {
  rotate: -90deg;
}
@media (hover: hover) {
  .btn:hover {
    background: var(--s3);
  }
}
</style>
