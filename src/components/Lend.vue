<script setup lang="ts">
import { allow, asking, guest, takeBack } from '../lib/hand'
import Face from './Face.vue'

/** Alguien pide controlar lo que comparto, o ya lo hace. Esto último se queda a la vista todo el rato. */
</script>

<template>
  <section v-if="asking" class="lend float sq" role="alert" :aria-label="`${asking.name} pide controlar tu pantalla`">
    <Face :name="asking.name" />
    <p>
      <b>{{ asking.name }}</b>
      <span>Pide controlar tu ratón y tu teclado</span>
    </p>
    <button class="btn sq" @click="allow(false)">No</button>
    <button class="btn main sq" @click="allow(true)">Dejar</button>
  </section>
  <section v-else-if="guest" class="lend on float sq" role="status">
    <i />
    <p>
      <b>{{ guest.name }} controla tu pantalla</b>
    </p>
    <button class="btn sq" @click="takeBack()">Quitar</button>
  </section>
</template>

<style scoped>
.lend {
  --face: 44px;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 100%;
  padding: 11px;
  border-radius: calc(23px * var(--round));
  pointer-events: auto;
}
.on {
  padding: 6px 6px 6px 17px;
}
i {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--live);
}
p {
  display: grid;
  min-width: 0;
  margin: 0 12px 0 4px;
  line-height: 1.35;
}
b {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
b {
  font-weight: 620;
}
span {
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
.on .btn {
  min-height: 36px;
}
@media (max-width: 520px) {
  .lend:not(.on) {
    flex-wrap: wrap;
    width: 100%;
  }
  .lend:not(.on) p {
    /* Los dos botones, juntos debajo. */
    flex: 1 0 calc(100% - 60px);
    margin-right: 0;
  }
  .lend:not(.on) .btn {
    flex: 1;
  }
}
</style>
