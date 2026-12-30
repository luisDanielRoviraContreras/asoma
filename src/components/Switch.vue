<script setup lang="ts">
defineProps<{ label: string; note?: string }>()
const on = defineModel<boolean>({ required: true })
</script>

<template>
  <button type="button" class="switch" role="switch" :aria-checked="on" @click="on = !on">
    <span class="text">
      <span>{{ label }}</span>
      <small v-if="note">{{ note }}</small>
    </span>
    <span class="track"><i /></span>
  </button>
</template>

<style scoped>
.switch {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  min-height: 44px;
  text-align: left;
}
.text {
  flex: 1;
  display: grid;
  gap: 2px;
}
small {
  font-size: 13px;
  line-height: 1.4;
  color: var(--ink3);
  text-wrap: pretty;
}
.track {
  flex: none;
  width: 44px;
  height: 26px;
  padding: 3px;
  border-radius: 99px;
  background: var(--s3);
  transition: background 0.2s;
}
i {
  display: block;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--ink);
  transition:
    transform 0.26s var(--ease),
    background 0.2s;
}
[aria-checked='true'] .track {
  background: var(--ink);
}
[aria-checked='true'] i {
  transform: translateX(18px);
  background: var(--bg);
}
</style>
