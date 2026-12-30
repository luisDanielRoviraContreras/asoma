import { computed, ref } from 'vue'
import { call, freeSeats, inviteLink } from './call'
import { copy, fixed, link, own } from './desk'
import { phone } from './media'
import { notify } from './notice'

/** Copiar algo, con un momento para enseñar que está hecho. */
export function useCopy(text: () => string) {
  const done = ref(false)
  let timer = 0
  async function take() {
    try {
      await copy(text())
    } catch {
      notify('No se ha podido copiar. Selecciónalo y cópialo a mano.', 5000)
      return false
    }
    done.value = true
    clearTimeout(timer)
    timer = window.setTimeout(() => (done.value = false), 2400)
    return true
  }
  return { done, take }
}

/** Para un botón que pasa un link: en el teléfono abre el menú de compartir; en lo demás, lo copia. */
export function usePass(url: () => string) {
  const { done, take } = useCopy(url)
  /** Dice si se ha llegado a pasar. */
  async function pass() {
    if (!phone || !navigator.share) return take()
    try {
      await navigator.share({ url: url() })
      return true
    } catch (e) {
      return e instanceof DOMException && e.name === 'AbortError' ? false : take()
    }
  }
  return { done, pass }
}

/** El link que se reparte y cómo va. Sin `to`, el de esta llamada. */
export function useInvite(to?: () => string | undefined) {
  const url = computed(() => to?.() ?? inviteLink())
  const failed = computed(() => (!url.value && link.value.state === 'failed' ? link.value.why : ''))
  /** El fijo no contesta y este es de repuesto. */
  const spare = computed(() => !!url.value && !!call.goal?.hostKey && !!own.value?.on && !fixed.value)
  const brief = computed(() => url.value.replace(/^https?:\/\//, ''))
  const free = computed(() => ['', 'Queda un sitio', 'Quedan dos sitios', 'Quedan tres sitios'][freeSeats()] ?? '')
  return { url, brief, failed, spare, free, ...usePass(() => url.value) }
}
