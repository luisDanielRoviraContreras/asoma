<script setup lang="ts">
import { computed } from 'vue'
import { admit, freeSeats } from '../lib/call'
import Face from './Face.vue'

/** Alguien quiere entrar. El aviso se queda hasta que se conteste o esa persona se canse. */
const { who } = defineProps<{ who: { id: string; name: string } }>()
const full = computed(() => !freeSeats())
</script>

<template>
  <section class="knock float sq" role="alert" :aria-label="`${who.name} quiere entrar`">
    <Face :name="who.name" />
    <p>
      <b>{{ who.name }}</b>
      <span>{{ full ? 'Quiere entrar, pero la llamada está llena' : 'Quiere entrar en la llamada' }}</span>
    </p>
    <button class="btn sq" @click="admit(who.id, false)">No</button>
    <button class="btn main sq" :disabled="full" @click="admit(who.id, true)">Dejar entrar</button>
  </section>
</template>

<style scoped>
.knock {
  --face: 44px;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 100%;
  padding: 11px;
  border-radius: calc(23px * var(--round));
}
p {
  display: grid;
  min-width: 0;
  margin: 0 12px 0 4px;
  line-height: 1.35;
}
b,
p span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
b {
  font-size: 15.5px;
  font-weight: 620;
  letter-spacing: -0.015em;
}
p span {
  font-size: 13.5px;
  color: var(--ink2);
}
.btn {
  flex: none;
  min-height: 44px;
  padding: 0 16px;
  border-radius: calc(14px * var(--round));
}
.btn:not(.main) {
  background: var(--s3);
}
@media (hover: hover) {
  .btn:not(.main):hover {
    background: #3a3a41 !important;
  }
}
@media (max-width: 520px) {
  .knock {
    flex-wrap: wrap;
    width: 100%;
  }
  p {
    flex: 1 0 60%;
    margin-right: 0;
  }
  .btn {
    flex: 1;
    min-height: 46px;
  }
}
</style>
