<script setup lang="ts" generic="T extends string">
import Icon from './Icon.vue'

/** Elegir una cosa de una lista. */
defineProps<{ label: string; options: { id: T; title: string; note?: string }[]; chosen: T }>()
defineEmits<{ pick: [id: T] }>()
</script>

<template>
  <div role="radiogroup" :aria-label="label">
    <button v-for="o in options" :key="o.id" class="row sq" role="radio" :aria-checked="o.id === chosen" @click="$emit('pick', o.id)">
      <span class="text">
        <span class="title">{{ o.title }}</span>
        <small v-if="o.note">{{ o.note }}</small>
      </span>
      <Icon v-if="o.id === chosen" name="ok" :size="20" />
    </button>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 42px;
  padding: 7px 10px 7px 12px;
  border-radius: calc(13px * var(--round));
  text-align: left;
  color: var(--ink2);
  transition: background 0.14s;
}
.row[aria-checked='true'] {
  color: var(--ink);
}
.text {
  flex: 1;
  min-width: 0;
  display: grid;
}
.title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
small {
  font-size: 13px;
  line-height: 1.35;
  color: var(--ink3);
  overflow: hidden;
  text-overflow: ellipsis;
}
@media (hover: hover) {
  .row:hover {
    background: rgb(255 255 255 / 0.07);
  }
}
</style>
