<script setup lang="ts">
import { ref } from 'vue'
import { call, expel, setVolume, type Other } from '../lib/call'
import { team } from '../lib/team'
import { canTurnDown } from '../lib/media'
import Face from './Face.vue'
import Icon from './Icon.vue'
import Loud from './Loud.vue'

/** Lo que puedo hacer con otra persona: oírla más o menos y, si la llamada es mía, sacarla. */
const { who } = defineProps<{ who: Other }>()
const emit = defineEmits<{ done: [] }>()

/** Al primer toque pregunta. */
const sure = ref(false)
function out() {
  if (!sure.value) return void (sure.value = true)
  // Con la sala abierta volvería con un clic. La llamada sigue.
  team.room = false
  expel(who.id)
  emit('done')
}
</script>

<template>
  <h2><Face :name="who.name" :photo="who.photo" />{{ who.name }}</h2>
  <template v-if="canTurnDown">
    <Loud label="Su voz" :model-value="who.voiceVolume" @update:model-value="setVolume(who, 'voiceVolume', $event)" />
    <Loud v-if="who.media.screen" label="El sonido de su pantalla" :model-value="who.soundVolume" @update:model-value="setVolume(who, 'soundVolume', $event)" />
  </template>
  <div v-if="call.goal?.hostKey" class="end">
    <button class="out sq" :class="{ sure }" @click="out"><Icon name="out" :size="20" />{{ sure ? `Sí, sacar a ${who.name}` : 'Sacar de la llamada' }}</button>
    <p v-if="sure">Para volver tendrá que pedirte permiso.</p>
  </div>
</template>

<style scoped>
h2 {
  --face: 32px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px 8px;
  font-size: 16px;
  letter-spacing: -0.015em;
  overflow-wrap: anywhere;
}
.end {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--line);
}
.out {
  display: flex;
  align-items: center;
  gap: 11px;
  width: 100%;
  min-height: 44px;
  padding: 6px 13px;
  border-radius: calc(13px * var(--round));
  text-align: left;
  color: #ff8078;
  transition: background 0.14s;
}
.sure {
  background: var(--stop);
  color: #1c0402;
  font-weight: 560;
}
p {
  padding: 8px 12px 4px;
  font-size: 13px;
  color: var(--ink3);
}
@media (hover: hover) {
  .out:not(.sure):hover {
    background: rgb(255 255 255 / 0.07);
  }
  .sure:hover {
    background: #ff7a72;
  }
}
</style>
