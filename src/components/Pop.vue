<script setup lang="ts">
import { onMounted, onUnmounted, useTemplateRef } from 'vue'

/** Menú encima de un botón. En el teléfono, una hoja que sube desde abajo. `fit`: siempre en su sitio, tan ancho como lo que lo contiene. */
const {
  align = 'center',
  side = 'top',
  opener,
} = defineProps<{
  align?: 'start' | 'center' | 'end'
  side?: 'top' | 'bottom'
  fit?: boolean
  label: string
  /** El botón que lo abre, si no está a su lado: pulsarlo no es pulsar fuera, y al cerrar vuelve a él. */
  opener?: HTMLElement | null
}>()
const emit = defineEmits<{ close: [] }>()
const root = useTemplateRef('root')

const outside = (e: Event) => ![root.value?.parentElement, opener].some(el => el?.contains(e.target as Node)) && emit('close')
function esc(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.stopPropagation()
  emit('close')
}
onMounted(() => {
  document.addEventListener('pointerdown', outside, true)
  addEventListener('keydown', esc, true)
  if (opener) root.value?.querySelector<HTMLElement>('.pop')?.focus()
})
onUnmounted(() => {
  if (opener?.isConnected && root.value?.contains(document.activeElement)) opener.focus()
  document.removeEventListener('pointerdown', outside, true)
  removeEventListener('keydown', esc, true)
})
</script>

<template>
  <div ref="root" class="veil" :class="{ stay: fit }" @click.self="emit('close')">
    <div class="pop sq" :class="[fit ? 'fit' : align, side]" role="dialog" tabindex="-1" :aria-label="label">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.veil {
  display: contents;
}
.pop {
  position: absolute;
  z-index: 20;
  width: 316px;
  max-height: min(560px, calc(100dvh - 160px));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 8px;
  border-radius: calc(22px * var(--round));
  background: #1b1b1e;
  color: var(--ink);
  box-shadow:
    inset 0 0 0 1px var(--line),
    0 24px 60px rgb(0 0 0 / 0.55);
  animation: rise 0.2s var(--ease);
  cursor: default;
  outline: 0;
}
.top {
  bottom: calc(100% + 12px);
}
.bottom {
  top: calc(100% + 8px);
}
.start {
  left: 0;
}
.center {
  left: calc(50% - 158px);
}
.end {
  right: 0;
}
.fit {
  right: 0;
  left: 0;
  width: auto;
  /* Hacia arriba: debajo está el campo donde se escribe. */
  box-shadow:
    inset 0 0 0 1px var(--line),
    0 -14px 40px rgb(0 0 0 / 0.45);
}
@keyframes rise {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.985);
  }
}

@media (max-width: 640px), (max-height: 480px) {
  .veil:not(.stay) {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 30;
    background: rgb(0 0 0 / 0.55);
    animation: fade 0.18s;
  }
  .pop:not(.fit) {
    inset: auto 0 0;
    width: auto;
    max-width: 560px;
    max-height: 82dvh;
    margin: 0 auto;
    padding: 12px 12px calc(16px + env(safe-area-inset-bottom));
    border-radius: calc(26px * var(--round)) calc(26px * var(--round)) 0 0;
    animation-name: slide;
    animation-duration: 0.32s;
  }
  @keyframes slide {
    from {
      transform: translateY(100%);
    }
  }
  @keyframes fade {
    from {
      background: transparent;
    }
  }
}
</style>
