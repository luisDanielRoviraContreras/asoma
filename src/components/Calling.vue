<script setup lang="ts">
import { computed } from 'vue'
import { accept, decline, hangUp, incoming, outgoing } from '../lib/team'
import Face from './Face.vue'

/** Un compañero me llama, o le llamo yo. */
const who = computed(() => incoming.value ?? outgoing.value)
</script>

<template>
  <section v-if="who" class="calling float sq" role="alert">
    <span class="pulse"><Face :name="who.name" :photo="who.photo" /></span>
    <p>
      <b>{{ who.name }}</b>
      <span>{{ incoming ? 'Te está llamando' : 'Llamando…' }}</span>
    </p>
    <template v-if="incoming">
      <button class="btn sq" @click="decline">Ahora no</button>
      <button class="btn yes sq" @click="accept">Contestar</button>
    </template>
    <button v-else class="btn stop sq" @click="hangUp()">Colgar</button>
  </section>
</template>

<style scoped>
.calling {
  --face: 48px;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 100%;
  padding: 12px;
  border-radius: calc(25px * var(--round));
  pointer-events: auto;
}
.pulse {
  border-radius: 50%;
  animation: pulse 1.5s ease-out infinite;
}
@keyframes pulse {
  from {
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--live) 60%, transparent);
  }
  to {
    box-shadow: 0 0 0 13px transparent;
  }
}
p {
  display: grid;
  min-width: 0;
  margin: 0 14px 0 6px;
  line-height: 1.35;
}
b,
p span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
b {
  font-size: 16px;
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
.btn:not(.yes, .stop) {
  background: var(--s3);
}
.yes {
  background: var(--live) !important;
  color: #04200f;
}
@media (max-width: 520px) {
  .calling {
    flex-wrap: wrap;
    width: 100%;
  }
  p {
    flex: 1 0 60%;
    margin-right: 0;
  }
  .btn {
    flex: 1;
  }
}
</style>
