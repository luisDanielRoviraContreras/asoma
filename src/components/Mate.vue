<script setup lang="ts">
import type { Mood } from '../lib/mates'
import Face from './Face.vue'

/** La burbuja de alguien: su foto, o sus iniciales, y el punto que dice cómo está. */
defineProps<{ name: string; photo: string; mood: Mood; unread?: number; room?: boolean }>()
</script>

<template>
  <span class="mate" :class="[mood, { room }]"><Face :name :photo /><i /><em v-if="unread">{{ unread > 9 ? '9+' : unread }}</em></span>
</template>

<style scoped>
/* Sin transiciones: WebKit las para en una ventana tapada, y el punto se quedaría en el color de antes. */
.mate {
  --dot: calc(var(--face) * 0.25);
  position: relative;
  display: block;
  width: var(--face);
  height: var(--face);
}
i {
  position: absolute;
  right: 0;
  bottom: 0;
  width: var(--dot);
  height: var(--dot);
  border-radius: 50%;
  background: #8e8e97;
  /* Lo separa de la cara. Del color de lo que haya detrás. */
  box-shadow: 0 0 0 calc(var(--dot) * 0.19) var(--behind, var(--bg));
}
/* Lo que ha escrito y no se ha leído. */
em {
  position: absolute;
  top: calc(var(--face) * -0.08);
  right: calc(var(--face) * -0.08);
  min-width: calc(var(--face) * 0.4);
  padding: 0 calc(var(--face) * 0.08);
  border-radius: 99px;
  background: var(--ink);
  color: var(--bg);
  font-size: calc(var(--face) * 0.26);
  font-style: normal;
  font-weight: 700;
  line-height: calc(var(--face) * 0.4);
  text-align: center;
  box-shadow: 0 0 0 calc(var(--dot) * 0.19) var(--behind, var(--bg));
}
/* En su sala: se puede entrar. */
.room::before {
  content: '';
  position: absolute;
  inset: calc(var(--face) * -0.07);
  border: calc(var(--face) * 0.05) solid var(--live);
  border-radius: 50%;
}
.active i {
  background: var(--live);
}
.idle i {
  background: #ffa62b;
}
.busy i {
  background: var(--stop);
}
/* La raya de «prohibido»: el rojo no es lo único que lo dice. */
.busy i::after {
  content: '';
  position: absolute;
  inset: 41% 22%;
  border-radius: 9px;
  background: #fff;
}
.off i::after {
  content: '';
  position: absolute;
  inset: 26%;
  border-radius: 50%;
  background: var(--behind, var(--bg));
}
.off :deep(img) {
  filter: grayscale(1) brightness(0.55);
}
.off :deep(.face) {
  color: #8e8e97;
}
</style>
