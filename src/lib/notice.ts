import { shallowRef, watch } from 'vue'

export interface Notice {
  text: string
  who?: string
  /** Es algo que ha escrito esa persona, no algo que le pasa. */
  said?: boolean
  /** Si sigue siendo verdad. En cuanto deja de serlo, el aviso se va. */
  holds?(): boolean
  action?: { label: string; run(): void }
}

/** Un aviso a la vez, flotando arriba. El nuevo sustituye al anterior, salvo que el anterior tenga un botón que pulsar. */
export const notice = shallowRef<Notice | null>(null)
let timer = 0
/** El que espera a que se quite el del botón. */
let next: [Notice, number] | null = null

export function notify(n: Notice | string, ms = 3200) {
  const it = typeof n === 'string' ? { text: n } : n
  if (notice.value?.action && !it.action) next = [it, ms]
  else show(it, ms)
}

function show(it: Notice, ms: number) {
  notice.value = it
  next = null
  clearTimeout(timer)
  timer = window.setTimeout(dismiss, ms)
}

/** Quita el que hay. Si otro esperaba, sale ahora. */
export function dismiss() {
  clearTimeout(timer)
  notice.value = null
  if (next) show(...next)
}

watch(
  () => notice.value?.holds?.(),
  holds => holds === false && dismiss(),
)

/** Quita los que ya no vienen a cuento, también el que espera. */
export function clear(which: (n: Notice) => boolean = () => true) {
  if (next && which(next[0])) next = null
  if (notice.value && which(notice.value)) dismiss()
}
