<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue'
import { call } from '../lib/call'
import { check, closeCheck, hearMe, runCheck } from '../lib/check'
import { inUse, media, pickMic } from '../lib/media'
import Icon from './Icon.vue'
import Voice from './Voice.vue'

/** Probar el micro y la conexión: un botón, y dice si se te oye y si tu conexión aguanta. */
const box = useTemplateRef('box')
const calling = computed(() => call.phase === 'in')
watch(
  () => check.open,
  open => (open ? box.value?.showModal() : box.value?.close()),
)
// Al entrar en una llamada ya no se está probando.
watch(calling, now => now && closeCheck())
const icons = { good: 'ok', poor: 'warn', bad: 'warn' } as const
const mics = computed(() => media.mics.filter(d => d.label))
</script>

<template>
  <dialog ref="box" class="ask check sq" @close="closeCheck">
    <h2>{{ check.step === 'listening' ? 'Di algo ahora…' : calling ? 'Probar el micro' : 'Probar antes de entrar' }}</h2>
    <p>{{ calling ? 'Te grabo cuatro segundos y te lo pongo. Quien está en la llamada también te oye.' : 'Te grabo cuatro segundos, te lo pongo y mido tu conexión. La grabación no sale de aquí.' }}</p>
    <div class="row">
      <Icon name="mic" :size="20" />
      <div>
        <b>Micro</b>
        <Voice v-if="check.step === 'listening' || !check.mic" bar />
        <span v-else :class="check.mic.how" role="status">{{ check.mic.text }}</span>
      </div>
      <button v-if="check.voice" class="hear sq" :aria-label="check.playing ? 'Parar' : 'Oírme'" @click="hearMe"><Icon :name="check.playing ? 'pause' : 'play'" :size="18" /></button>
      <Icon v-else-if="check.mic" :name="icons[check.mic.how]" :size="20" :class="check.mic.how" />
    </div>
    <label v-if="check.mic && check.mic.how !== 'good' && mics.length > 1" class="other">
      <span>Otro micro</span>
      <select class="field sq" :value="inUse('mic')" @change="pickMic(($event.target as HTMLSelectElement).value)">
        <option v-for="m in mics" :key="m.deviceId" :value="m.deviceId">{{ m.label }}</option>
      </select>
    </label>
    <div v-if="!calling" class="row">
      <Icon name="link" :size="20" />
      <div>
        <b>Conexión</b>
        <span v-if="check.step === 'measuring'">Midiendo…</span>
        <span v-else-if="check.net" :class="check.net.how" role="status">{{ check.net.text }}</span>
        <span v-else>Sin medir</span>
      </div>
      <span v-if="check.step === 'measuring'" class="spin" />
      <Icon v-else-if="check.net" :name="icons[check.net.how]" :size="20" :class="check.net.how" />
    </div>
    <div class="do">
      <button class="btn main sq" :disabled="!!check.step" @click="runCheck(!calling)">{{ check.step ? 'Probando…' : check.mic ? 'Probar otra vez' : 'Empezar' }}</button>
      <button class="btn bare" @click="closeCheck">Cerrar</button>
    </div>
    <small v-if="!calling">Para medir se mandan datos inventados a Cloudflare, el mismo que da el link.</small>
  </dialog>
</template>

<style scoped>
.row {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-height: 64px;
  padding: 10px 14px;
  border-radius: calc(16px * var(--round));
  background: var(--s2);
}
.row + .row,
.other + .row {
  margin-top: 8px;
}
.row > div {
  display: grid;
  gap: 5px;
}
b {
  font-weight: 600;
}
.row span:not(.spin, .bar) {
  font-size: 14px;
  line-height: 1.35;
  color: var(--ink2);
}
svg.good {
  color: var(--live);
}
svg.poor {
  color: #ffa62b;
}
svg.bad {
  color: #ff8078;
}
.hear {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: calc(13px * var(--round));
  background: var(--s3);
}
.other {
  display: grid;
  gap: 6px;
  margin-top: 10px;
  font-size: 14px;
  color: var(--ink2);
}
.do {
  margin-top: 18px;
}
small {
  display: block;
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.4;
  text-align: center;
  color: var(--ink3);
  text-wrap: balance;
}
</style>
