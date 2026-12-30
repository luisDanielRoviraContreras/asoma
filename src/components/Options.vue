<script setup lang="ts">
import { computed, watch } from 'vue'
import { canHear, desktop, MUTE_KEY, muteKeyTaken, openPermissions } from '../lib/desk'
import { call } from '../lib/call'
import { canMini } from '../lib/mini'
import { inUse, media, pickCam, pickMic, reopen, retuneScreen, share, type Kind } from '../lib/media'
import { canPhone, pickPhone } from '../lib/phone'
import { prefs } from '../lib/prefs'
import { play } from '../lib/sounds'
import Icon from './Icon.vue'
import Pick from './Pick.vue'
import Switch from './Switch.vue'
import Voice from './Voice.vue'

/** Las opciones de cada botón, junto a su botón. En el teléfono, todas seguidas. */
const { show } = defineProps<{ show: ('mic' | 'cam' | 'screen')[] }>()
const emit = defineEmits<{ close: [] }>()

/** «Default - Micrófono (05ac:8514)» se queda en «Micrófono». */
const tidy = (label: string) => label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '')
function list(devices: MediaDeviceInfo[], word: string) {
  return devices.map((d, i) => {
    const label = tidy(d.label) || `${word} ${i + 1}`
    return d.deviceId === 'default' ? { id: d.deviceId, title: 'El del sistema', note: label.replace(/^.*? - /, '') } : { id: d.deviceId, title: label }
  })
}

const mics = computed(() => list(media.mics, 'Micrófono'))
const cams = computed(() => list(media.cams, 'Cámara'))
const speakers = computed(() => {
  const all = list(media.speakers, 'Altavoz')
  return all.length && !all.some(s => s.id === 'default') ? [{ id: '', title: 'El del sistema' }, ...all] : all
})
const speaker = computed(() => prefs.speaker || (speakers.value.some(s => s.id === 'default') ? 'default' : ''))

const qualities = [
  { id: '720', title: '720p', note: 'Para conexiones lentas' },
  { id: '1080', title: '1080p', note: 'Full HD. Lo recomendado' },
  { id: 'max', title: 'Máxima', note: 'Hasta 4K, si tu cámara puede' },
] as const
const sizes = [
  { id: 'max', title: 'Máxima', note: 'Hasta 4K, si la conexión da' },
  { id: '1080', title: '1080p', note: 'Full HD' },
  { id: '720', title: '720p', note: 'HD, para conexiones lentas' },
] as const
/** Cómo sale ahora mi pantalla. Si a alguien le cabe menos, la suya. */
const now = computed(() => {
  const all = media.screen ? call.others.flatMap(o => o.numbers?.sent ?? []) : []
  const least = all.sort((a, b) => a.w * a.h - b.w * b.h)[0]
  return least && `Ahora, a ${Math.min(least.w, least.h)}p`
})
const screens = [
  { id: 'text', title: 'Texto nítido', note: 'Documentos, código, diseño' },
  { id: 'motion', title: 'Movimiento fluido', note: 'Vídeos y juegos, a 60 fps' },
] as const

const troubles = {
  denied: 'No hay permiso.',
  missing: 'No se encuentra ninguno conectado.',
  busy: 'Lo está usando otro programa.',
  unsupported: 'Este navegador no deja usarlo.',
}
const trouble = (kind: Kind) => troubles[media[kind === 'mic' ? 'micTrouble' : 'camTrouble'] as keyof typeof troubles]

watch(() => prefs.quality, () => media.cam && reopen('cam'))
watch(() => prefs.clean, () => media.mic && reopen('mic'))
watch(() => prefs.screen, () => void retuneScreen())
</script>

<template>
  <section v-if="show.includes('mic')">
    <h2>Micrófono</h2>
    <p v-if="trouble('mic')" class="trouble">
      {{ trouble('mic') }}
      <button v-if="desktop && media.micTrouble === 'denied'" @click="openPermissions('mic')">Abrir Ajustes</button>
    </p>
    <Pick v-if="mics.length" label="Micrófono" :options="mics" :chosen="inUse('mic') || 'default'" @pick="pickMic" />
    <p v-else class="none">Aparecerán aquí al activar el micrófono.</p>
    <div v-if="media.mic" class="pad"><Voice bar /></div>
    <div class="pad"><Switch v-model="prefs.clean" label="Quitar ruido de fondo" note="Teclado, perro, calle. Apágalo si vas a tocar música." /></div>
    <div v-if="desktop" class="pad">
      <Switch v-model="prefs.muteKey" label="Silenciarme desde cualquier app" :note="muteKeyTaken ? `Otra app ya usa ${MUTE_KEY}.` : `Con ${MUTE_KEY}, mientras dure la llamada.`" />
    </div>
  </section>
  <section v-if="show.includes('mic') && speakers.length">
    <h2>
      Altavoz
      <button class="test" @click="play('test', speaker === 'default' ? '' : speaker)">Probar</button>
    </h2>
    <Pick label="Altavoz" :options="speakers" :chosen="speaker" @pick="id => (prefs.speaker = id === 'default' ? '' : id)" />
  </section>
  <section v-if="show.includes('cam')">
    <h2>Cámara</h2>
    <p v-if="trouble('cam')" class="trouble">
      {{ trouble('cam') }}
      <button v-if="desktop && media.camTrouble === 'denied'" @click="openPermissions('cam')">Abrir Ajustes</button>
    </p>
    <Pick v-if="cams.length" label="Cámara" :options="cams" :chosen="inUse('cam')" @pick="pickCam" />
    <p v-else class="none">Aparecerán aquí al activar la cámara.</p>
    <div class="pad"><Switch v-model="prefs.mirror" label="Verme como en un espejo" /></div>
    <div v-if="canMini" class="pad"><Switch v-model="prefs.mini" label="Ventana pequeña con las caras" :note="desktop ? 'Sale sola al irte a otra app.' : 'Sale sola al irte a otra pestaña.'" /></div>
  </section>
  <section v-if="show.includes('cam')">
    <h2>Calidad que envío</h2>
    <Pick label="Calidad" :options="[...qualities]" :chosen="prefs.quality" @pick="id => (prefs.quality = id)" />
  </section>
  <section v-if="show.includes('screen')">
    <button v-if="media.screen" class="swap sq" @click="share"><Icon name="flip" :size="18" />Cambiar de ventana<kbd>⇧S</kbd></button>
    <button v-if="canPhone && !media.mobile" class="swap calm sq" @click="emit('close'), pickPhone()"><Icon name="mobile" :size="18" />Mostrar mi móvil</button>
    <h2>Calidad de la pantalla <span v-if="now">{{ now }}</span></h2>
    <Pick label="Calidad de la pantalla" :options="[...sizes]" :chosen="prefs.screenQuality" @pick="id => (prefs.screenQuality = id)" />
  </section>
  <section v-if="show.includes('screen')">
    <h2>Qué enseñas</h2>
    <Pick label="Pantalla" :options="[...screens]" :chosen="prefs.screen" @pick="id => (prefs.screen = id)" />
    <div v-if="canHear" class="pad"><Switch v-model="prefs.screenSound" label="Con el sonido del ordenador" note="Un vídeo, música… Las voces de la llamada no se repiten." /></div>
  </section>
</template>

<style scoped>
section + section {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--line);
}
h2 {
  display: flex;
  justify-content: space-between;
  padding: 9px 12px 5px;
  font-size: 13px;
  font-weight: 540;
  letter-spacing: 0;
  color: var(--ink3);
}
.swap {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 44px;
  padding: 0 12px;
  border-radius: calc(13px * var(--round));
  background: var(--live);
  color: #04200f;
  font-weight: 600;
  text-align: left;
}
.swap.calm {
  background: var(--s3);
  color: var(--ink);
}
.swap + .swap {
  margin-top: 6px;
}
.swap kbd {
  margin-left: auto;
  font: inherit;
  font-size: 13px;
  opacity: 0.7;
}
.pad {
  padding: 6px 12px;
}
.none,
.trouble {
  padding: 4px 12px 8px;
  font-size: 14px;
  color: var(--ink2);
}
.trouble {
  color: #ff8078;
}
.trouble button,
.test {
  font-weight: 560;
  color: var(--ink);
}
</style>
