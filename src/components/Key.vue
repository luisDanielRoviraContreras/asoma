<script setup lang="ts">
import { ref } from 'vue'
import Icon from './Icon.vue'
import Pop from './Pop.vue'

/** Un botón de la barra. Con `menu`, lleva al lado una flecha con sus opciones; con `opens`, el propio botón lo abre. */
const { align = 'start', opens } = defineProps<{
  label: string
  hint?: string
  pressed?: boolean
  tone?: 'off' | 'on' | 'live' | 'stop'
  badge?: number
  align?: 'start' | 'center' | 'end'
  menuLabel?: string
  warn?: boolean
  opens?: boolean
}>()
const emit = defineEmits<{ press: [] }>()
defineSlots<{ default(): unknown; menu?(p: { close(): void }): unknown }>()

const open = ref(false)
const close = () => (open.value = false)
const press = () => (opens ? (open.value = !open.value) : emit('press'))
</script>

<template>
  <div class="key sq" :class="[tone, { open }]">
    <button class="face sq" :aria-label="label" :aria-pressed="opens ? undefined : pressed" :aria-expanded="opens ? open : undefined" @click="press">
      <slot />
      <span v-if="badge" class="badge">{{ badge > 9 ? '9+' : badge }}</span>
      <span v-else-if="warn" class="badge">!</span>
      <span class="tip" aria-hidden="true">{{ label }}<kbd v-if="hint">{{ hint }}</kbd></span>
    </button>
    <template v-if="$slots.menu">
      <button v-if="!opens" class="more sq" :aria-label="menuLabel" :aria-expanded="open" @click="open = !open">
        <Icon :name="open ? 'down' : 'up'" :size="14" />
      </button>
      <Pop v-if="open" :align :label="menuLabel ?? label" @close="close">
        <slot name="menu" :close />
      </Pop>
    </template>
  </div>
</template>

<style scoped>
.key {
  position: relative;
  display: flex;
  height: 50px;
  border-radius: calc(17px * var(--round));
  background: var(--s2);
  transition:
    background 0.18s,
    color 0.18s;
}
.off {
  background: color-mix(in srgb, var(--stop) 17%, var(--bg));
  color: #ff8078;
}
.on,
.open:has(.face[aria-expanded='true']) {
  background: var(--ink);
  color: var(--bg);
}
.live {
  background: var(--live);
  color: #04200f;
}
.stop {
  background: var(--stop);
  color: #1c0402;
}

.face {
  position: relative;
  display: grid;
  place-items: center;
  width: 54px;
  border-radius: inherit;
  transition: scale 0.2s var(--ease);
}
.stop .face {
  width: 68px;
}
.face:active > :deep(svg),
.face:active > :deep(.level) {
  scale: 0.9;
}
.more {
  display: grid;
  place-items: center;
  width: 26px;
  margin-left: -8px;
  border-radius: inherit;
  opacity: 0.6;
  transition: opacity 0.16s;
}
.more[aria-expanded='true'] {
  opacity: 1;
}

.badge {
  position: absolute;
  top: -5px;
  right: -4px;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 99px;
  background: var(--live);
  color: #04200f;
  font-size: 12px;
  font-weight: 680;
  line-height: 20px;
  box-shadow: 0 0 0 3px var(--bg);
}
.off .badge {
  background: var(--stop);
  color: #1c0402;
}

.tip {
  position: absolute;
  /* Por encima de mi imagen, que flota en una esquina. */
  z-index: 4;
  bottom: calc(100% + 10px);
  left: 50%;
  translate: -50% 4px;
  display: flex;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 10px;
  background: #1b1b1e;
  box-shadow: inset 0 0 0 1px var(--line);
  color: var(--ink);
  font-size: 13px;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transition:
    opacity 0.14s,
    translate 0.2s var(--ease);
}
kbd {
  font: inherit;
  color: var(--ink3);
}

@media (hover: hover) {
  .key:not(.off, .on, .live, .stop, .open):hover {
    background: var(--s3);
  }
  .off:hover {
    background: color-mix(in srgb, var(--stop) 25%, var(--bg));
  }
  .on:hover {
    background: #dedee2;
  }
  .stop:hover {
    background: #ff7a72;
  }
  .more:hover {
    opacity: 1;
  }
  .face:hover .tip {
    opacity: 1;
    translate: -50% 0;
    transition-delay: 0.45s;
  }
  .open .tip {
    display: none;
  }
}
@media (max-width: 640px) {
  .tip,
  .more {
    display: none;
  }
  .face {
    width: 50px;
  }
  .stop .face {
    width: 60px;
  }
}
</style>
