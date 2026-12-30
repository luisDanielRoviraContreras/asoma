<script setup lang="ts">
import { computed } from 'vue'
import { showPhone, showing, stopPhone } from '../lib/phone'
import Icon from './Icon.vue'

/** Enseñar el móvil: elegir cuál y qué hay que tocar en él. En cuanto se ve, esto se quita solo. */
const path = computed(() => {
  const { qr } = showing
  if (!qr) return ''
  return [...qr.dots].map((on, i) => (on ? `M${i % qr.side} ${Math.floor(i / qr.side)}h1v1h-1z` : '')).join('')
})
const steps = computed(() =>
  showing.kind === 'iphone'
    ? ['Abre el Centro de control', 'Toca «Duplicar pantalla»', 'Elige «Asoma»']
    : ['Ajustes, Opciones de desarrollador', '«Depuración inalámbrica», actívala y entra', '«Vincular con código QR» y apunta aquí'],
)
</script>

<template>
  <section class="mobile float sq" role="dialog" aria-label="Mostrar mi móvil">
    <header>
      <Icon name="mobile" :size="22" />
      <h2>{{ showing.step === 'near' ? 'Conectando…' : showing.step === 'pick' ? '¿Qué móvil tienes?' : showing.kind === 'iphone' ? 'En tu iPhone' : 'En tu Android' }}</h2>
      <button class="shut sq" aria-label="Cancelar" @click="stopPhone"><Icon name="close" :size="16" /></button>
    </header>
    <div v-if="showing.step === 'pick'" class="two">
      <button class="btn sq" @click="showPhone('iphone')">iPhone</button>
      <button class="btn sq" @click="showPhone('android')">Android</button>
    </div>
    <template v-else-if="showing.step === 'wait'">
      <div class="how">
        <svg v-if="showing.qr" class="qr" :viewBox="`-3 -3 ${showing.qr.side + 6} ${showing.qr.side + 6}`" role="img" aria-label="Código QR para vincular" shape-rendering="crispEdges"><path :d="path" /></svg>
        <ol>
          <li v-for="s in steps" :key="s">{{ s }}</li>
        </ol>
      </div>
      <small v-if="showing.kind === 'iphone'">El móvil y este Mac, en el mismo wifi.</small>
      <small v-else>
        En el mismo wifi. Solo la primera vez: luego basta con activar la depuración inalámbrica. ¿No ves esas opciones? En «Acerca del teléfono», toca siete veces «Número de compilación».
      </small>
    </template>
    <small v-else>{{ showing.name ? `${showing.name} ya está aquí. ` : '' }}Un momento y se verá en la llamada.</small>
  </section>
</template>

<style scoped>
.mobile {
  display: grid;
  gap: 12px;
  width: 400px;
  max-width: 100%;
  padding: 14px;
  border-radius: calc(25px * var(--round));
  pointer-events: auto;
}
header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-left: 4px;
}
h2 {
  flex: 1;
  font-size: 16px;
  font-weight: 620;
}
.shut {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: calc(12px * var(--round));
  background: var(--s3);
}
.two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.btn {
  min-height: 48px;
  border-radius: calc(15px * var(--round));
  background: var(--s3);
}
.how {
  display: flex;
  align-items: center;
  gap: 14px;
}
.qr {
  flex: none;
  width: 164px;
  border-radius: 12px;
  background: #fff;
  fill: #000;
}
ol {
  display: grid;
  gap: 9px;
  margin: 0;
  padding: 0 4px;
  list-style: none;
  counter-reset: n;
}
li {
  display: flex;
  gap: 10px;
  line-height: 1.35;
  counter-increment: n;
}
li::before {
  content: counter(n);
  width: 1ch;
  font-variant-numeric: tabular-nums;
  font-weight: 620;
  color: var(--ink3);
}
small {
  padding: 0 4px;
  font-size: 13.5px;
  line-height: 1.4;
  color: var(--ink2);
}
@media (max-width: 460px) {
  .how {
    flex-direction: column;
    align-items: stretch;
  }
  .qr {
    align-self: center;
  }
}
</style>
