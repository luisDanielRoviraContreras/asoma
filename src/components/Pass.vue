<script setup lang="ts">
import { computed, onUnmounted } from 'vue'
import { call } from '../lib/call'
import { phone } from '../lib/media'
import { useInvite } from '../lib/share'
import { canOpenRoom, team } from '../lib/team'
import Switch from './Switch.vue'
import Icon from './Icon.vue'

/** El link de esta llamada, en un aviso que se cierra al copiarlo o con la X. Vuelve con «Invitar». */
const { url, brief, failed, spare, free, done, pass } = useInvite()

const title = computed(() => {
  if (failed.value) return 'No sale el link'
  if (!url.value) return 'Preparando el link…'
  return call.goal?.hostKey || call.others.length ? 'Pasa este link' : 'Aún no hay nadie más'
})

let timer = 0
const close = () => (call.passing = false)
async function send() {
  if (!(await pass())) return
  clearTimeout(timer)
  timer = window.setTimeout(close, phone ? 300 : 1900)
}
onUnmounted(() => clearTimeout(timer))
</script>

<template>
  <section class="pass float sq" :aria-label="title">
    <span class="disc sq">
      <span v-if="!url && !failed" class="spin" />
      <Icon v-else :name="failed ? 'warn' : 'link'" :size="20" />
    </span>
    <div class="what">
      <h2>{{ title }}<small v-if="url">{{ free }}</small></h2>
      <p :class="{ url, failed }">{{ url ? brief : failed ? `${failed}. Sigo probando.` : 'Tarda unos segundos' }}</p>
    </div>
    <button v-if="!failed" class="btn main sq" :disabled="!url" @click="send">
      <Icon :name="done ? 'ok' : phone ? 'link' : 'copy'" :size="18" />
      {{ done ? 'Copiado' : phone ? 'Compartir link' : 'Copiar link' }}
    </button>
    <button class="shut" aria-label="Cerrar" @click="close"><Icon name="close" :size="17" /></button>
    <p v-if="spare" class="spare">Tu link fijo no responde. Este vale solo para esta llamada.</p>
    <Switch v-if="canOpenRoom && call.goal?.hostKey" v-model="team.room" class="open" label="Sala abierta" note="Tus compañeros ven quién está y entran con un clic." />
  </section>
</template>

<style scoped>
.pass {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 10px 12px;
  width: 100%;
  max-width: 580px;
  padding: 11px;
  border-radius: calc(23px * var(--round));
}
.open {
  grid-column: 1 / -1;
  padding: 8px 6px 0;
  border-top: 1px solid var(--line);
}
.disc {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: calc(14px * var(--round));
  background: var(--s3);
}
.what {
  min-width: 0;
}
h2 {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 15.5px;
  letter-spacing: -0.015em;
  line-height: 1.35;
  white-space: nowrap;
}
small {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 13px;
  font-weight: 400;
  letter-spacing: 0;
  color: var(--ink3);
}
p {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
  color: var(--ink2);
}
.url {
  user-select: all;
  -webkit-user-select: all;
}
.failed {
  white-space: normal;
  text-wrap: pretty;
}
.failed::first-letter {
  text-transform: uppercase;
}
.btn {
  min-height: 44px;
  padding: 0 16px;
  border-radius: calc(14px * var(--round));
  gap: 8px;
}
.shut {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  margin: 0 2px 0 -6px;
  border-radius: 50%;
  color: var(--ink3);
  transition:
    background 0.16s,
    color 0.16s;
}
.spare {
  grid-column: 1 / -1;
  padding: 0 4px 2px;
  white-space: normal;
  font-size: 13px;
  color: var(--ink3);
}
@media (hover: hover) {
  .shut:hover {
    background: var(--s3);
    color: var(--ink);
  }
}
@media (max-width: 600px) {
  .pass {
    grid-template-columns: auto minmax(0, 1fr) auto;
  }
  .btn {
    grid-row: 2;
    grid-column: 1 / -1;
    min-height: 46px;
  }
  .shut {
    width: 38px;
    height: 38px;
    margin: 0 0 0 -6px;
  }
}
</style>
