<script setup lang="ts">
import { onUnmounted, useTemplateRef, watch } from 'vue'
import { call } from '../lib/call'
import { prefs } from '../lib/prefs'

/** El sonido de una persona o de su pantalla. Va aparte de la imagen: no se corta al mover nada. */
const p = defineProps<{ stream: MediaStream | null; volume: number }>()
const el = useTemplateRef('el')

async function start() {
  const a = el.value
  if (!a) return
  if (a.srcObject !== p.stream) a.srcObject = p.stream
  if (!p.stream) return
  try {
    await a.play()
  } catch (e) {
    if (e instanceof DOMException && e.name === 'NotAllowedError') call.muted = true
  }
}

watch([() => p.stream, el], () => void start(), { flush: 'post', immediate: true })
// En el mismo toque de la persona: si no, Safari no lo cuenta como permiso.
watch(() => call.muted, muted => !muted && void start(), { flush: 'sync' })
watch([() => prefs.speaker, el], () => void el.value?.setSinkId?.(prefs.speaker).catch(() => {}), { flush: 'post', immediate: true })
// Al cuadrado: el oído no nota la mitad hasta que casi no queda nada.
watch([() => p.volume, el], () => el.value && (el.value.volume = p.volume ** 2), { flush: 'post', immediate: true })
onUnmounted(() => el.value && (el.value.srcObject = null))
</script>

<template>
  <audio ref="el" autoplay />
</template>
