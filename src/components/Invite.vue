<script setup lang="ts">
import { phone } from '../lib/media'
import { useInvite } from '../lib/share'
import Icon from './Icon.vue'

/** Un link y su botón para pasarlo, dentro de un menú o un diálogo. Sin `to`, el de esta llamada. */
const { to } = defineProps<{ to?: string }>()
const { url, brief, failed, spare, done, pass } = useInvite(() => to)
</script>

<template>
  <div class="invite">
    <p class="link field sq" :class="{ waiting: !url }">
      <template v-if="url">{{ brief }}</template>
      <template v-else-if="failed">No sale el link</template>
      <template v-else>Preparando el link…</template>
    </p>
    <button class="btn main sq" :disabled="!url" @click="pass">
      <span v-if="!url" class="spin" />
      <Icon v-else :name="done ? 'ok' : phone ? 'link' : 'copy'" :size="19" />
      {{ failed ? 'Reintentando…' : !url ? 'Tarda unos segundos' : done ? 'Copiado' : phone ? 'Compartir link' : 'Copiar link' }}
    </button>
    <p v-if="failed" class="why">{{ failed }}.</p>
    <p v-else-if="spare" class="why">Tu link fijo no responde. Este vale solo para esta llamada.</p>
  </div>
</template>

<style scoped>
.invite {
  display: grid;
  gap: 8px;
}
.link {
  display: block;
  line-height: 50px;
  font-size: 14px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink2);
}
.waiting {
  color: var(--ink3);
  user-select: none;
}
.why {
  padding: 2px 4px;
  font-size: 13px;
  color: var(--ink3);
}
.why::first-letter {
  text-transform: uppercase;
}
</style>
