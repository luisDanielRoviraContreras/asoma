<script setup lang="ts">
import { onMounted, onUnmounted, useTemplateRef } from 'vue'
import { mac } from '../lib/desk'
import { act, type Held } from '../lib/hand'

/** Encima de la pantalla que controlo: lo que hago aquí pasa allí. */
const root = useTemplateRef('root')
/** Se escribe en una caja que no se ve: así salen bien los acentos, la ñ y los emojis. */
const box = useTemplateRef('box')

const held = (e: MouseEvent | KeyboardEvent): Held => ({ main: mac ? e.metaKey : e.ctrlKey, ctrl: mac && e.ctrlKey, alt: e.altKey, shift: e.shiftKey })
function at(e: MouseEvent) {
  const r = root.value!.getBoundingClientRect()
  const inside = (n: number) => Math.round(Math.max(0, Math.min(n, 1)) * 1e5) / 1e5
  return { x: inside((e.clientX - r.x) / r.width), y: inside((e.clientY - r.y) / r.height) }
}

let pressed = -1
let last = { when: 0, x: 0, y: 0, button: -1, count: 0 }
let spot = { x: 0, y: 0 }
function press(e: PointerEvent) {
  if (pressed >= 0 || e.button > 2) return
  e.preventDefault()
  box.value?.focus({ preventScroll: true })
  root.value!.setPointerCapture(e.pointerId)
  const again = e.timeStamp - last.when < 450 && e.button === last.button && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 6
  last = { when: e.timeStamp, x: e.clientX, y: e.clientY, button: e.button, count: again ? (last.count % 3) + 1 : 1 }
  pressed = e.button
  act({ t: 'down', ...(spot = at(e)), button: pressed, count: last.count, with: held(e) })
}
const go = (e: PointerEvent) => act({ t: 'move', ...(spot = at(e)) })
function release(e?: PointerEvent) {
  if (pressed < 0 || (e?.type === 'pointerup' && e.button !== pressed)) return
  if (e) spot = at(e)
  act({ t: 'up', ...spot, button: pressed, count: last.count, with: e ? held(e) : {} })
  pressed = -1
}
function wheel(e: WheelEvent) {
  // Por líneas o por páginas, según el navegador y el ratón.
  const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 600 : 1
  act({ t: 'wheel', dx: e.deltaX * unit, dy: e.deltaY * unit })
}

const WRITES = /^(Key|Digit|Numpad\d|Space|Minus|Equal|Bracket|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote|Intl|Numpad(Add|Subtract|Multiply|Divide|Decimal))/
function type(e: KeyboardEvent) {
  e.stopPropagation()
  if (e.isComposing || e.key === 'Dead' || /^(Shift|Control|Alt|Meta|CapsLock)/.test(e.key)) return
  const keys = held(e)
  // Con Alt derecha, o ⌥ en el Mac, se escriben @, # o €: eso es texto, no un atajo.
  const writes = e.key.length === 1 && !(keys.main || keys.ctrl) && !(keys.alt && !mac)
  const third = e.getModifierState('AltGraph') && e.key.length === 1
  if ((writes || third) && WRITES.test(e.code)) return
  e.preventDefault()
  act({ t: 'key', code: e.code, with: keys })
}
function flush(e: Event) {
  if ((e as InputEvent).isComposing || !box.value) return
  if (box.value.value) act({ t: 'text', text: box.value.value })
  box.value.value = ''
}

const lose = () => release()
onMounted(() => {
  box.value?.focus({ preventScroll: true })
  addEventListener('blur', lose)
})
onUnmounted(() => removeEventListener('blur', lose))
</script>

<template>
  <div
    ref="root"
    class="reins"
    @pointerdown="press"
    @pointermove="go"
    @pointerup="release"
    @pointercancel="release"
    @lostpointercapture="release()"
    @contextmenu.prevent.stop
    @wheel.prevent.stop="wheel"
  >
    <textarea ref="box" aria-label="Escribir en su pantalla" autocomplete="off" autocapitalize="off" spellcheck="false" @keydown="type" @input="flush" @compositionend="flush" @paste.prevent />
  </div>
</template>

<style scoped>
.reins {
  position: absolute;
  inset: 0;
  z-index: 1;
  touch-action: none;
  pointer-events: auto;
}
textarea {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  opacity: 0;
  resize: none;
  pointer-events: none;
}
</style>
